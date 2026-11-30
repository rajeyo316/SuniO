import crypto from 'crypto';
import zlib from 'zlib';
import type { Request, Response } from 'express';
import { bumpSyncRevision, db } from './db.ts';
import { isServerlessRuntime } from './runtimeEnv.ts';

const COOKIE_PREFIX = 'sunio_ws_v1';
const GUEST_SID_COOKIE = 'sunio_guest_sid';
const CHUNK_SIZE = 3200;
const MAX_COOKIE_CHUNKS = 4;
const KV_ROW_LIMIT = 1000;
const COOKIE_ROW_LIMIT = 120;

interface RequestWithGuestSession extends Request {
  __sunioGuestSession?: {
    guestId: string;
    isNew: boolean;
  };
}

let activeContainerGuestId: string | null = null;
let lastKvHealthOkAt = 0;

interface SyncProfile {
  name: string;
  language: string;
  currency: string;
  timezone: string;
  updated_at: string;
}

interface SyncExpenseRow {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  item: string;
  canonical_item: string;
  amount: number;
  amount_paise: number | null;
  unit_price: number | null;
  unit_price_paise: number | null;
  price_mode: string;
  currency: string;
  category: string;
  quantity: number | null;
  unit: string;
  date: string;
  expense_time: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

interface SyncReminderRow {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  title: string;
  due_at: string;
  timezone: string;
  timezone_offset_minutes: number;
  is_all_day: number;
  status: string;
  notified_at: string | null;
  source: string;
  created_at: string;
  updated_at: string;
}

interface SyncGroceryRow {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  item: string;
  canonical_item: string;
  quantity: string;
  quantity_value: number | null;
  unit: string;
  needed_date: string | null;
  category: string;
  completed: number;
  created_at: string;
  updated_at: string;
}

interface SyncMoneyLentRow {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  person: string;
  amount: number;
  amount_paise: number | null;
  currency: string;
  date: string;
  status: string;
  repaid_at: string | null;
  note: string;
  created_at: string;
  updated_at: string;
}

interface SyncThoughtRow {
  id: number;
  conversation_id: number | null;
  message_id: number | null;
  content: string;
  topic: string;
  created_at: string;
  updated_at: string;
}

interface SyncPendingReview {
  conversationId: number;
  messageId: number;
  rawText: string;
  transcriptLanguage: string;
  reviewItemsJson: string;
  createdAt: string;
}

interface SyncTombstone {
  table_name: string;
  record_id: number;
  deleted_at: string;
}

interface WorkspaceSyncSnapshot {
  v: 1;
  rev: number;
  updatedAt: string;
  profile?: SyncProfile;
  expenses: SyncExpenseRow[];
  reminders: SyncReminderRow[];
  groceries: SyncGroceryRow[];
  money_lent: SyncMoneyLentRow[];
  thoughts: SyncThoughtRow[];
  pendingReview?: SyncPendingReview | null;
  tombstones: SyncTombstone[];
}

export type ServerlessCacheInvalidator = () => void;

let cacheInvalidators: ServerlessCacheInvalidator[] = [];

export function registerServerlessCacheInvalidator(fn: ServerlessCacheInvalidator): void {
  if (!cacheInvalidators.includes(fn)) {
    cacheInvalidators.push(fn);
  }
}

function invalidateAllCaches(): void {
  for (const fn of cacheInvalidators) {
    try {
      fn();
    } catch {
      // ignore cache invalidation errors
    }
  }
}

function getSyncHmacSecret(): string {
  return (
    process.env.SUNIO_STATE_SECRET ||
    process.env.CRON_SECRET ||
    'sunio-serverless-state-hmac-v1'
  ).trim();
}

function signPayload(data: string): string {
  return crypto.createHmac('sha256', getSyncHmacSecret()).update(data).digest('base64url');
}

function verifySignature(data: string, sig: string): boolean {
  const expected = signPayload(data);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sig, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function encodeSnapshot(snapshot: WorkspaceSyncSnapshot): string {
  const json = JSON.stringify(snapshot);
  const gz = zlib.gzipSync(Buffer.from(json, 'utf8'));
  const b64 = gz.toString('base64url');
  const sig = signPayload(b64);
  return `${b64}.${sig}`;
}

function decodeSnapshot(token: string): WorkspaceSyncSnapshot | null {
  try {
    const dotIdx = token.lastIndexOf('.');
    if (dotIdx <= 0) return null;
    const b64 = token.slice(0, dotIdx);
    const sig = token.slice(dotIdx + 1);
    if (!b64 || !sig || !verifySignature(b64, sig)) {
      return null;
    }
    const gz = Buffer.from(b64, 'base64url');
    const json = zlib.gunzipSync(gz).toString('utf8');
    const parsed = JSON.parse(json) as WorkspaceSyncSnapshot;
    if (!parsed || parsed.v !== 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function readSnapshotFromCookies(req: Request): WorkspaceSyncSnapshot | null {
  const cookies = parseCookies(req);
  const first = cookies[COOKIE_PREFIX];
  if (!first) return null;
  let combined = first;
  for (let i = 1; i < MAX_COOKIE_CHUNKS; i++) {
    const chunk = cookies[`${COOKIE_PREFIX}_${i}`];
    if (!chunk) break;
    combined += chunk;
  }
  return decodeSnapshot(combined);
}

function createGuestSessionToken(guestId: string): string {
  return `${guestId}.${signPayload(guestId)}`;
}

function parseGuestSessionToken(token: string | undefined): string | null {
  if (!token) return null;
  const dotIdx = token.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  const guestId = token.slice(0, dotIdx).trim();
  const sig = token.slice(dotIdx + 1).trim();
  if (!/^[a-f0-9]{16,64}$/.test(guestId) || !sig) return null;
  if (!verifySignature(guestId, sig)) return null;
  return guestId;
}

function resolveOrCreateGuestSession(req: Request): { guestId: string; isNew: boolean } {
  const reqWithGuest = req as RequestWithGuestSession;
  if (reqWithGuest.__sunioGuestSession) {
    return reqWithGuest.__sunioGuestSession;
  }

  const cookies = parseCookies(req);
  const existingGuestId = parseGuestSessionToken(cookies[GUEST_SID_COOKIE]);
  if (existingGuestId) {
    reqWithGuest.__sunioGuestSession = { guestId: existingGuestId, isNew: false };
    return reqWithGuest.__sunioGuestSession;
  }

  const newGuestId = crypto.randomBytes(16).toString('hex');
  reqWithGuest.__sunioGuestSession = { guestId: newGuestId, isNew: true };
  return reqWithGuest.__sunioGuestSession;
}

function buildCookieAttributes(req: Request, maxAgeSeconds = 2592000): string {
  const isHttps =
    req.secure ||
    String(req.headers['x-forwarded-proto'] || '').toLowerCase().includes('https');
  const isCrossSite =
    String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site';
  const sameSiteAttr = isHttps && isCrossSite ? 'SameSite=None' : 'SameSite=Lax';
  const secureAttr = isHttps ? '; Secure' : '';
  return `Path=/; HttpOnly; Max-Age=${maxAgeSeconds}; ${sameSiteAttr}${secureAttr}`;
}

function mergeSetCookieHeaders(res: Response, cookiesToSet: string[]): void {
  if (res.headersSent || cookiesToSet.length === 0) return;
  const existingRaw = res.getHeader('Set-Cookie');
  const existing: string[] = Array.isArray(existingRaw)
    ? existingRaw.map(String)
    : typeof existingRaw === 'string' && existingRaw
    ? [existingRaw]
    : [];

  const nextMap = new Map<string, string>();
  for (const c of [...existing, ...cookiesToSet]) {
    const eq = c.indexOf('=');
    const name = eq > 0 ? c.slice(0, eq).trim() : c;
    nextMap.set(name, c);
  }
  res.setHeader('Set-Cookie', Array.from(nextMap.values()));
}

export function ensureGuestSessionCookie(req: Request, res: Response): string {
  const session = resolveOrCreateGuestSession(req);
  if (session.isNew && !res.headersSent) {
    const token = createGuestSessionToken(session.guestId);
    const attrs = buildCookieAttributes(req, 2592000);
    mergeSetCookieHeaders(res, [`${GUEST_SID_COOKIE}=${encodeURIComponent(token)}; ${attrs}`]);
    session.isNew = false;
  }
  return session.guestId;
}

function getRemoteStateKey(guestId: string): string {
  return `sunio:guest:${guestId}:workspace:v1`;
}

function getRedisRestConfig(): { url: string; token: string } | null {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (url && token) return { url: url.replace(/\/+$/, ''), token };
  return null;
}

export function hasRemoteServerlessStore(): boolean {
  return Boolean(getRedisRestConfig());
}

async function runRedisCommand<T = unknown>(command: unknown[]): Promise<T> {
  const redis = getRedisRestConfig();
  if (!redis) {
    throw new Error('KV store is not configured.');
  }
  const res = await fetch(redis.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${redis.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
  });
  const text = await res.text();
  let parsed: { result?: T; error?: string } | null = null;
  try {
    parsed = JSON.parse(text) as { result?: T; error?: string };
  } catch {
    parsed = null;
  }
  if (!res.ok || parsed?.error) {
    throw new Error(parsed?.error || `KV request failed (HTTP ${res.status})`);
  }
  return (parsed?.result ?? null) as T;
}

export async function verifyRemoteServerlessStoreConnection(): Promise<{
  configured: boolean;
  connected: boolean;
  error?: string;
}> {
  if (!hasRemoteServerlessStore()) {
    return { configured: false, connected: false };
  }
  if (Date.now() - lastKvHealthOkAt < 60_000) {
    return { configured: true, connected: true };
  }
  try {
    const pong = await runRedisCommand<string>(['PING']);
    if (String(pong || '').toUpperCase() !== 'PONG') {
      return {
        configured: true,
        connected: false,
        error: `Unexpected KV PING response: ${String(pong || 'empty')}`,
      };
    }
    lastKvHealthOkAt = Date.now();
    return { configured: true, connected: true };
  } catch (err: unknown) {
    lastKvHealthOkAt = 0;
    return {
      configured: true,
      connected: false,
      error: err instanceof Error ? err.message : 'Unable to connect to KV store.',
    };
  }
}

async function fetchRemoteSnapshot(guestId: string): Promise<WorkspaceSyncSnapshot | null> {
  if (!hasRemoteServerlessStore()) return null;
  const raw = await runRedisCommand<string | null>(['GET', getRemoteStateKey(guestId)]);
  if (!raw || typeof raw !== 'string') return null;
  const direct = decodeSnapshot(raw);
  if (direct) return direct;
  // Handle legacy double-JSON-encoded values gracefully if any exist
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const unwrapped = JSON.parse(raw) as unknown;
      if (typeof unwrapped === 'string') {
        return decodeSnapshot(unwrapped);
      }
    } catch {
      // ignore
    }
  }
  return null;
}

export async function persistRemoteServerlessState(req: Request): Promise<void> {
  if (!hasRemoteServerlessStore()) return;
  const { guestId } = resolveOrCreateGuestSession(req);
  const snapshot = buildWorkspaceSnapshot(undefined, KV_ROW_LIMIT);
  const encoded = encodeSnapshot(snapshot);
  const result = await runRedisCommand<string>(['SET', getRemoteStateKey(guestId), encoded]);
  if (String(result || '').toUpperCase() !== 'OK') {
    throw new Error(`KV persistence did not acknowledge write (${String(result || 'empty')}).`);
  }
  lastKvHealthOkAt = Date.now();
}

function buildWorkspaceSnapshot(
  maxBytesBudget?: number,
  rowLimit = maxBytesBudget ? COOKIE_ROW_LIMIT : KV_ROW_LIMIT
): WorkspaceSyncSnapshot {
  const safeLimit = Math.max(20, Math.round(rowLimit));
  const meta = db.prepare(`SELECT rev, updated_at FROM sync_meta WHERE id = 1`).get() as
    | { rev: number; updated_at: string }
    | undefined;
  const profile = db
    .prepare(`SELECT name, language, currency, timezone, updated_at FROM profile WHERE id = 1`)
    .get() as SyncProfile | undefined;

  const expenses = db
    .prepare(
      `SELECT id, conversation_id, message_id, item, canonical_item, amount, amount_paise, unit_price, unit_price_paise, price_mode, currency, category, quantity, unit, date, expense_time, notes, created_at, updated_at
       FROM expenses ORDER BY id DESC LIMIT ?`
    )
    .all(safeLimit) as SyncExpenseRow[];

  const reminders = db
    .prepare(
      `SELECT id, conversation_id, message_id, title, due_at, timezone, timezone_offset_minutes, is_all_day, status, notified_at, source, created_at, updated_at
       FROM reminders ORDER BY id DESC LIMIT ?`
    )
    .all(safeLimit) as SyncReminderRow[];

  const groceries = db
    .prepare(
      `SELECT id, conversation_id, message_id, item, canonical_item, quantity, quantity_value, unit, needed_date, category, completed, created_at, updated_at
       FROM groceries ORDER BY id DESC LIMIT ?`
    )
    .all(safeLimit) as SyncGroceryRow[];

  const money_lent = db
    .prepare(
      `SELECT id, conversation_id, message_id, person, amount, amount_paise, currency, date, status, repaid_at, note, created_at, updated_at
       FROM money_lent ORDER BY id DESC LIMIT ?`
    )
    .all(safeLimit) as SyncMoneyLentRow[];

  const thoughts = db
    .prepare(
      `SELECT id, conversation_id, message_id, content, topic, created_at, updated_at
       FROM thoughts ORDER BY id DESC LIMIT ?`
    )
    .all(safeLimit) as SyncThoughtRow[];

  const pendingRow = db
    .prepare(
      `SELECT id, conversation_id, raw_text, transcript_language, review_items_json, created_at
       FROM messages
       WHERE role = 'assistant' AND review_status = 'pending' AND review_items_json != '[]'
       ORDER BY id DESC LIMIT 1`
    )
    .get() as
    | {
        id: number;
        conversation_id: number;
        raw_text: string;
        transcript_language: string;
        review_items_json: string;
        created_at: string;
      }
    | undefined;

  const tombstones = db
    .prepare(`SELECT table_name, record_id, deleted_at FROM sync_tombstones ORDER BY deleted_at DESC LIMIT ?`)
    .all(safeLimit) as SyncTombstone[];

  const snapshot: WorkspaceSyncSnapshot = {
    v: 1,
    rev: meta?.rev ?? 0,
    updatedAt: meta?.updated_at ?? new Date().toISOString(),
    profile,
    expenses,
    reminders,
    groceries,
    money_lent,
    thoughts,
    pendingReview: pendingRow
      ? {
          conversationId: pendingRow.conversation_id,
          messageId: pendingRow.id,
          rawText: pendingRow.raw_text,
          transcriptLanguage: pendingRow.transcript_language,
          reviewItemsJson: pendingRow.review_items_json,
          createdAt: pendingRow.created_at,
        }
      : null,
    tombstones,
  };

  if (maxBytesBudget) {
    let encoded = encodeSnapshot(snapshot);
    if (encoded.length > maxBytesBudget && snapshot.pendingReview) {
      snapshot.pendingReview = null;
      encoded = encodeSnapshot(snapshot);
    }
    while (encoded.length > maxBytesBudget && snapshot.tombstones.length > 20) {
      snapshot.tombstones = snapshot.tombstones.slice(0, 20);
      encoded = encodeSnapshot(snapshot);
    }
    while (
      encoded.length > maxBytesBudget &&
      (snapshot.thoughts.length > 20 ||
        snapshot.groceries.length > 30 ||
        snapshot.reminders.length > 30 ||
        snapshot.money_lent.length > 20 ||
        snapshot.expenses.length > 40)
    ) {
      if (snapshot.thoughts.length > 20) snapshot.thoughts = snapshot.thoughts.slice(0, Math.floor(snapshot.thoughts.length * 0.7));
      if (snapshot.groceries.length > 30) snapshot.groceries = snapshot.groceries.slice(0, Math.floor(snapshot.groceries.length * 0.7));
      if (snapshot.reminders.length > 30) snapshot.reminders = snapshot.reminders.slice(0, Math.floor(snapshot.reminders.length * 0.7));
      if (snapshot.money_lent.length > 20) snapshot.money_lent = snapshot.money_lent.slice(0, Math.floor(snapshot.money_lent.length * 0.7));
      if (snapshot.expenses.length > 40) snapshot.expenses = snapshot.expenses.slice(0, Math.floor(snapshot.expenses.length * 0.8));
      encoded = encodeSnapshot(snapshot);
    }
  }

  return snapshot;
}

function applySnapshotToDatabase(snapshot: WorkspaceSyncSnapshot): boolean {
  let changed = false;

  const tx = db.transaction(() => {
    const tombstoneMap = new Map<string, string>();
    const localTombs = db
      .prepare(`SELECT table_name, record_id, deleted_at FROM sync_tombstones`)
      .all() as SyncTombstone[];
    for (const t of localTombs) {
      tombstoneMap.set(`${t.table_name}:${t.record_id}`, t.deleted_at);
    }

    const upsertTombstone = db.prepare(
      `INSERT INTO sync_tombstones (table_name, record_id, deleted_at)
       VALUES (?, ?, ?)
       ON CONFLICT(table_name, record_id) DO UPDATE SET deleted_at = CASE
         WHEN excluded.deleted_at > sync_tombstones.deleted_at THEN excluded.deleted_at
         ELSE sync_tombstones.deleted_at
       END`
    );

    const allowedTables = new Set(['expenses', 'reminders', 'groceries', 'money_lent', 'thoughts']);
    for (const t of snapshot.tombstones || []) {
      if (!allowedTables.has(t.table_name) || !Number.isInteger(t.record_id)) continue;
      const key = `${t.table_name}:${t.record_id}`;
      const prev = tombstoneMap.get(key);
      if (!prev || t.deleted_at > prev) {
        tombstoneMap.set(key, t.deleted_at);
        upsertTombstone.run(t.table_name, t.record_id, t.deleted_at);
        const delInfo = db
          .prepare(`DELETE FROM ${t.table_name} WHERE id = ? AND updated_at <= ?`)
          .run(t.record_id, t.deleted_at);
        if (delInfo.changes > 0) changed = true;
      }
    }

    const isDeletedAfter = (table: string, id: number, updatedAt: string): boolean => {
      const deletedAt = tombstoneMap.get(`${table}:${id}`);
      return Boolean(deletedAt && deletedAt >= updatedAt);
    };

    if (snapshot.profile) {
      const existingProfile = db
        .prepare(`SELECT updated_at FROM profile WHERE id = 1`)
        .get() as { updated_at: string } | undefined;
      if (!existingProfile || snapshot.profile.updated_at > existingProfile.updated_at) {
        db.prepare(
          `INSERT INTO profile (id, name, language, currency, timezone, updated_at)
           VALUES (1, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             language = excluded.language,
             currency = excluded.currency,
             timezone = excluded.timezone,
             updated_at = excluded.updated_at`
        ).run(
          snapshot.profile.name || '',
          snapshot.profile.language || 'English',
          snapshot.profile.currency || 'INR',
          snapshot.profile.timezone || 'Asia/Kolkata',
          snapshot.profile.updated_at
        );
        changed = true;
      }
    }

    const ensureConvAndMsg = (convId: number | null, msgId: number | null, label: string, createdAt: string) => {
      let safeConvId: number | null = null;
      let safeMsgId: number | null = null;
      if (convId && Number.isInteger(convId) && convId > 0) {
        const cRow = db.prepare(`SELECT id FROM conversations WHERE id = ?`).get(convId) as { id: number } | undefined;
        if (!cRow) {
          db.prepare(
            `INSERT OR IGNORE INTO conversations (id, title, language, created_at, updated_at) VALUES (?, ?, 'English', ?, ?)`
          ).run(convId, label.slice(0, 40) || 'SuniO', createdAt, createdAt);
        }
        safeConvId = convId;
      }
      if (msgId && Number.isInteger(msgId) && msgId > 0 && safeConvId) {
        const mRow = db.prepare(`SELECT id FROM messages WHERE id = ?`).get(msgId) as { id: number } | undefined;
        if (!mRow) {
          db.prepare(
            `INSERT OR IGNORE INTO messages (id, conversation_id, role, source, raw_text, transcript_language, needs_clarification, actions_json, review_status, created_at)
             VALUES (?, ?, 'assistant', 'voice', '', 'English', 0, '[]', 'confirmed', ?)`
          ).run(msgId, safeConvId, createdAt);
        }
        safeMsgId = msgId;
      }
      return { safeConvId, safeMsgId };
    };

    let maxExpenseId = 0;
    for (const row of snapshot.expenses || []) {
      if (!Number.isInteger(row.id) || isDeletedAfter('expenses', row.id, row.updated_at)) continue;
      maxExpenseId = Math.max(maxExpenseId, row.id);
      const existing = db.prepare(`SELECT updated_at FROM expenses WHERE id = ?`).get(row.id) as
        | { updated_at: string }
        | undefined;
      if (!existing || row.updated_at > existing.updated_at) {
        const { safeConvId, safeMsgId } = ensureConvAndMsg(row.conversation_id, row.message_id, row.item, row.created_at);
        db.prepare(
          `INSERT INTO expenses (
             id, conversation_id, message_id, item, canonical_item, amount, amount_paise,
             unit_price, unit_price_paise, price_mode, currency, category, quantity, unit,
             date, expense_time, notes, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             item = excluded.item,
             canonical_item = excluded.canonical_item,
             amount = excluded.amount,
             amount_paise = excluded.amount_paise,
             unit_price = excluded.unit_price,
             unit_price_paise = excluded.unit_price_paise,
             price_mode = excluded.price_mode,
             currency = excluded.currency,
             category = excluded.category,
             quantity = excluded.quantity,
             unit = excluded.unit,
             date = excluded.date,
             expense_time = excluded.expense_time,
             notes = excluded.notes,
             updated_at = excluded.updated_at`
        ).run(
          row.id,
          safeConvId,
          safeMsgId,
          row.item,
          row.canonical_item || '',
          row.amount,
          row.amount_paise ?? Math.round(row.amount * 100),
          row.unit_price ?? null,
          row.unit_price_paise ?? null,
          row.price_mode || 'total',
          row.currency || 'INR',
          row.category || 'Other',
          row.quantity ?? null,
          row.unit || '',
          row.date,
          row.expense_time || '',
          row.notes || '',
          row.created_at,
          row.updated_at
        );
        changed = true;
      }
    }

    let maxReminderId = 0;
    for (const row of snapshot.reminders || []) {
      if (!Number.isInteger(row.id) || isDeletedAfter('reminders', row.id, row.updated_at)) continue;
      maxReminderId = Math.max(maxReminderId, row.id);
      const existing = db.prepare(`SELECT updated_at FROM reminders WHERE id = ?`).get(row.id) as
        | { updated_at: string }
        | undefined;
      if (!existing || row.updated_at > existing.updated_at) {
        const { safeConvId, safeMsgId } = ensureConvAndMsg(row.conversation_id, row.message_id, row.title, row.created_at);
        db.prepare(
          `INSERT INTO reminders (
             id, conversation_id, message_id, title, due_at, timezone, timezone_offset_minutes,
             is_all_day, status, notified_at, source, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             title = excluded.title,
             due_at = excluded.due_at,
             timezone = excluded.timezone,
             timezone_offset_minutes = excluded.timezone_offset_minutes,
             is_all_day = excluded.is_all_day,
             status = excluded.status,
             notified_at = excluded.notified_at,
             updated_at = excluded.updated_at`
        ).run(
          row.id,
          safeConvId,
          safeMsgId,
          row.title,
          row.due_at,
          row.timezone || 'UTC',
          row.timezone_offset_minutes ?? 0,
          row.is_all_day ?? 0,
          row.status || 'upcoming',
          row.notified_at ?? null,
          row.source || 'voice',
          row.created_at,
          row.updated_at
        );
        changed = true;
      }
    }

    let maxGroceryId = 0;
    for (const row of snapshot.groceries || []) {
      if (!Number.isInteger(row.id) || isDeletedAfter('groceries', row.id, row.updated_at)) continue;
      maxGroceryId = Math.max(maxGroceryId, row.id);
      const existing = db.prepare(`SELECT updated_at FROM groceries WHERE id = ?`).get(row.id) as
        | { updated_at: string }
        | undefined;
      if (!existing || row.updated_at > existing.updated_at) {
        const { safeConvId, safeMsgId } = ensureConvAndMsg(row.conversation_id, row.message_id, row.item, row.created_at);
        db.prepare(
          `INSERT INTO groceries (
             id, conversation_id, message_id, item, canonical_item, quantity, quantity_value,
             unit, needed_date, category, completed, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             item = excluded.item,
             canonical_item = excluded.canonical_item,
             quantity = excluded.quantity,
             quantity_value = excluded.quantity_value,
             unit = excluded.unit,
             needed_date = excluded.needed_date,
             category = excluded.category,
             completed = excluded.completed,
             updated_at = excluded.updated_at`
        ).run(
          row.id,
          safeConvId,
          safeMsgId,
          row.item,
          row.canonical_item || '',
          row.quantity || '',
          row.quantity_value ?? null,
          row.unit || '',
          row.needed_date ?? null,
          row.category || 'Groceries',
          row.completed ?? 0,
          row.created_at,
          row.updated_at
        );
        changed = true;
      }
    }

    let maxMoneyLentId = 0;
    for (const row of snapshot.money_lent || []) {
      if (!Number.isInteger(row.id) || isDeletedAfter('money_lent', row.id, row.updated_at)) continue;
      maxMoneyLentId = Math.max(maxMoneyLentId, row.id);
      const existing = db.prepare(`SELECT updated_at FROM money_lent WHERE id = ?`).get(row.id) as
        | { updated_at: string }
        | undefined;
      if (!existing || row.updated_at > existing.updated_at) {
        const { safeConvId, safeMsgId } = ensureConvAndMsg(row.conversation_id, row.message_id, row.person, row.created_at);
        db.prepare(
          `INSERT INTO money_lent (
             id, conversation_id, message_id, person, amount, amount_paise, currency,
             date, status, repaid_at, note, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             person = excluded.person,
             amount = excluded.amount,
             amount_paise = excluded.amount_paise,
             currency = excluded.currency,
             date = excluded.date,
             status = excluded.status,
             repaid_at = excluded.repaid_at,
             note = excluded.note,
             updated_at = excluded.updated_at`
        ).run(
          row.id,
          safeConvId,
          safeMsgId,
          row.person,
          row.amount,
          row.amount_paise ?? Math.round(row.amount * 100),
          row.currency || 'INR',
          row.date,
          row.status || 'pending',
          row.repaid_at ?? null,
          row.note || '',
          row.created_at,
          row.updated_at
        );
        changed = true;
      }
    }

    let maxThoughtId = 0;
    for (const row of snapshot.thoughts || []) {
      if (!Number.isInteger(row.id) || isDeletedAfter('thoughts', row.id, row.updated_at)) continue;
      maxThoughtId = Math.max(maxThoughtId, row.id);
      const existing = db.prepare(`SELECT updated_at FROM thoughts WHERE id = ?`).get(row.id) as
        | { updated_at: string }
        | undefined;
      if (!existing || row.updated_at > existing.updated_at) {
        const { safeConvId, safeMsgId } = ensureConvAndMsg(row.conversation_id, row.message_id, row.content, row.created_at);
        db.prepare(
          `INSERT INTO thoughts (id, conversation_id, message_id, content, topic, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             content = excluded.content,
             topic = excluded.topic,
             updated_at = excluded.updated_at`
        ).run(
          row.id,
          safeConvId,
          safeMsgId,
          row.content,
          row.topic || 'General',
          row.created_at,
          row.updated_at
        );
        changed = true;
      }
    }

    if (snapshot.pendingReview && snapshot.pendingReview.conversationId > 0 && snapshot.pendingReview.messageId > 0) {
      const pr = snapshot.pendingReview;
      const existingMsg = db
        .prepare(`SELECT id, review_status FROM messages WHERE id = ?`)
        .get(pr.messageId) as { id: number; review_status: string | null } | undefined;
      if (!existingMsg) {
        db.prepare(
          `INSERT OR IGNORE INTO conversations (id, title, language, created_at, updated_at)
           VALUES (?, 'SuniO Voice Action', ?, ?, ?)`
        ).run(pr.conversationId, pr.transcriptLanguage || 'English', pr.createdAt, pr.createdAt);
        db.prepare(
          `INSERT OR IGNORE INTO messages (
             id, conversation_id, role, source, raw_text, transcript_language,
             needs_clarification, clarification_question, actions_json, review_items_json,
             review_status, confirm_results_json, document_status, created_at
           ) VALUES (?, ?, 'assistant', 'voice', ?, ?, 0, NULL, '[]', ?, 'pending', '[]', 'needs_review', ?)`
        ).run(
          pr.messageId,
          pr.conversationId,
          pr.rawText || '',
          pr.transcriptLanguage || 'English',
          pr.reviewItemsJson || '[]',
          pr.createdAt
        );
        changed = true;
      }
    }

    const syncSeq = (table: string, maxId: number) => {
      if (maxId <= 0) return;
      const existingSeq = db
        .prepare(`SELECT seq FROM sqlite_sequence WHERE name = ?`)
        .get(table) as { seq: number } | undefined;
      if (!existingSeq) {
        db.prepare(`INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)`).run(table, maxId);
      } else if (existingSeq.seq < maxId) {
        db.prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = ?`).run(maxId, table);
      }
    };
    syncSeq('expenses', maxExpenseId);
    syncSeq('reminders', maxReminderId);
    syncSeq('groceries', maxGroceryId);
    syncSeq('money_lent', maxMoneyLentId);
    syncSeq('thoughts', maxThoughtId);

    const localMeta = db.prepare(`SELECT rev FROM sync_meta WHERE id = 1`).get() as { rev: number } | undefined;
    if ((localMeta?.rev ?? 0) < snapshot.rev) {
      db.prepare(`UPDATE sync_meta SET rev = ?, updated_at = ? WHERE id = 1`).run(snapshot.rev, snapshot.updatedAt);
    }
  });

  tx();
  if (changed) {
    invalidateAllCaches();
  }
  return changed;
}

function resetWorkspaceForGuestSwitch(): void {
  const tx = db.transaction(() => {
    const tablesToClear = [
      'expenses',
      'reminders',
      'groceries',
      'money_lent',
      'thoughts',
      'activity_log',
      'inbox_events',
      'notification_schedules',
      'push_subscriptions',
      'processed_documents',
      'background_jobs',
      'recognized_intents',
      'user_corrections',
      'learning_memory',
      'messages',
      'conversations',
      'idempotency_keys',
      'sync_tombstones',
    ];
    for (const table of tablesToClear) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
    const placeholders = tablesToClear.map(() => '?').join(', ');
    db.prepare(`DELETE FROM sqlite_sequence WHERE name IN (${placeholders})`).run(...tablesToClear);
    db.prepare(
      `INSERT INTO sync_meta (id, rev, updated_at) VALUES (1, 0, '1970-01-01T00:00:00.000Z')
       ON CONFLICT(id) DO UPDATE SET rev = 0, updated_at = '1970-01-01T00:00:00.000Z'`
    ).run();
    db.prepare(
      `INSERT INTO profile (id, name, language, currency, timezone, updated_at)
       VALUES (1, '', 'English', 'INR', 'Asia/Kolkata', '1970-01-01T00:00:00.000Z')
       ON CONFLICT(id) DO UPDATE SET
         name = '',
         language = 'English',
         currency = 'INR',
         timezone = 'Asia/Kolkata',
         updated_at = '1970-01-01T00:00:00.000Z'`
    ).run();
  });
  tx();
  invalidateAllCaches();
}

export async function reconcileServerlessRequest(req: Request, res?: Response): Promise<void> {
  if (!isServerlessRuntime()) return;

  const { guestId, isNew } = resolveOrCreateGuestSession(req);
  if (res) {
    ensureGuestSessionCookie(req, res);
  }

  if (activeContainerGuestId !== null && activeContainerGuestId !== guestId) {
    resetWorkspaceForGuestSwitch();
  }
  activeContainerGuestId = guestId;

  const cookieSnapshot = readSnapshotFromCookies(req);
  let remoteSnapshot: WorkspaceSyncSnapshot | null = null;
  if (hasRemoteServerlessStore() && !isNew) {
    try {
      remoteSnapshot = await fetchRemoteSnapshot(guestId);
    } catch (err) {
      console.warn('[SuniO Sync] Failed to read remote guest snapshot from KV:', err);
    }
  } else if (hasRemoteServerlessStore() && isNew && cookieSnapshot) {
    // Also check in case guest ID is new and only cookie has prior state
    remoteSnapshot = null;
  }

  const candidates = [remoteSnapshot, cookieSnapshot].filter(
    (s): s is WorkspaceSyncSnapshot => Boolean(s)
  );
  candidates.sort((a, b) => a.rev - b.rev);
  for (const snap of candidates) {
    applySnapshotToDatabase(snap);
  }
}

export function applyServerlessStateCookie(req: Request, res: Response): void {
  if (!isServerlessRuntime()) return;
  try {
    ensureGuestSessionCookie(req, res);
    bumpSyncRevision();
    const maxBudget = CHUNK_SIZE * MAX_COOKIE_CHUNKS;
    const snapshot = buildWorkspaceSnapshot(maxBudget, COOKIE_ROW_LIMIT);
    const encoded = encodeSnapshot(snapshot);
    if (encoded.length > maxBudget) {
      return;
    }

    const attrs = buildCookieAttributes(req, 2592000);
    const clearAttrs = buildCookieAttributes(req, 0);

    const cookiesToSet: string[] = [];
    for (let i = 0; i < MAX_COOKIE_CHUNKS; i++) {
      const name = i === 0 ? COOKIE_PREFIX : `${COOKIE_PREFIX}_${i}`;
      const chunk = encoded.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      if (chunk) {
        cookiesToSet.push(`${name}=${encodeURIComponent(chunk)}; ${attrs}`);
      } else {
        cookiesToSet.push(`${name}=; ${clearAttrs}`);
      }
    }
    mergeSetCookieHeaders(res, cookiesToSet);
  } catch (err) {
    console.warn('[SuniO Sync] Failed to write serverless sync cookie:', err);
  }
}
