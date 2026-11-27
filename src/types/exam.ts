export interface TicketIndexItem {
  id: string;
  title: string;
  question_count: number;
}

export interface TicketIndexFile {
  items: TicketIndexItem[];
}

export interface RawOption {
  id: string;
  text: string;
  text_ru: string | null;
  is_correct: boolean;
}

export interface RawQuestion {
  id: string;
  text: string;
  text_ru: string | null;
  explanation: string | null;
  explanation_ru: string | null;
  image_url: string | null;
  question_number: number;
  options: RawOption[];
}

export interface RawTicket {
  id: string;
  title: string;
  question_count: number;
  questions: RawQuestion[];
}

export interface DatasetExport {
  schema_version: number;
  source: string;
  exported_at: string;
  ticket_count: number;
  question_count: number;
  tickets: RawTicket[];
}

/** Stripped option type exposed to active Exam / Practice UI before submission */
export interface PublicExamOption {
  id: string;
  text: string;
  text_ru: string | null;
}

/** Stripped question type exposed to active Exam / Practice UI before submission */
export interface PublicExamQuestion {
  id: string;
  ticketId: string;
  ticketTitle: string;
  question_number: number;
  text: string;
  text_ru: string | null;
  image_url: string | null;
  options: PublicExamOption[];
}

export type SessionMode = 'ticket_exam' | 'practice' | 'random_exam';

export interface QuestionReviewItem {
  questionId: string;
  ticketId: string;
  ticketTitle: string;
  questionNumber: number;
  text: string;
  imageUrl: string | null;
  options: Array<{ id: string; text: string }>;
  selectedOptionId: string | null;
  correctOptionId: string;
  isCorrect: boolean;
  explanation: string | null;
}

export interface ExamAttempt {
  id: string;
  mode: SessionMode;
  ticketId: string | null;
  ticketTitle: string;
  startedAt: string;
  completedAt: string;
  timeSpentSeconds: number;
  totalQuestions: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  percentage: number;
  passThreshold: number;
  passed: boolean;
  reviews: QuestionReviewItem[];
}

export interface QuestionStat {
  questionId: string;
  ticketId: string;
  ticketTitle: string;
  questionNumber: number;
  text: string;
  imageUrl: string | null;
  attempts: number;
  correctAttempts: number;
  incorrectAttempts: number;
  lastAttemptAt: string;
  lastWasCorrect: boolean;
}

export interface DownloadFailureRecord {
  id: string;
  title: string;
  error: string;
  attempts: number;
  failedAt: string;
  isCorsLikely: boolean;
}

export interface UserSettings {
  theme: 'light' | 'dark';
  language: 'en' | 'uz';
  passThresholdPercent: number;
  secondsPerQuestion: number;
  defaultRandomQuestionCount: number;
  autoAdvanceOnPractice: boolean;
}
