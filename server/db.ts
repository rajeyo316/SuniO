import Database from 'better-sqlite3';
import path from 'path';
import type {
  ActionSource,
  ActivityRecord,
  AppLanguage,
  BackgroundJobFileMeta,
  BackgroundJobRecord,
  BackgroundJobStatus,
  Conversation,
  ConversationMessage,
  DocumentProcessingStatus,
  ExecutedActionRecord,
  ExpenseRecord,
  GroceryRecord,
  InboxEventRecord,
  MessageFeedback,
  MoneyLentRecord,
  PendingConfirmResultItem,
  PendingReviewStatus,
  ProcessTraceStep,
  ReminderRecord,
  ReviewActionDraft,
  ThoughtRecord,
  UserProfile,
} from '../src/types.ts';

import fs from 'fs';
import {
  getDefaultProjectDbPath,
  getWritableDataDir,
  isServerlessRuntime,
  resolveSunioDbPath,
} from './runtimeEnv.ts';

const defaultSunioDb = getDefaultProjectDbPath();
const resolvedDbPath = resolveSunioDbPath();
let activeStorageKind: 'disk-sqlite' | 'ephemeral-tmp-sqlite' | 'in-memory-sqlite' =
  isServerlessRuntime() ? 'ephemeral-tmp-sqlite' : 'disk-sqlite';

function ensureDbDirectoryAndSeed(targetPath: string): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(targetPath)) {
    for (const suffix of ['-shm', '-wal']) {
      if (fs.existsSync(targetPath + suffix)) {
        try {
          fs.unlinkSync(targetPath + suffix);
        } catch {
          // ignore stale sidecar cleanup errors
        }
      }
    }
    const seedSource =
      targetPath !== defaultSunioDb && fs.existsSync(defaultSunioDb)
        ? defaultSunioDb
        : null;
    if (seedSource) {
      try {
        fs.copyFileSync(seedSource, targetPath);
        try {
          fs.chmodSync(targetPath, 0o644);
        } catch {
          // ignore chmod notice
        }
        const seedWal = seedSource + '-wal';
        const seedShm = seedSource + '-shm';
        if (fs.existsSync(seedWal) && fs.statSync(seedWal).size > 0) {
          fs.copyFileSync(seedWal, targetPath + '-wal');
          if (fs.existsSync(seedShm)) {
            fs.copyFileSync(seedShm, targetPath + '-shm');
          }
        }
        console.log(`[SuniO DB] Initialized ${targetPath} from ${path.basename(seedSource)}.`);
      } catch (e) {
        console.warn('[SuniO DB] DB seed copy notice:', e);
      }
    }
  }
}

function openAndVerifySqlite(filePath: string): Database.Database {
  const candidate = new Database(filePath);
  try {
    candidate.pragma('journal_mode = WAL');
    candidate.pragma('foreign_keys = ON');
    const check = candidate.pragma('quick_check(1)', { simple: true });
    if (check !== 'ok') {
      throw new Error(`SQLite integrity check failed: ${String(check)}`);
    }
    return candidate;
  } catch (err) {
    try {
      candidate.close();
    } catch {
      // ignore close error
    }
    throw err;
  }
}

function openDatabaseSafely(targetPath: string): Database.Database {
  try {
    ensureDbDirectoryAndSeed(targetPath);
    const opened = openAndVerifySqlite(targetPath);
    activeStorageKind = isServerlessRuntime() ? 'ephemeral-tmp-sqlite' : 'disk-sqlite';
    return opened;
  } catch (err) {
    console.warn(`[SuniO DB] Failed to open DB at ${targetPath}, retrying in writable dir:`, err);
    const writableFallback = path.join(getWritableDataDir(), 'sunio.db');
    try {
      for (const suffix of ['-shm', '-wal']) {
        const p = writableFallback + suffix;
        if (fs.existsSync(p)) {
          fs.unlinkSync(p);
        }
      }
      ensureDbDirectoryAndSeed(writableFallback);
      const opened = openAndVerifySqlite(writableFallback);
      activeStorageKind = isServerlessRuntime() ? 'ephemeral-tmp-sqlite' : 'disk-sqlite';
      return opened;
    } catch (fallbackErr) {
      console.warn('[SuniO DB] Falling back to in-memory SQLite DB:', fallbackErr);
      const mem = new Database(':memory:');
      mem.pragma('foreign_keys = ON');
      activeStorageKind = 'in-memory-sqlite';
      return mem;
    }
  }
}

let activeDb: Database.Database = openDatabaseSafely(resolvedDbPath);
(globalThis as Record<string, unknown>).__sunioDbModuleLoaded = true;

export function getActiveDatabase(): Database.Database {
  return activeDb;
}

export function getSqliteStorageDetails(): {
  kind: 'disk-sqlite' | 'ephemeral-tmp-sqlite' | 'in-memory-sqlite';
  durable: boolean;
} {
  return {
    kind: activeStorageKind,
    durable: activeStorageKind === 'disk-sqlite',
  };
}

export function closeActiveDatabase(): void {
  try {
    if (activeDb && activeDb.open) {
      activeDb.close();
    }
  } catch {
    // ignore close error on previous handle
  }
}

export function reopenDatabase(targetPath = resolvedDbPath): Database.Database {
  closeActiveDatabase();
  activeDb = openDatabaseSafely(targetPath);
  initDatabase();
  return activeDb;
}

export const db: Database.Database = new Proxy({} as Database.Database, {
  get(_target, prop) {
    const value = Reflect.get(activeDb, prop, activeDb);
    if (typeof value === 'function') {
      return value.bind(activeDb);
    }
    return value;
  },
  set(_target, prop, value) {
    return Reflect.set(activeDb, prop, value, activeDb);
  },
  has(_target, prop) {
    return prop in activeDb;
  },
});

export function initDatabase(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'English',
      currency TEXT NOT NULL DEFAULT 'INR',
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'English',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
      source TEXT NOT NULL CHECK (source IN ('voice', 'text', 'whatsapp')),
      raw_text TEXT NOT NULL,
      transcript_language TEXT NOT NULL DEFAULT 'English',
      needs_clarification INTEGER NOT NULL DEFAULT 0,
      clarification_question TEXT,
      actions_json TEXT NOT NULL DEFAULT '[]',
      trace_steps_json TEXT NOT NULL DEFAULT '[]',
      reasoning TEXT,
      thinking_ms INTEGER,
      feedback TEXT CHECK (feedback IN ('like', 'dislike')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      item TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      category TEXT NOT NULL DEFAULT 'Other',
      date TEXT NOT NULL,
      expense_time TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      due_at TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'UTC',
      timezone_offset_minutes INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'completed')),
      notified_at TEXT,
      source TEXT NOT NULL DEFAULT 'voice' CHECK (source IN ('voice', 'text', 'whatsapp')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groceries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      item TEXT NOT NULL,
      quantity TEXT NOT NULL DEFAULT '',
      needed_date TEXT,
      category TEXT NOT NULL DEFAULT 'General',
      completed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS money_lent (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      person TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR',
      date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'repaid')),
      repaid_at TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS thoughts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      content TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'General',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL CHECK (source IN ('voice', 'text', 'whatsapp')),
      action_type TEXT NOT NULL,
      target_section TEXT NOT NULL,
      target_id INTEGER NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      endpoint TEXT NOT NULL UNIQUE,
      keys_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reminder_id INTEGER NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
      scheduled_for TEXT NOT NULL,
      delivered_at TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled',
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS whatsapp_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wa_message_id TEXT,
      from_number TEXT,
      message_type TEXT NOT NULL,
      raw_content TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recognized_intents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
      message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
      intent_type TEXT NOT NULL,
      entities_json TEXT NOT NULL DEFAULT '{}',
      confidence REAL NOT NULL DEFAULT 1.0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_vocabulary (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      term TEXT NOT NULL,
      canonical_value TEXT NOT NULL,
      target_section TEXT NOT NULL,
      preferred_category TEXT NOT NULL DEFAULT '',
      usage_count INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      UNIQUE(term, target_section)
    );

    CREATE TABLE IF NOT EXISTS intent_examples (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      language TEXT NOT NULL DEFAULT 'Hinglish',
      phrase TEXT NOT NULL UNIQUE,
      intent_summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_corrections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_text TEXT NOT NULL,
      corrected_text TEXT NOT NULL,
      target_section TEXT NOT NULL,
      record_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calculation_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
      message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
      label TEXT NOT NULL DEFAULT '',
      operator TEXT NOT NULL DEFAULT '+',
      amount_paise INTEGER NOT NULL,
      is_expense INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inbox_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL CHECK (event_type IN ('reminder_scheduled', 'reminder_alert', 'system_notice')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Reminders',
      related_section TEXT,
      related_id INTEGER,
      delivery_status TEXT NOT NULL DEFAULT 'scheduled',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      read_at TEXT
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT PRIMARY KEY,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS action_idempotency (
      action_key TEXT PRIMARY KEY,
      target_section TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS learning_memory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_key TEXT NOT NULL DEFAULT 'default',
      original_phrase TEXT NOT NULL,
      normalized_phrase TEXT NOT NULL,
      normalized_meaning TEXT NOT NULL,
      detected_intent TEXT NOT NULL,
      extracted_entities_json TEXT NOT NULL DEFAULT '{}',
      user_shorthand TEXT NOT NULL DEFAULT '',
      language_preference TEXT NOT NULL DEFAULT 'English',
      confirmed_action TEXT NOT NULL DEFAULT '',
      target_section TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      is_user_correction INTEGER NOT NULL DEFAULT 0,
      is_confirmed INTEGER NOT NULL DEFAULT 1,
      confidence_score REAL NOT NULL DEFAULT 0.9,
      usage_count INTEGER NOT NULL DEFAULT 1,
      last_used_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_key, normalized_phrase, target_section, detected_intent)
    );

    CREATE TABLE IF NOT EXISTS intelligence_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      turn_id TEXT NOT NULL,
      user_key TEXT NOT NULL DEFAULT 'default',
      source TEXT NOT NULL,
      transcript TEXT NOT NULL,
      detected_intents_json TEXT NOT NULL DEFAULT '[]',
      extracted_entities_json TEXT NOT NULL DEFAULT '[]',
      validation_errors_json TEXT NOT NULL DEFAULT '[]',
      execution_results_json TEXT NOT NULL DEFAULT '[]',
      memory_hits_count INTEGER NOT NULL DEFAULT 0,
      model_used TEXT NOT NULL DEFAULT 'deterministic',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS processed_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_key TEXT NOT NULL DEFAULT 'default',
      file_hash TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
      message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'completed',
      actions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      UNIQUE(user_key, file_hash)
    );

    CREATE TABLE IF NOT EXISTS background_jobs (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      job_type TEXT NOT NULL DEFAULT 'document_analysis',
      status TEXT NOT NULL,
      stage_label TEXT NOT NULL DEFAULT '',
      progress INTEGER NOT NULL DEFAULT 0,
      user_key TEXT NOT NULL DEFAULT 'default',
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      user_message_id INTEGER,
      assistant_message_id INTEGER,
      source TEXT NOT NULL DEFAULT 'text',
      language TEXT NOT NULL DEFAULT 'English',
      timezone TEXT NOT NULL DEFAULT 'UTC',
      timezone_offset_minutes INTEGER NOT NULL DEFAULT 0,
      prompt_text TEXT NOT NULL DEFAULT '',
      files_json TEXT NOT NULL DEFAULT '[]',
      result_summary TEXT NOT NULL DEFAULT '',
      document_status TEXT,
      pending_count INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_background_jobs_status_created
      ON background_jobs(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_background_jobs_conv
      ON background_jobs(conversation_id, created_at DESC);
  `);

  const messageCols = db.prepare(`PRAGMA table_info(messages)`).all() as Array<{ name: string }>;
  if (!messageCols.some((c) => c.name === 'trace_steps_json')) {
    db.exec(`ALTER TABLE messages ADD COLUMN trace_steps_json TEXT NOT NULL DEFAULT '[]'`);
  }
  if (!messageCols.some((c) => c.name === 'reasoning')) {
    db.exec(`ALTER TABLE messages ADD COLUMN reasoning TEXT`);
  }
  if (!messageCols.some((c) => c.name === 'thinking_ms')) {
    db.exec(`ALTER TABLE messages ADD COLUMN thinking_ms INTEGER`);
  }
  if (!messageCols.some((c) => c.name === 'feedback')) {
    db.exec(`ALTER TABLE messages ADD COLUMN feedback TEXT`);
  }
  if (!messageCols.some((c) => c.name === 'review_items_json')) {
    db.exec(`ALTER TABLE messages ADD COLUMN review_items_json TEXT NOT NULL DEFAULT '[]'`);
  }
  if (!messageCols.some((c) => c.name === 'document_status')) {
    db.exec(`ALTER TABLE messages ADD COLUMN document_status TEXT`);
  }
  if (!messageCols.some((c) => c.name === 'review_status')) {
    db.exec(`ALTER TABLE messages ADD COLUMN review_status TEXT`);
  }
  if (!messageCols.some((c) => c.name === 'confirm_results_json')) {
    db.exec(`ALTER TABLE messages ADD COLUMN confirm_results_json TEXT NOT NULL DEFAULT '[]'`);
  }

  const reminderCols = db.prepare(`PRAGMA table_info(reminders)`).all() as Array<{ name: string }>;
  if (!reminderCols.some((c) => c.name === 'timezone')) {
    db.exec(`ALTER TABLE reminders ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'`);
  }
  if (!reminderCols.some((c) => c.name === 'timezone_offset_minutes')) {
    db.exec(`ALTER TABLE reminders ADD COLUMN timezone_offset_minutes INTEGER NOT NULL DEFAULT 0`);
  }
  if (!reminderCols.some((c) => c.name === 'is_all_day')) {
    db.exec(`ALTER TABLE reminders ADD COLUMN is_all_day INTEGER NOT NULL DEFAULT 0`);
  }

  const profileCols = db.prepare(`PRAGMA table_info(profile)`).all() as Array<{ name: string }>;
  if (!profileCols.some((c) => c.name === 'timezone')) {
    db.exec(`ALTER TABLE profile ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata'`);
  }

  const expenseCols = db.prepare(`PRAGMA table_info(expenses)`).all() as Array<{ name: string }>;
  if (!expenseCols.some((c) => c.name === 'expense_time')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN expense_time TEXT NOT NULL DEFAULT ''`);
  }
  if (!expenseCols.some((c) => c.name === 'amount_paise')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN amount_paise INTEGER`);
    db.exec(`UPDATE expenses SET amount_paise = ROUND(amount * 100) WHERE amount_paise IS NULL`);
  }
  if (!expenseCols.some((c) => c.name === 'canonical_item')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN canonical_item TEXT NOT NULL DEFAULT ''`);
  }
  if (!expenseCols.some((c) => c.name === 'quantity')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN quantity REAL`);
  }
  if (!expenseCols.some((c) => c.name === 'unit')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN unit TEXT NOT NULL DEFAULT ''`);
  }
  if (!expenseCols.some((c) => c.name === 'correction_of_id')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN correction_of_id INTEGER`);
  }
  if (!expenseCols.some((c) => c.name === 'unit_price')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN unit_price REAL`);
  }
  if (!expenseCols.some((c) => c.name === 'unit_price_paise')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN unit_price_paise INTEGER`);
  }
  if (!expenseCols.some((c) => c.name === 'price_mode')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN price_mode TEXT NOT NULL DEFAULT 'total'`);
  }

  const groceryCols = db.prepare(`PRAGMA table_info(groceries)`).all() as Array<{ name: string }>;
  if (!groceryCols.some((c) => c.name === 'needed_date')) {
    db.exec(`ALTER TABLE groceries ADD COLUMN needed_date TEXT`);
  }
  if (!groceryCols.some((c) => c.name === 'category')) {
    db.exec(`ALTER TABLE groceries ADD COLUMN category TEXT NOT NULL DEFAULT 'General'`);
  }
  if (!groceryCols.some((c) => c.name === 'canonical_item')) {
    db.exec(`ALTER TABLE groceries ADD COLUMN canonical_item TEXT NOT NULL DEFAULT ''`);
  }
  if (!groceryCols.some((c) => c.name === 'quantity_value')) {
    db.exec(`ALTER TABLE groceries ADD COLUMN quantity_value REAL`);
  }
  if (!groceryCols.some((c) => c.name === 'unit')) {
    db.exec(`ALTER TABLE groceries ADD COLUMN unit TEXT NOT NULL DEFAULT ''`);
  }

  const lentCols = db.prepare(`PRAGMA table_info(money_lent)`).all() as Array<{ name: string }>;
  if (!lentCols.some((c) => c.name === 'amount_paise')) {
    db.exec(`ALTER TABLE money_lent ADD COLUMN amount_paise INTEGER`);
    db.exec(`UPDATE money_lent SET amount_paise = ROUND(amount * 100) WHERE amount_paise IS NULL`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      rev INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_tombstones (
      table_name TEXT NOT NULL,
      record_id INTEGER NOT NULL,
      deleted_at TEXT NOT NULL,
      PRIMARY KEY (table_name, record_id)
    );

    CREATE INDEX IF NOT EXISTS idx_expenses_date_id ON expenses(date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_reminders_status_due ON reminders(status, due_at);
    CREATE INDEX IF NOT EXISTS idx_groceries_completed_id ON groceries(completed, id DESC);
    CREATE INDEX IF NOT EXISTS idx_money_lent_status_id ON money_lent(status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_conv_id ON messages(conversation_id, id);
    CREATE INDEX IF NOT EXISTS idx_learning_memory_user_rank
      ON learning_memory(user_key, is_confirmed, is_user_correction DESC, confidence_score DESC, usage_count DESC);
    CREATE INDEX IF NOT EXISTS idx_intelligence_logs_user_created
      ON intelligence_logs(user_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_processed_documents_user_hash
      ON processed_documents(user_key, file_hash);
  `);

  const now = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO profile (id, name, language, currency, timezone, updated_at) VALUES (1, '', 'English', 'INR', 'Asia/Kolkata', ?)`
  ).run(now);
  db.prepare(
    `INSERT OR IGNORE INTO sync_meta (id, rev, updated_at) VALUES (1, 0, ?)`
  ).run(now);

  // Seed lightweight intent interpretation examples (not user data!) to guide mixed-intent & math routing
  const exampleCount = db.prepare(`SELECT COUNT(*) AS count FROM intent_examples`).get() as {
    count: number;
  };
  if ((exampleCount?.count || 0) === 0) {
    const insertEx = db.prepare(
      `INSERT OR IGNORE INTO intent_examples (language, phrase, intent_summary, created_at) VALUES (?, ?, ?, ?)`
    );
    insertEx.run(
      'Hinglish',
      '100 plus 50. Nahi, 20 minus kar do.',
      'Pure math calculation only (result 130). Do NOT create an expense record.',
      now
    );
    insertEx.run(
      'Hinglish',
      'Aaj 60 rupaye aloo par kharch hue. Rajeyo ko 500 udhaar diye. Kal 8 baje dawai yaad dilana. Aur bread grocery mein add kar do.',
      'Emit 4 actions: expense_add(Aloo, 60), money_lent_add(Rajeyo, 500), reminder_add(Dawai / Take medicine, tomorrow 08:00 local), grocery_add(Bread).',
      now
    );
    insertEx.run(
      'Hinglish',
      '60 plus 30. Isme 20 minus kar do. Ab 5 se multiply kar.',
      'Pure sequential math calculation ((60 + 30 - 20) * 5 = 350). Do NOT log as expense.',
      now
    );
  }

  pruneOldIdempotencyKeys();
}

export function bumpSyncRevision(): number {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO sync_meta (id, rev, updated_at) VALUES (1, 1, ?)
     ON CONFLICT(id) DO UPDATE SET rev = sync_meta.rev + 1, updated_at = excluded.updated_at`
  ).run(now);
  const row = db.prepare(`SELECT rev FROM sync_meta WHERE id = 1`).get() as { rev: number } | undefined;
  return row?.rev ?? 1;
}

export function recordSyncTombstone(tableName: string, recordId: number): void {
  if (!Number.isInteger(recordId) || recordId <= 0) return;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO sync_tombstones (table_name, record_id, deleted_at)
     VALUES (?, ?, ?)
     ON CONFLICT(table_name, record_id) DO UPDATE SET deleted_at = excluded.deleted_at`
  ).run(tableName, recordId, now);
  bumpSyncRevision();
}

export function getProfile(): UserProfile {
  const row = db
    .prepare(`SELECT id, name, language, currency, timezone, updated_at FROM profile WHERE id = 1`)
    .get() as UserProfile | undefined;

  if (!row) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO profile (id, name, language, currency, timezone, updated_at) VALUES (1, '', 'English', 'INR', 'Asia/Kolkata', ?)`
    ).run(now);
    return {
      id: 1,
      name: '',
      language: 'English',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
      updated_at: now,
    };
  }
  return {
    ...row,
    timezone: row.timezone && row.timezone.trim() ? row.timezone.trim() : 'Asia/Kolkata',
  };
}

export function updateProfile(fields: {
  name?: string;
  language?: AppLanguage;
  currency?: string;
  timezone?: string;
}): UserProfile {
  const current = getProfile();
  const nextName = fields.name !== undefined ? fields.name.trim() : current.name;
  const nextLang = fields.language !== undefined ? fields.language : current.language;
  const nextCurrency =
    fields.currency !== undefined && fields.currency.trim()
      ? fields.currency.trim().toUpperCase()
      : current.currency;
  const nextTimezone =
    fields.timezone !== undefined && fields.timezone.trim()
      ? fields.timezone.trim()
      : current.timezone || 'Asia/Kolkata';
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE profile SET name = ?, language = ?, currency = ?, timezone = ?, updated_at = ? WHERE id = 1`
  ).run(nextName, nextLang, nextCurrency, nextTimezone, now);

  return getProfile();
}

export function listConversations(): Conversation[] {
  return db
    .prepare(
      `SELECT c.id, c.title, c.language, c.created_at, c.updated_at,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
       FROM conversations c
       ORDER BY c.updated_at DESC
       LIMIT 30`
    )
    .all() as Conversation[];
}

function escapeSqlLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

function buildSnippetAroundMatch(rawText: string, query: string): string | null {
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  const idx = normalized.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return normalized.slice(0, 84);
  const start = Math.max(0, idx - 24);
  const end = Math.min(normalized.length, idx + query.length + 52);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < normalized.length ? '…' : '';
  return `${prefix}${normalized.slice(start, end)}${suffix}`;
}

export function searchConversations(rawQuery: string): Conversation[] {
  const clean = rawQuery.trim();
  if (!clean) return listConversations();
  const pattern = `%${escapeSqlLikePattern(clean)}%`;

  const rows = db
    .prepare(
      `SELECT c.id, c.title, c.language, c.created_at, c.updated_at,
        (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
        (
          SELECT m2.raw_text
          FROM messages m2
          WHERE m2.conversation_id = c.id AND m2.raw_text LIKE ? ESCAPE '\\'
          ORDER BY m2.id DESC
          LIMIT 1
        ) AS matched_message
       FROM conversations c
       WHERE c.title LIKE ? ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM messages m3
            WHERE m3.conversation_id = c.id AND m3.raw_text LIKE ? ESCAPE '\\'
          )
       ORDER BY
         CASE WHEN c.title LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
         c.updated_at DESC
       LIMIT 30`
    )
    .all(pattern, pattern, pattern, pattern) as Array<
    Conversation & { matched_message?: string | null }
  >;

  return rows.map(({ matched_message, ...conv }) => ({
    ...conv,
    matched_snippet: matched_message ? buildSnippetAroundMatch(matched_message, clean) : null,
  }));
}

export function getConversationMessages(conversationId: number): ConversationMessage[] {
  const rows = db
    .prepare(
      `SELECT id, conversation_id, role, source, raw_text, transcript_language, needs_clarification, clarification_question, actions_json, review_items_json, review_status, confirm_results_json, document_status, trace_steps_json, reasoning, thinking_ms, feedback, created_at
       FROM messages
       WHERE conversation_id = ?
       ORDER BY id ASC`
    )
    .all(conversationId) as Array<{
    id: number;
    conversation_id: number;
    role: 'user' | 'assistant';
    source: 'voice' | 'text' | 'whatsapp';
    raw_text: string;
    transcript_language: AppLanguage;
    needs_clarification: number;
    clarification_question: string | null;
    actions_json: string;
    review_items_json: string;
    review_status: PendingReviewStatus | null;
    confirm_results_json: string;
    document_status: DocumentProcessingStatus | null;
    trace_steps_json: string;
    reasoning: string | null;
    thinking_ms: number | null;
    feedback: MessageFeedback;
    created_at: string;
  }>;

  return rows.map((r) => {
    let parsed: ExecutedActionRecord[] = [];
    try {
      parsed = JSON.parse(r.actions_json || '[]') as ExecutedActionRecord[];
    } catch {
      parsed = [];
    }
    let parsedReviewItems: ReviewActionDraft[] = [];
    try {
      parsedReviewItems = JSON.parse(r.review_items_json || '[]') as ReviewActionDraft[];
    } catch {
      parsedReviewItems = [];
    }
    let parsedConfirmResults: PendingConfirmResultItem[] = [];
    try {
      parsedConfirmResults = JSON.parse(r.confirm_results_json || '[]') as PendingConfirmResultItem[];
    } catch {
      parsedConfirmResults = [];
    }
    let parsedTrace: ProcessTraceStep[] = [];
    try {
      parsedTrace = JSON.parse(r.trace_steps_json || '[]') as ProcessTraceStep[];
    } catch {
      parsedTrace = [];
    }
    return {
      id: r.id,
      conversation_id: r.conversation_id,
      role: r.role,
      source: r.source,
      raw_text: r.raw_text,
      transcript_language: r.transcript_language,
      needs_clarification: Boolean(r.needs_clarification),
      clarification_question: r.clarification_question,
      actions: parsed,
      review_items: parsedReviewItems.length > 0 ? parsedReviewItems : undefined,
      review_status: r.review_status ?? (parsedReviewItems.length > 0 ? 'pending' : null),
      confirm_results: parsedConfirmResults.length > 0 ? parsedConfirmResults : undefined,
      document_status: r.document_status ?? null,
      trace_steps: parsedTrace,
      reasoning: r.reasoning ?? null,
      thinking_ms: r.thinking_ms ?? null,
      feedback: r.feedback ?? null,
      created_at: r.created_at,
    };
  });
}

export function updateMessageFeedback(messageId: number, feedback: MessageFeedback): void {
  db.prepare(`UPDATE messages SET feedback = ? WHERE id = ?`).run(feedback ?? null, messageId);
}

export function listExpenses(): { items: ExpenseRecord[]; total: number; byCategory: Record<string, number> } {
  const items = db
    .prepare(`SELECT * FROM expenses ORDER BY date DESC, id DESC`)
    .all() as ExpenseRecord[];
  const byCategory: Record<string, number> = {};
  let total = 0;
  for (const exp of items) {
    total += Number(exp.amount) || 0;
    byCategory[exp.category] = (byCategory[exp.category] || 0) + (Number(exp.amount) || 0);
  }
  return { items, total: Number(total.toFixed(2)), byCategory };
}

export function listReminders(): ReminderRecord[] {
  return db
    .prepare(`SELECT * FROM reminders ORDER BY status ASC, due_at ASC, id DESC`)
    .all() as ReminderRecord[];
}

export function listGroceries(): GroceryRecord[] {
  return db
    .prepare(`SELECT * FROM groceries ORDER BY completed ASC, id DESC`)
    .all() as GroceryRecord[];
}

export function listMoneyLent(): { items: MoneyLentRecord[]; pendingTotal: number; repaidTotal: number } {
  const items = db
    .prepare(`SELECT * FROM money_lent ORDER BY status ASC, date DESC, id DESC`)
    .all() as MoneyLentRecord[];
  let pendingTotal = 0;
  let repaidTotal = 0;
  for (const row of items) {
    if (row.status === 'pending') {
      pendingTotal += Number(row.amount) || 0;
    } else {
      repaidTotal += Number(row.amount) || 0;
    }
  }
  return {
    items,
    pendingTotal: Number(pendingTotal.toFixed(2)),
    repaidTotal: Number(repaidTotal.toFixed(2)),
  };
}

export function listThoughts(): ThoughtRecord[] {
  return db.prepare(`SELECT * FROM thoughts ORDER BY id DESC`).all() as ThoughtRecord[];
}

export function listActivity(sourceFilter?: string): ActivityRecord[] {
  if (sourceFilter && ['voice', 'text', 'whatsapp'].includes(sourceFilter)) {
    return db
      .prepare(`SELECT * FROM activity_log WHERE source = ? ORDER BY id DESC LIMIT 200`)
      .all(sourceFilter) as ActivityRecord[];
  }
  return db.prepare(`SELECT * FROM activity_log ORDER BY id DESC LIMIT 200`).all() as ActivityRecord[];
}

export function createInboxEvent(params: {
  eventType: 'reminder_scheduled' | 'reminder_alert' | 'system_notice';
  title: string;
  message: string;
  category?: string;
  relatedSection?: string | null;
  relatedId?: number | null;
  deliveryStatus?: string;
}): number {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO inbox_events (event_type, title, message, category, related_section, related_id, delivery_status, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .run(
      params.eventType,
      params.title,
      params.message,
      params.category || 'Reminders',
      params.relatedSection ?? null,
      params.relatedId ?? null,
      params.deliveryStatus || 'scheduled',
      now
    );
  return Number(info.lastInsertRowid);
}

export function listInboxEvents(): { items: InboxEventRecord[]; unreadCount: number } {
  const items = db
    .prepare(`SELECT * FROM inbox_events ORDER BY id DESC LIMIT 150`)
    .all() as InboxEventRecord[];
  const unreadRow = db
    .prepare(`SELECT COUNT(*) AS count FROM inbox_events WHERE is_read = 0`)
    .get() as { count: number };
  return {
    items,
    unreadCount: unreadRow?.count || 0,
  };
}

export function markInboxEventRead(id: number): { items: InboxEventRecord[]; unreadCount: number } {
  const now = new Date().toISOString();
  db.prepare(`UPDATE inbox_events SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE id = ?`).run(
    now,
    id
  );
  return listInboxEvents();
}

export function markAllInboxEventsRead(): { items: InboxEventRecord[]; unreadCount: number } {
  const now = new Date().toISOString();
  db.prepare(`UPDATE inbox_events SET is_read = 1, read_at = COALESCE(read_at, ?) WHERE is_read = 0`).run(
    now
  );
  return listInboxEvents();
}

export function pruneOldIdempotencyKeys(): void {
  const cutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`DELETE FROM idempotency_keys WHERE created_at < ?`).run(cutoffIso);
}

interface RawBackgroundJobRow {
  id: string;
  idempotency_key: string;
  job_type: 'document_analysis';
  status: BackgroundJobStatus;
  stage_label: string;
  progress: number;
  user_key: string;
  conversation_id: number | null;
  user_message_id: number | null;
  assistant_message_id: number | null;
  source: ActionSource;
  language: AppLanguage;
  timezone: string;
  timezone_offset_minutes: number;
  prompt_text: string;
  files_json: string;
  result_summary: string;
  document_status: DocumentProcessingStatus | null;
  pending_count: number;
  error: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  completed_at: string | null;
}

function mapBackgroundJobRow(row: RawBackgroundJobRow): BackgroundJobRecord {
  let files: BackgroundJobFileMeta[] = [];
  try {
    files = JSON.parse(row.files_json || '[]') as BackgroundJobFileMeta[];
  } catch {
    files = [];
  }
  return {
    id: row.id,
    idempotency_key: row.idempotency_key,
    job_type: row.job_type,
    status: row.status,
    stage_label: row.stage_label,
    progress: row.progress,
    user_key: row.user_key,
    conversation_id: row.conversation_id ?? null,
    user_message_id: row.user_message_id ?? null,
    assistant_message_id: row.assistant_message_id ?? null,
    source: row.source,
    language: row.language,
    timezone: row.timezone,
    timezone_offset_minutes: row.timezone_offset_minutes,
    prompt_text: row.prompt_text,
    files,
    result_summary: row.result_summary || '',
    document_status: row.document_status ?? null,
    pending_count: row.pending_count ?? 0,
    error: row.error ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    started_at: row.started_at ?? null,
    completed_at: row.completed_at ?? null,
  };
}

export function createBackgroundJob(params: {
  id: string;
  idempotencyKey: string;
  jobType?: 'document_analysis';
  status: BackgroundJobStatus;
  stageLabel: string;
  progress: number;
  userKey: string;
  conversationId: number | null;
  userMessageId: number | null;
  source: ActionSource;
  language: AppLanguage;
  timezone: string;
  timezoneOffsetMinutes: number;
  promptText: string;
  files: BackgroundJobFileMeta[];
}): BackgroundJobRecord {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO background_jobs (
       id, idempotency_key, job_type, status, stage_label, progress, user_key,
       conversation_id, user_message_id, assistant_message_id, source, language,
       timezone, timezone_offset_minutes, prompt_text, files_json, result_summary,
       document_status, pending_count, error, created_at, updated_at, started_at, completed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, '', NULL, 0, NULL, ?, ?, NULL, NULL)`
  ).run(
    params.id,
    params.idempotencyKey,
    params.jobType || 'document_analysis',
    params.status,
    params.stageLabel,
    Math.max(0, Math.min(100, Math.round(params.progress))),
    params.userKey,
    params.conversationId ?? null,
    params.userMessageId ?? null,
    params.source,
    params.language,
    params.timezone || 'UTC',
    Number.isFinite(params.timezoneOffsetMinutes) ? params.timezoneOffsetMinutes : 0,
    params.promptText || '',
    JSON.stringify(params.files || []),
    now,
    now
  );
  return getBackgroundJob(params.id)!;
}

export function getBackgroundJob(id: string, userKey?: string): BackgroundJobRecord | null {
  const row = userKey
    ? (db
        .prepare(`SELECT * FROM background_jobs WHERE id = ? AND user_key = ?`)
        .get(id, userKey) as RawBackgroundJobRow | undefined)
    : (db
        .prepare(`SELECT * FROM background_jobs WHERE id = ?`)
        .get(id) as RawBackgroundJobRow | undefined);
  return row ? mapBackgroundJobRow(row) : null;
}

export function getBackgroundJobByIdempotencyKey(
  idempotencyKey: string,
  userKey?: string
): BackgroundJobRecord | null {
  const row = userKey
    ? (db
        .prepare(`SELECT * FROM background_jobs WHERE idempotency_key = ? AND user_key = ?`)
        .get(idempotencyKey, userKey) as RawBackgroundJobRow | undefined)
    : (db
        .prepare(`SELECT * FROM background_jobs WHERE idempotency_key = ?`)
        .get(idempotencyKey) as RawBackgroundJobRow | undefined);
  return row ? mapBackgroundJobRow(row) : null;
}

export function listBackgroundJobs(limit = 40, userKey?: string): BackgroundJobRecord[] {
  const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
  const rows = userKey
    ? (db
        .prepare(`SELECT * FROM background_jobs WHERE user_key = ? ORDER BY created_at DESC LIMIT ?`)
        .all(userKey, safeLimit) as RawBackgroundJobRow[])
    : (db
        .prepare(`SELECT * FROM background_jobs ORDER BY created_at DESC LIMIT ?`)
        .all(safeLimit) as RawBackgroundJobRow[]);
  return rows.map(mapBackgroundJobRow);
}

export function listIncompleteBackgroundJobs(): BackgroundJobRecord[] {
  const rows = db
    .prepare(
      `SELECT * FROM background_jobs
       WHERE status NOT IN ('completed', 'failed')
       ORDER BY created_at ASC`
    )
    .all() as RawBackgroundJobRow[];
  return rows.map(mapBackgroundJobRow);
}

export function updateBackgroundJob(
  id: string,
  patch: {
    status?: BackgroundJobStatus;
    stageLabel?: string;
    progress?: number;
    conversationId?: number | null;
    userMessageId?: number | null;
    assistantMessageId?: number | null;
    files?: BackgroundJobFileMeta[];
    resultSummary?: string;
    documentStatus?: DocumentProcessingStatus | null;
    pendingCount?: number;
    error?: string | null;
    startedAt?: string | null;
    completedAt?: string | null;
  }
): BackgroundJobRecord | null {
  const existing = db
    .prepare(`SELECT * FROM background_jobs WHERE id = ?`)
    .get(id) as RawBackgroundJobRow | undefined;
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextStatus = patch.status ?? existing.status;
  const nextStageLabel = patch.stageLabel ?? existing.stage_label;
  const nextProgress =
    patch.progress !== undefined
      ? Math.max(0, Math.min(100, Math.round(patch.progress)))
      : existing.progress;

  db.prepare(
    `UPDATE background_jobs
     SET status = ?,
         stage_label = ?,
         progress = ?,
         conversation_id = ?,
         user_message_id = ?,
         assistant_message_id = ?,
         files_json = ?,
         result_summary = ?,
         document_status = ?,
         pending_count = ?,
         error = ?,
         updated_at = ?,
         started_at = ?,
         completed_at = ?
     WHERE id = ?`
  ).run(
    nextStatus,
    nextStageLabel,
    nextProgress,
    patch.conversationId !== undefined ? (patch.conversationId ?? null) : existing.conversation_id,
    patch.userMessageId !== undefined ? (patch.userMessageId ?? null) : existing.user_message_id,
    patch.assistantMessageId !== undefined
      ? (patch.assistantMessageId ?? null)
      : existing.assistant_message_id,
    patch.files !== undefined ? JSON.stringify(patch.files) : existing.files_json,
    patch.resultSummary !== undefined ? patch.resultSummary : existing.result_summary,
    patch.documentStatus !== undefined ? (patch.documentStatus ?? null) : existing.document_status,
    patch.pendingCount !== undefined ? patch.pendingCount : existing.pending_count,
    patch.error !== undefined ? (patch.error ?? null) : existing.error,
    now,
    patch.startedAt !== undefined ? (patch.startedAt ?? null) : existing.started_at,
    patch.completedAt !== undefined ? (patch.completedAt ?? null) : existing.completed_at,
    id
  );
  return getBackgroundJob(id);
}
