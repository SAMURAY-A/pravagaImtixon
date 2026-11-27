import type {
  ExamAttempt,
  PublicExamQuestion,
  QuestionReviewItem,
  QuestionStat,
  RawQuestion,
  SessionMode,
} from '../types/exam';
import { shuffleArray } from '../utils/shuffle';
import { emitDataChanged } from './dataEvents';
import { db, type StoredTicketRecord } from './db';

interface IndexedQuestionEntry {
  ticket: StoredTicketRecord;
  question: RawQuestion;
}

function toPublicQuestion(ticket: StoredTicketRecord, q: RawQuestion): PublicExamQuestion {
  return {
    id: q.id,
    ticketId: ticket.id,
    ticketTitle: ticket.title,
    question_number: q.question_number,
    text: q.text,
    text_ru: q.text_ru,
    image_url: q.image_url,
    // Strictly omit is_correct, explanation, and explanation_ru before submission
    options: q.options.map((opt) => ({
      id: opt.id,
      text: opt.text,
      text_ru: opt.text_ru,
    })),
  };
}

export async function getPublicQuestionsForTicket(
  ticketId: string,
  options?: { shuffle?: boolean },
): Promise<{ ticketTitle: string; questions: PublicExamQuestion[] } | null> {
  const ticket = await db.tickets.get(ticketId);
  if (!ticket) return null;

  const list = ticket.questions.map((q) => toPublicQuestion(ticket, q));
  return {
    ticketTitle: ticket.title,
    questions: options?.shuffle ? shuffleArray(list) : list,
  };
}

export async function getPublicQuestionsRandom(count: number): Promise<PublicExamQuestion[]> {
  const tickets = await db.tickets.toArray();
  const pool: PublicExamQuestion[] = [];
  for (const ticket of tickets) {
    for (const q of ticket.questions) {
      pool.push(toPublicQuestion(ticket, q));
    }
  }
  const shuffled = shuffleArray(pool);
  return shuffled.slice(0, Math.min(count, shuffled.length));
}

export async function getPublicQuestionsByIds(questionIds: string[]): Promise<PublicExamQuestion[]> {
  const idSet = new Set(questionIds);
  const tickets = await db.tickets.toArray();
  const found = new Map<string, PublicExamQuestion>();

  for (const ticket of tickets) {
    for (const q of ticket.questions) {
      if (idSet.has(q.id)) {
        found.set(q.id, toPublicQuestion(ticket, q));
      }
    }
  }

  return questionIds
    .map((id) => found.get(id))
    .filter((q): q is PublicExamQuestion => Boolean(q));
}

async function buildQuestionLookup(questionIds: string[]): Promise<Map<string, IndexedQuestionEntry>> {
  const idSet = new Set(questionIds);
  const tickets = await db.tickets.toArray();
  const map = new Map<string, IndexedQuestionEntry>();

  for (const ticket of tickets) {
    for (const question of ticket.questions) {
      if (idSet.has(question.id)) {
        map.set(question.id, { ticket, question });
      }
    }
  }
  return map;
}

async function recordQuestionStat(
  entry: IndexedQuestionEntry,
  isCorrect: boolean,
  timestampIso: string,
): Promise<void> {
  const existing = await db.questionStats.get(entry.question.id);
  const next: QuestionStat = {
    questionId: entry.question.id,
    ticketId: entry.ticket.id,
    ticketTitle: entry.ticket.title,
    questionNumber: entry.question.question_number,
    text: entry.question.text,
    imageUrl: entry.question.image_url,
    attempts: (existing?.attempts ?? 0) + 1,
    correctAttempts: (existing?.correctAttempts ?? 0) + (isCorrect ? 1 : 0),
    incorrectAttempts: (existing?.incorrectAttempts ?? 0) + (isCorrect ? 0 : 1),
    lastAttemptAt: timestampIso,
    lastWasCorrect: isCorrect,
  };
  await db.questionStats.put(next);
}

/**
 * Evaluates a single question in Practice Mode only after the user selects an option.
 */
export async function checkPracticeAnswer(
  questionId: string,
  selectedOptionId: string,
): Promise<{
  isCorrect: boolean;
  correctOptionId: string;
  explanation: string | null;
}> {
  const lookup = await buildQuestionLookup([questionId]);
  const entry = lookup.get(questionId);
  if (!entry) {
    throw new Error('Question not found in local dataset.');
  }

  const correctOption = entry.question.options.find((o) => o.is_correct);
  if (!correctOption) {
    throw new Error('Question is missing a valid correct option.');
  }

  const isCorrect = correctOption.id === selectedOptionId;
  await recordQuestionStat(entry, isCorrect, new Date().toISOString());
  emitDataChanged();

  return {
    isCorrect,
    correctOptionId: correctOption.id,
    explanation: entry.question.explanation,
  };
}

/**
 * Evaluates a full exam/practice session upon completion and persists results to IndexedDB.
 */
export async function evaluateAndSaveAttempt(params: {
  mode: SessionMode;
  ticketId: string | null;
  ticketTitle: string;
  questionIds: string[];
  answers: Record<string, string>;
  startedAt: string;
  timeSpentSeconds: number;
  passThreshold: number;
}): Promise<ExamAttempt> {
  const lookup = await buildQuestionLookup(params.questionIds);
  const completedAt = new Date().toISOString();

  let correctCount = 0;
  let incorrectCount = 0;
  let unansweredCount = 0;
  const reviews: QuestionReviewItem[] = [];
  const statUpdates: Array<{ entry: IndexedQuestionEntry; isCorrect: boolean }> = [];

  for (const questionId of params.questionIds) {
    const entry = lookup.get(questionId);
    if (!entry) continue;

    const correctOption = entry.question.options.find((o) => o.is_correct);
    const correctOptionId = correctOption?.id ?? '';
    const selectedOptionId = params.answers[questionId] ?? null;
    const isCorrect = selectedOptionId !== null && selectedOptionId === correctOptionId;

    if (selectedOptionId === null) {
      unansweredCount += 1;
    } else if (isCorrect) {
      correctCount += 1;
    } else {
      incorrectCount += 1;
    }

    // Practice mode records per-question stats immediately on click; exam/random record on submit
    if (params.mode !== 'practice' && selectedOptionId !== null) {
      statUpdates.push({ entry, isCorrect });
    }

    reviews.push({
      questionId: entry.question.id,
      ticketId: entry.ticket.id,
      ticketTitle: entry.ticket.title,
      questionNumber: entry.question.question_number,
      text: entry.question.text,
      imageUrl: entry.question.image_url,
      options: entry.question.options.map((o) => ({ id: o.id, text: o.text })),
      selectedOptionId,
      correctOptionId,
      isCorrect,
      explanation: entry.question.explanation,
    });
  }

  const totalQuestions = reviews.length;
  const percentage = totalQuestions > 0 ? Math.round((correctCount / totalQuestions) * 100) : 0;
  const passed = totalQuestions > 0 && percentage >= params.passThreshold;

  const attempt: ExamAttempt = {
    id: crypto.randomUUID(),
    mode: params.mode,
    ticketId: params.ticketId,
    ticketTitle: params.ticketTitle,
    startedAt: params.startedAt,
    completedAt,
    timeSpentSeconds: Math.max(0, Math.round(params.timeSpentSeconds)),
    totalQuestions,
    correctCount,
    incorrectCount,
    unansweredCount,
    percentage,
    passThreshold: params.passThreshold,
    passed,
    reviews,
  };

  await db.transaction('rw', db.attempts, db.questionStats, async () => {
    await db.attempts.put(attempt);
    for (const item of statUpdates) {
      await recordQuestionStat(item.entry, item.isCorrect, completedAt);
    }
  });

  emitDataChanged();
  return attempt;
}
