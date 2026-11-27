import ticketsIndexJson from '../data/tickets-index.json';
import type {
  DatasetExport,
  RawOption,
  RawQuestion,
  RawTicket,
  TicketIndexFile,
  TicketIndexItem,
} from '../types/exam';
import { parseTicketNumber } from '../utils/formatters';
import { emitDataChanged } from './dataEvents';
import { db, type StoredTicketRecord } from './db';

const EXPLICIT_RESET_META_KEY = 'explicitly_reset';

export function getTicketIndex(): TicketIndexItem[] {
  const file = ticketsIndexJson as TicketIndexFile;
  const items = Array.isArray(file?.items) ? file.items : [];
  return [...items].sort((a, b) => parseTicketNumber(a.title) - parseTicketNumber(b.title));
}

export function validateAndNormalizeTicket(
  raw: unknown,
  expectedQuestionCount?: number,
): { ticket: StoredTicketRecord | null; warning?: string; error?: string } {
  if (!raw || typeof raw !== 'object') {
    return { ticket: null, error: 'Ticket payload is not an object.' };
  }

  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id.trim()) {
    return { ticket: null, error: 'Ticket is missing a valid string id.' };
  }

  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title : `Ticket ${obj.id.slice(0, 8)}`;
  const rawQuestions = Array.isArray(obj.questions) ? obj.questions : [];
  if (rawQuestions.length === 0) {
    return { ticket: null, error: `${title}: ticket contains no questions.` };
  }

  const normalizedQuestions: RawQuestion[] = [];
  for (let i = 0; i < rawQuestions.length; i += 1) {
    const q = rawQuestions[i] as Record<string, unknown>;
    if (!q || typeof q !== 'object' || typeof q.id !== 'string' || typeof q.text !== 'string') {
      return { ticket: null, error: `${title}: invalid question at index ${i}.` };
    }

    const rawOptions = Array.isArray(q.options) ? q.options : [];
    const options: RawOption[] = rawOptions
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
      .map((o) => ({
        id: String(o.id ?? ''),
        text: String(o.text ?? ''),
        text_ru: typeof o.text_ru === 'string' ? o.text_ru : null,
        is_correct: Boolean(o.is_correct),
      }))
      .filter((o) => o.id.length > 0 && o.text.length > 0);

    if (options.length < 2) {
      return { ticket: null, error: `${title}: question ${q.id} has fewer than 2 valid options.` };
    }
    const correctCount = options.filter((o) => o.is_correct).length;
    if (correctCount !== 1) {
      return { ticket: null, error: `${title}: question ${q.id} must have exactly 1 correct answer (found ${correctCount}).` };
    }

    normalizedQuestions.push({
      id: q.id,
      text: q.text,
      text_ru: typeof q.text_ru === 'string' ? q.text_ru : null,
      explanation: typeof q.explanation === 'string' && q.explanation.trim() ? q.explanation : null,
      explanation_ru: typeof q.explanation_ru === 'string' && q.explanation_ru.trim() ? q.explanation_ru : null,
      image_url: typeof q.image_url === 'string' && q.image_url.trim() ? q.image_url : null,
      question_number: typeof q.question_number === 'number' ? q.question_number : i + 1,
      options,
    });
  }

  normalizedQuestions.sort((a, b) => a.question_number - b.question_number);

  const declaredCount =
    typeof obj.question_count === 'number'
      ? obj.question_count
      : expectedQuestionCount ?? normalizedQuestions.length;

  let warning: string | undefined;
  if (declaredCount !== normalizedQuestions.length) {
    warning = `${title}: declared ${declaredCount} questions, parsed ${normalizedQuestions.length}.`;
  }

  return {
    ticket: {
      id: obj.id,
      title,
      question_count: normalizedQuestions.length,
      questions: normalizedQuestions,
      ticketNumber: parseTicketNumber(title),
      downloadedAt: new Date().toISOString(),
    },
    warning,
  };
}

export async function saveTicketsToDb(tickets: StoredTicketRecord[]): Promise<{ saved: number }> {
  if (tickets.length === 0) return { saved: 0 };
  await db.transaction('rw', db.tickets, db.downloadFailures, db.meta, async () => {
    await db.tickets.bulkPut(tickets);
    await db.downloadFailures.bulkDelete(tickets.map((t) => t.id));
    await db.meta.delete(EXPLICIT_RESET_META_KEY);
  });
  emitDataChanged();
  return { saved: tickets.length };
}

export async function loadBundledDataset(): Promise<{
  importedCount: number;
  questionCount: number;
  warnings: string[];
}> {
  const response = await fetch('/data/autotestlar-dataset.json', { cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`Unable to read bundled local dataset (HTTP ${response.status}).`);
  }
  const text = await response.text();
  return importDatasetJson(text);
}

export async function seedBundledDatasetIfEmpty(): Promise<boolean> {
  const count = await db.tickets.count();
  if (count > 0) return false;

  const resetFlag = await db.meta.get(EXPLICIT_RESET_META_KEY);
  if (resetFlag?.value === 'true') {
    return false;
  }

  await loadBundledDataset();
  return true;
}

export async function importDatasetJson(jsonText: string): Promise<{
  importedCount: number;
  questionCount: number;
  warnings: string[];
}> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file. Please provide a valid dataset JSON export.');
  }

  let rawTickets: unknown[] = [];
  if (Array.isArray(parsed)) {
    rawTickets = parsed;
  } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as DatasetExport).tickets)) {
    rawTickets = (parsed as DatasetExport).tickets;
  } else {
    throw new Error('Unrecognized JSON format. Expected { tickets: [...] } or an array of tickets.');
  }

  if (rawTickets.length === 0) {
    throw new Error('Dataset contains 0 tickets.');
  }

  const indexMap = new Map(getTicketIndex().map((item) => [item.id, item.question_count]));
  const seenIds = new Set<string>();
  const validTickets: StoredTicketRecord[] = [];
  const warnings: string[] = [];

  for (const item of rawTickets) {
    const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    if (typeof id === 'string' && seenIds.has(id)) continue;

    const expectedCount = typeof id === 'string' ? indexMap.get(id) : undefined;
    const result = validateAndNormalizeTicket(item, expectedCount);
    if (result.error) {
      warnings.push(result.error);
      continue;
    }
    if (result.warning) warnings.push(result.warning);
    if (result.ticket) {
      seenIds.add(result.ticket.id);
      validTickets.push(result.ticket);
    }
  }

  if (validTickets.length === 0) {
    throw new Error(warnings[0] ?? 'No valid tickets found in imported JSON.');
  }

  await saveTicketsToDb(validTickets);
  const questionCount = validTickets.reduce((sum, t) => sum + t.questions.length, 0);
  return { importedCount: validTickets.length, questionCount, warnings };
}

export async function buildDatasetExport(): Promise<DatasetExport> {
  const tickets = await db.tickets.orderBy('ticketNumber').toArray();
  const cleanTickets: RawTicket[] = tickets.map((t) => ({
    id: t.id,
    title: t.title,
    question_count: t.question_count,
    questions: t.questions,
  }));

  const questionCount = cleanTickets.reduce((sum, t) => sum + t.questions.length, 0);

  return {
    schema_version: 1,
    source: 'https://www.autotestlar.uz/api/v1/public/tickets',
    exported_at: new Date().toISOString(),
    ticket_count: cleanTickets.length,
    question_count: questionCount,
    tickets: cleanTickets,
  };
}

export async function downloadDatasetAsJson(): Promise<DatasetExport> {
  const payload = await buildDatasetExport();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `autotestlar-dataset-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return payload;
}

export async function resetLocalData(scope: 'dataset_only' | 'all'): Promise<void> {
  if (scope === 'dataset_only') {
    await db.transaction('rw', db.tickets, db.downloadFailures, db.meta, async () => {
      await db.tickets.clear();
      await db.downloadFailures.clear();
      await db.meta.put({ key: EXPLICIT_RESET_META_KEY, value: 'true' });
    });
  } else {
    await db.transaction(
      'rw',
      db.tickets,
      db.attempts,
      db.questionStats,
      db.downloadFailures,
      db.meta,
      async () => {
        await db.tickets.clear();
        await db.attempts.clear();
        await db.questionStats.clear();
        await db.downloadFailures.clear();
        await db.meta.put({ key: EXPLICIT_RESET_META_KEY, value: 'true' });
      },
    );
  }
  emitDataChanged();
}
