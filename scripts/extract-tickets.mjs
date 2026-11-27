import fs from 'node:fs/promises';
import path from 'node:path';

const API_BASE = 'https://www.autotestlar.uz/api/v1/public/tickets';
const ROOT = process.cwd();
const INDEX_PATH = path.join(ROOT, 'src', 'data', 'tickets-index.json');
const OUTPUT_PATH = path.join(ROOT, 'public', 'data', 'autotestlar-dataset.json');

const CONCURRENCY = 3;
const DELAY_MS = 180;
const MAX_RETRIES = 3;
const TIMEOUT_MS = 15000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sortTicketNumber(title) {
  const m = String(title || '').match(/\d+/);
  return m ? Number(m[0]) : Number.MAX_SAFE_INTEGER;
}

async function fetchWithTimeout(url, timeoutMs = TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRetry(url, label) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      return await fetchWithTimeout(url);
    } catch (err) {
      lastError = err;
      const wait = 400 * attempt;
      console.warn(`[retry ${attempt}/${MAX_RETRIES}] ${label}: ${err.message}`);
      if (attempt < MAX_RETRIES) {
        await sleep(wait);
      }
    }
  }
  throw lastError;
}

function validateTicketPayload(ticket, expectedMeta) {
  if (!ticket || typeof ticket !== 'object') {
    throw new Error('Ticket payload is not an object');
  }
  if (ticket.id !== expectedMeta.id) {
    throw new Error(`ID mismatch: expected ${expectedMeta.id}, got ${ticket.id}`);
  }
  if (!Array.isArray(ticket.questions)) {
    throw new Error(`Missing questions array for ${ticket.id}`);
  }
  const actualCount = ticket.questions.length;
  const declaredCount = Number(ticket.question_count ?? expectedMeta.question_count ?? 0);
  if (actualCount !== declaredCount) {
    throw new Error(`Question count mismatch for ${ticket.title}: expected ${declaredCount}, got ${actualCount}`);
  }
  for (const q of ticket.questions) {
    if (!q.id || typeof q.text !== 'string' || !Array.isArray(q.options) || q.options.length === 0) {
      throw new Error(`Invalid question structure in ${ticket.title}: ${q?.id}`);
    }
    const correctCount = q.options.filter((o) => Boolean(o.is_correct)).length;
    if (correctCount !== 1) {
      throw new Error(`Question ${q.id} in ${ticket.title} has ${correctCount} correct options`);
    }
  }
  return true;
}

async function main() {
  console.log(`1. Reading ticket index from ${INDEX_PATH}...`);
  const indexData = JSON.parse(await fs.readFile(INDEX_PATH, 'utf8'));
  const rawItems = Array.isArray(indexData?.items) ? indexData.items : [];
  if (rawItems.length === 0) {
    throw new Error('Ticket index returned 0 items');
  }

  // Deduplicate by id and sort numerically by title
  const seen = new Set();
  const items = [];
  for (const item of rawItems) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    items.push({
      id: item.id,
      title: String(item.title ?? ''),
      question_count: Number(item.question_count ?? 0),
    });
  }
  items.sort((a, b) => sortTicketNumber(a.title) - sortTicketNumber(b.title));

  console.log(`Found ${items.length} tickets in the local index.`);

  // Existing records provide a fallback when an API request fails. Successful
  // responses always replace their older version.
  const existingMap = new Map();
  try {
    const existing = JSON.parse(await fs.readFile(OUTPUT_PATH, 'utf8'));
    for (const ticket of existing.tickets || []) {
      if (ticket?.id && !existingMap.has(ticket.id)) existingMap.set(ticket.id, ticket);
    }
  } catch {
    // No previous output is available; failed tickets will be reported.
  }

  const collectedMap = new Map();
  const failures = [];
  const queue = [...items];
  let processed = 0;

  async function worker() {
    while (queue.length > 0) {
      const meta = queue.shift();
      if (!meta) break;

      try {
        const ticket = await fetchWithRetry(`${API_BASE}/${meta.id}`, meta.title);
        validateTicketPayload(ticket, meta);
        const questionIds = new Set();
        ticket.questions = ticket.questions.filter((question) => {
          if (questionIds.has(question.id)) return false;
          questionIds.add(question.id);
          return true;
        });
        collectedMap.set(ticket.id, ticket);
      } catch (err) {
        failures.push({ id: meta.id, title: meta.title, error: err.message });
        console.error(`[FAIL] ${meta.title} (${meta.id}): ${err.message}`);
        const previousTicket = existingMap.get(meta.id);
        if (previousTicket) collectedMap.set(meta.id, previousTicket);
      }

      processed += 1;
      if (processed % 15 === 0 || processed === items.length) {
        console.log(`Progress: ${processed}/${items.length} tickets processed (${failures.length} failed)`);
      }
      await sleep(DELAY_MS);
    }
  }

  console.log(`2. Downloading ${items.length} tickets (concurrency=${CONCURRENCY}, delay=${DELAY_MS}ms)...`);
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const downloadedTickets = [...collectedMap.values()].sort(
    (a, b) => sortTicketNumber(a.title) - sortTicketNumber(b.title),
  );

  const totalQuestions = downloadedTickets.reduce((sum, t) => sum + (t.questions?.length || 0), 0);
  const withImages = downloadedTickets.reduce(
    (sum, t) => sum + t.questions.filter((q) => Boolean(q.image_url)).length,
    0,
  );
  const withExplanations = downloadedTickets.reduce(
    (sum, t) => sum + t.questions.filter((q) => Boolean(q.explanation)).length,
    0,
  );

  const dataset = {
    schema_version: 1,
    source: API_BASE,
    exported_at: new Date().toISOString(),
    ticket_count: downloadedTickets.length,
    question_count: totalQuestions,
    tickets: downloadedTickets,
  };

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  const temporaryOutputPath = `${OUTPUT_PATH}.tmp`;
  await fs.writeFile(temporaryOutputPath, JSON.stringify(dataset), 'utf8');
  await fs.rename(temporaryOutputPath, OUTPUT_PATH);

  console.log('--- Extraction Summary ---');
  console.log(`Tickets available:  ${downloadedTickets.length}/${items.length}`);
  console.log(`Tickets fetched:    ${items.length - failures.length}/${items.length}`);
  console.log(`Total questions:    ${totalQuestions}`);
  console.log(`With images:        ${withImages}`);
  console.log(`With explanations:  ${withExplanations}`);
  console.log(`Failures:           ${failures.length}`);
  console.log(`Dataset saved to:   ${OUTPUT_PATH}`);

  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('Fatal extraction error:', err);
  process.exit(1);
});
