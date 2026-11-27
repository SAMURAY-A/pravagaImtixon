import Dexie, { type Table } from 'dexie';
import type {
  DownloadFailureRecord,
  ExamAttempt,
  QuestionStat,
  RawTicket,
} from '../types/exam';

export interface StoredTicketRecord extends RawTicket {
  ticketNumber: number;
  downloadedAt: string;
}

export interface StoredMetaRecord {
  key: string;
  value: string;
}

class PravaDatabase extends Dexie {
  tickets!: Table<StoredTicketRecord, string>;
  attempts!: Table<ExamAttempt, string>;
  questionStats!: Table<QuestionStat, string>;
  downloadFailures!: Table<DownloadFailureRecord, string>;
  meta!: Table<StoredMetaRecord, string>;

  constructor() {
    super('avtoprava_db');
    this.version(1).stores({
      tickets: 'id, ticketNumber, title, downloadedAt',
      attempts: 'id, mode, ticketId, completedAt, passed',
      questionStats: 'questionId, ticketId, incorrectAttempts, attempts, lastAttemptAt',
      downloadFailures: 'id, failedAt',
      meta: 'key',
    });
  }
}

export const db = new PravaDatabase();
