import type { DownloadFailureRecord, TicketIndexItem } from '../types/exam';
import { emitDataChanged } from './dataEvents';
import {
  getTicketIndex,
  importDatasetJson,
} from './datasetService';
import { db } from './db';

export interface DownloadProgress {
  total: number;
  completed: number;
  succeeded: number;
  skipped: number;
  failed: number;
  currentTitle: string;
  isRunning: boolean;
  corsBlockedCount: number;
}

export interface DownloadRunResult {
  succeeded: number;
  skipped: number;
  failed: number;
  aborted: boolean;
  corsDetected: boolean;
  failures: DownloadFailureRecord[];
}

export async function runTicketDownload(options: {
  items?: TicketIndexItem[];
  onlyMissing?: boolean;
  onProgress?: (progress: DownloadProgress) => void;
  signal?: AbortSignal;
}): Promise<DownloadRunResult> {
  const sourceItems = options.items ?? getTicketIndex();
  const existingIds = new Set((await db.tickets.toCollection().primaryKeys()) as string[]);

  const targets = options.onlyMissing
    ? sourceItems.filter((item) => !existingIds.has(item.id))
    : sourceItems;

  const progress: DownloadProgress = {
    total: sourceItems.length,
    completed: options.onlyMissing ? sourceItems.length - targets.length : 0,
    succeeded: 0,
    skipped: options.onlyMissing ? sourceItems.length - targets.length : 0,
    failed: 0,
    currentTitle: '',
    isRunning: true,
    corsBlockedCount: 0,
  };

  options.onProgress?.({ ...progress });

  const failures: DownloadFailureRecord[] = [];
  let aborted = options.signal?.aborted ?? false;
  if (!aborted && targets.length > 0) {
    try {
      progress.currentTitle = 'Loading bundled question data';
      options.onProgress?.({ ...progress });
      const response = await fetch('/data/autotestlar-dataset.json', { cache: 'no-cache', signal: options.signal });
      if (!response.ok) throw new Error(`Local dataset request failed (HTTP ${response.status}).`);
      const payload = await response.json() as { tickets?: unknown[] };
      const ticketById = new Map<string, unknown>();
      for (const ticket of payload.tickets ?? []) {
        if (!ticket || typeof ticket !== 'object') continue;
        const id = (ticket as { id?: unknown }).id;
        if (typeof id === 'string' && !ticketById.has(id)) ticketById.set(id, ticket);
      }
      const selected = targets.map((item) => ticketById.get(item.id)).filter(Boolean);
      if (selected.length !== targets.length) {
        const found = new Set(targets.filter((item) => ticketById.has(item.id)).map((item) => item.id));
        for (const item of targets) {
          if (found.has(item.id)) continue;
          failures.push({ id: item.id, title: item.title, error: 'Ticket is missing from the bundled local dataset.', attempts: 0, failedAt: new Date().toISOString(), isCorsLikely: false });
        }
      }
      if (selected.length > 0) {
        const result = await importDatasetJson(JSON.stringify({ tickets: selected }));
        progress.succeeded = result.importedCount;
        for (const warning of result.warnings) {
          failures.push({ id: '', title: '', error: warning, attempts: 0, failedAt: new Date().toISOString(), isCorsLikely: false });
        }
      }
      progress.failed = failures.length;
      progress.completed = progress.succeeded + progress.failed;
    } catch (error) {
      if (options.signal?.aborted) aborted = true;
      else {
        const message = error instanceof Error ? error.message : String(error);
        for (const item of targets) failures.push({ id: item.id, title: item.title, error: message, attempts: 1, failedAt: new Date().toISOString(), isCorsLikely: false });
        progress.failed = targets.length;
        progress.completed = progress.failed;
      }
    }
  }
  progress.skipped = sourceItems.length - targets.length;
  progress.completed = Math.min(sourceItems.length, progress.completed + progress.skipped);

  progress.isRunning = false;
  progress.currentTitle = '';
  options.onProgress?.({ ...progress });
  emitDataChanged();

  return {
    succeeded: progress.succeeded,
    skipped: progress.skipped,
    failed: progress.failed,
    aborted,
    corsDetected: progress.corsBlockedCount > 0,
    failures,
  };
}

export function parseCustomTicketIndexJson(jsonText: string): TicketIndexItem[] {
  const parsed = JSON.parse(jsonText) as unknown;
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
      ? ((parsed as { items: unknown[] }).items)
      : null;

  if (!rawList) {
    throw new Error('Expected a JSON array or { "items": [...] } containing { id, title, question_count }.');
  }

  const seen = new Set<string>();
  const items: TicketIndexItem[] = [];
  for (const row of rawList) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !obj.id.trim()) continue;
    if (seen.has(obj.id)) continue;
    seen.add(obj.id);
    items.push({
      id: obj.id,
      title: typeof obj.title === 'string' && obj.title.trim() ? obj.title : `Ticket ${items.length + 1}`,
      question_count: typeof obj.question_count === 'number' ? obj.question_count : 10,
    });
  }

  if (items.length === 0) {
    throw new Error('No valid ticket IDs found in the uploaded JSON file.');
  }

  return items;
}
