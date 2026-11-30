import * as webpush from 'web-push';
import { createInboxEvent, db } from './db.ts';
import { isServerlessRuntime } from './runtimeEnv.ts';
import type {
  NotificationStatusInfo,
  ReminderRecord,
  TestPushNotificationResult,
} from '../src/types.ts';

const ENV_VAPID_PUBLIC_KEY = (process.env.VAPID_PUBLIC_KEY || '').trim();
const ENV_VAPID_PRIVATE_KEY = (process.env.VAPID_PRIVATE_KEY || '').trim();
const RAW_VAPID_SUBJECT = (process.env.VAPID_SUBJECT || 'mailto:notifications@sunio.local').trim();

function normalizeVapidSubject(raw: string): string {
  if (!raw) return 'mailto:notifications@sunio.local';
  if (/^(mailto:|https?:\/\/)/i.test(raw)) return raw;
  if (raw.includes('@')) return `mailto:${raw}`;
  return 'mailto:notifications@sunio.local';
}

const VAPID_SUBJECT = normalizeVapidSubject(RAW_VAPID_SUBJECT);

const MAX_TIMEOUT_MS = 2147483647; // ~24.8 days Node timer limit
const scheduledTimers = new Map<number, NodeJS.Timeout>();

let activeVapidPublicKey = '';
let activeVapidPrivateKey = '';
let vapidInitialized = false;
let inFlightDueRun: Promise<ReminderRecord[]> | null = null;
const dueListeners = new Set<(reminders: ReminderRecord[]) => void>();

function decodeBase64UrlLength(value: string): number {
  try {
    return Buffer.from(value, 'base64url').length;
  } catch {
    return 0;
  }
}

function resolveValidVapidPair(
  rawPublic: string,
  rawPrivate: string
): { publicKey: string; privateKey: string } | null {
  if (!rawPublic || !rawPrivate) return null;
  const pubLen = decodeBase64UrlLength(rawPublic);
  const privLen = decodeBase64UrlLength(rawPrivate);
  if (pubLen === 65 && privLen === 32) {
    return { publicKey: rawPublic, privateKey: rawPrivate };
  }
  if (pubLen === 32 && privLen === 65) {
    console.warn(
      '[SuniO Notifications] VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY appear swapped in environment; normalizing internally. Please swap them back in Settings > Secrets.'
    );
    return { publicKey: rawPrivate, privateKey: rawPublic };
  }
  return null;
}

export function onDueReminderBroadcast(listener: (reminders: ReminderRecord[]) => void): () => void {
  dueListeners.add(listener);
  return () => {
    dueListeners.delete(listener);
  };
}

export function getPendingBrowserAlerts(): ReminderRecord[] {
  const cutoffIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  return db
    .prepare(
      `SELECT DISTINCT r.*
       FROM reminders r
       JOIN notification_schedules ns ON ns.reminder_id = r.id
       WHERE r.status = 'upcoming'
         AND r.notified_at IS NOT NULL
         AND datetime(r.notified_at) >= datetime(?)
         AND ns.status IN ('pending_browser_permission', 'failed')
       ORDER BY r.due_at ASC`
    )
    .all(cutoffIso) as ReminderRecord[];
}

export function ensureVapidKeys(): boolean {
  if (vapidInitialized && activeVapidPublicKey && activeVapidPrivateKey) {
    return true;
  }

  let pair = resolveValidVapidPair(ENV_VAPID_PUBLIC_KEY, ENV_VAPID_PRIVATE_KEY);

  if (!pair) {
    if (ENV_VAPID_PUBLIC_KEY || ENV_VAPID_PRIVATE_KEY) {
      console.error(
        '[SuniO Notifications] Environment VAPID keys are invalid (expected 65-byte public key and 32-byte private key).'
      );
      return false;
    }

    if (isServerlessRuntime()) {
      return false;
    }

    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS push_vapid_keys (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          public_key TEXT NOT NULL,
          private_key TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
      const existing = db
        .prepare(`SELECT public_key, private_key FROM push_vapid_keys WHERE id = 1`)
        .get() as { public_key: string; private_key: string } | undefined;

      pair = existing
        ? resolveValidVapidPair(existing.public_key, existing.private_key)
        : null;

      if (!pair) {
        const generated = webpush.generateVAPIDKeys();
        pair = { publicKey: generated.publicKey, privateKey: generated.privateKey };
        db.prepare(
          `INSERT INTO push_vapid_keys (id, public_key, private_key, created_at)
           VALUES (1, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET public_key = excluded.public_key, private_key = excluded.private_key`
        ).run(pair.publicKey, pair.privateKey, new Date().toISOString());
      }
    } catch (err) {
      console.error('[SuniO Notifications] Failed to initialize VAPID keypair:', err);
      return false;
    }
  }

  try {
    webpush.setVapidDetails(VAPID_SUBJECT, pair.publicKey, pair.privateKey);
    activeVapidPublicKey = pair.publicKey;
    activeVapidPrivateKey = pair.privateKey;
    vapidInitialized = true;
    return true;
  } catch (err) {
    console.error('[SuniO Notifications] Failed to configure VAPID details:', err);
    activeVapidPublicKey = '';
    activeVapidPrivateKey = '';
    vapidInitialized = false;
    return false;
  }
}

export function getVapidConfigStatus(): { configured: boolean; publicKey: string | null } {
  const configured = ensureVapidKeys();
  return {
    configured,
    publicKey: configured ? activeVapidPublicKey : null,
  };
}

export async function sendWebPushNotificationRaw(
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string
): Promise<{ statusCode: number }> {
  if (!ensureVapidKeys()) {
    throw new Error('Server VAPID keys are not configured.');
  }
  const res = await webpush.sendNotification(subscription, payload);
  return { statusCode: res.statusCode ?? 201 };
}

export function clearScheduledReminderTimer(reminderId: number): void {
  const existing = scheduledTimers.get(reminderId);
  if (existing) {
    clearTimeout(existing);
    scheduledTimers.delete(reminderId);
  }
}

function armExactTimer(reminderId: number, dueAt: string): void {
  clearScheduledReminderTimer(reminderId);
  if (isServerlessRuntime()) return;
  const dueMs = Date.parse(dueAt);
  if (Number.isNaN(dueMs)) return;

  const delayMs = dueMs - Date.now();
  if (delayMs > MAX_TIMEOUT_MS) {
    // Will be picked up by periodic sweep as it gets closer
    return;
  }

  const timer = setTimeout(() => {
    scheduledTimers.delete(reminderId);
    void processDueReminders().catch((err) => {
      console.error('[SuniO Notifications] Exact timer dispatch error:', err);
    });
  }, Math.max(0, delayMs));

  scheduledTimers.set(reminderId, timer);
}

export function getNotificationStatus(): NotificationStatusInfo {
  const configured = ensureVapidKeys();
  const subRow = db.prepare(`SELECT COUNT(*) as count FROM push_subscriptions`).get() as {
    count: number;
  };
  const recentDeliveries = db
    .prepare(
      `SELECT id, reminder_id, scheduled_for, delivered_at, status, error
       FROM notification_schedules
       ORDER BY id DESC
       LIMIT 20`
    )
    .all() as NotificationStatusInfo['recentDeliveries'];

  return {
    vapidConfigured: configured,
    vapidPublicKey: configured ? activeVapidPublicKey : null,
    subscriptionCount: subRow?.count || 0,
    recentDeliveries,
  };
}

export function savePushSubscription(subscription: {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}): { saved: boolean } {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, keys_json, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET keys_json = excluded.keys_json`
  ).run(subscription.endpoint, JSON.stringify(subscription.keys), now);
  return { saved: true };
}

export function removePushSubscription(endpoint: string): void {
  db.prepare(`DELETE FROM push_subscriptions WHERE endpoint = ?`).run(endpoint);
}

export async function sendTestPushNotification(
  preferredEndpoint?: string
): Promise<TestPushNotificationResult> {
  if (!ensureVapidKeys()) {
    throw new Error('Server VAPID keys are not configured.');
  }

  const allSubs = db
    .prepare(`SELECT id, endpoint, keys_json FROM push_subscriptions ORDER BY id DESC`)
    .all() as Array<{ id: number; endpoint: string; keys_json: string }>;

  const targetSubs =
    preferredEndpoint && allSubs.some((s) => s.endpoint === preferredEndpoint)
      ? allSubs.filter((s) => s.endpoint === preferredEndpoint)
      : allSubs;

  if (targetSubs.length === 0) {
    throw new Error('No active browser push subscription found. Enable notifications first.');
  }

  const payload = JSON.stringify({
    title: 'Sunio Web Push Active',
    body: 'Scheduled reminders will notify you here when due.',
    section: 'settings',
    tag: `sunio-webpush-test-${Date.now()}`,
  });

  const results: TestPushNotificationResult['results'] = [];
  let deliveredCount = 0;

  for (const sub of targetSubs) {
    let endpointHost = 'push-service';
    try {
      endpointHost = new URL(sub.endpoint).host;
    } catch {
      endpointHost = 'push-service';
    }

    try {
      const keys = JSON.parse(sub.keys_json) as { p256dh: string; auth: string };
      const response = await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys,
        },
        payload
      );
      deliveredCount += 1;
      results.push({
        endpointHost,
        statusCode: response.statusCode ?? 201,
        delivered: true,
        error: null,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Push delivery failed';
      const statusCode =
        typeof (err as { statusCode?: unknown }).statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : null;
      if (statusCode === 404 || statusCode === 410 || /VapidPkHashMismatch/i.test(message)) {
        db.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).run(sub.id);
      }
      results.push({
        endpointHost,
        statusCode,
        delivered: false,
        error: message,
      });
    }
  }

  return {
    ok: deliveredCount > 0,
    deliveredCount,
    totalSubscriptions: targetSubs.length,
    results,
  };
}

function formatReminderDueForInbox(dueAt: string, offsetMin = 0, isAllDay = false): string {
  const ms = Date.parse(dueAt);
  if (Number.isNaN(ms)) return dueAt;
  const localMs = ms - offsetMin * 60 * 1000;
  const d = new Date(localMs);
  if (isAllDay) {
    return `${d.toISOString().slice(0, 10)} (All day)`;
  }
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

export function scheduleReminderNotification(reminderId: number, dueAt: string): void {
  const rem = db
    .prepare(
      `SELECT title, timezone, timezone_offset_minutes, is_all_day FROM reminders WHERE id = ?`
    )
    .get(reminderId) as
    | { title: string; timezone: string; timezone_offset_minutes: number; is_all_day?: number }
    | undefined;

  const replaceTx = db.transaction(() => {
    db.prepare(
      `DELETE FROM notification_schedules WHERE reminder_id = ? AND status = 'scheduled'`
    ).run(reminderId);
    db.prepare(
      `INSERT INTO notification_schedules (reminder_id, scheduled_for, status)
       VALUES (?, ?, 'scheduled')`
    ).run(reminderId, dueAt);
  });
  replaceTx();

  if (rem) {
    const existingInbox = db
      .prepare(
        `SELECT id FROM inbox_events WHERE event_type = 'reminder_scheduled' AND related_section = 'reminders' AND related_id = ?`
      )
      .get(reminderId) as { id: number } | undefined;
    const isAllDay = Boolean(rem.is_all_day);
    const dueLabel = formatReminderDueForInbox(dueAt, rem.timezone_offset_minutes || 0, isAllDay);
    const msgText = `Scheduled for ${dueLabel}${rem.timezone && rem.timezone !== 'UTC' ? ` (${rem.timezone})` : ''}.`;
    if (existingInbox) {
      db.prepare(`UPDATE inbox_events SET title = ?, message = ?, delivery_status = 'scheduled' WHERE id = ?`).run(
        `Reminder scheduled: ${rem.title}`,
        msgText,
        existingInbox.id
      );
    } else {
      createInboxEvent({
        eventType: 'reminder_scheduled',
        title: `Reminder scheduled: ${rem.title}`,
        message: msgText,
        category: 'Reminders',
        relatedSection: 'reminders',
        relatedId: reminderId,
        deliveryStatus: 'scheduled',
      });
    }
  }

  armExactTimer(reminderId, dueAt);
}

export function markBrowserNotificationDelivered(reminderId: number, delivered: boolean, error?: string): void {
  const nowIso = new Date().toISOString();
  if (delivered) {
    db.prepare(
      `UPDATE notification_schedules
       SET delivered_at = COALESCE(delivered_at, ?),
           status = CASE WHEN status = 'delivered_push' THEN 'delivered_push' ELSE 'delivered_browser' END,
           error = CASE WHEN status = 'delivered_push' THEN error ELSE NULL END
       WHERE reminder_id = ?`
    ).run(nowIso, reminderId);

    db.prepare(
      `UPDATE inbox_events
       SET delivery_status = CASE WHEN delivery_status = 'delivered_push' THEN 'delivered_push' ELSE 'delivered_browser' END
       WHERE event_type = 'reminder_alert' AND related_section = 'reminders' AND related_id = ?`
    ).run(reminderId);
  } else if (error) {
    db.prepare(
      `UPDATE notification_schedules
       SET status = CASE WHEN status = 'delivered_push' THEN 'delivered_push' ELSE 'failed' END,
           error = CASE WHEN status = 'delivered_push' THEN error ELSE ? END
       WHERE reminder_id = ?`
    ).run(error, reminderId);

    db.prepare(
      `UPDATE inbox_events
       SET delivery_status = CASE WHEN delivery_status = 'delivered_push' THEN 'delivered_push' ELSE 'failed' END,
           message = CASE WHEN delivery_status = 'delivered_push' THEN message ELSE ? END
       WHERE event_type = 'reminder_alert' AND related_section = 'reminders' AND related_id = ?`
    ).run(`Reminder alert could not be pushed to browser: ${error}`, reminderId);
  }
}

async function runProcessDueReminders(): Promise<ReminderRecord[]> {
  const nowIso = new Date().toISOString();

  // Atomically claim due un-notified reminders inside a transaction to strictly prevent duplicates
  const claimedReminders = db.transaction((): ReminderRecord[] => {
    const due = db
      .prepare(
        `SELECT * FROM reminders
         WHERE status = 'upcoming'
           AND notified_at IS NULL
           AND datetime(due_at) <= datetime(?)`
      )
      .all(nowIso) as ReminderRecord[];

    for (const rem of due) {
      db.prepare(`UPDATE reminders SET notified_at = ?, updated_at = ? WHERE id = ?`).run(
        nowIso,
        nowIso,
        rem.id
      );
      clearScheduledReminderTimer(rem.id);
    }
    return due;
  })();

  if (claimedReminders.length === 0) {
    return [];
  }

  const subscriptions = db
    .prepare(`SELECT id, endpoint, keys_json FROM push_subscriptions`)
    .all() as Array<{ id: number; endpoint: string; keys_json: string }>;

  const vapidReady = ensureVapidKeys();

  for (const reminder of claimedReminders) {
    let deliveredViaPush = false;
    let pushError: string | null = null;

    if (vapidReady && subscriptions.length > 0) {
      const payload = JSON.stringify({
        title: 'SuniO Reminder',
        body: reminder.title,
        section: 'reminders',
        targetId: reminder.id,
      });

      for (const sub of subscriptions) {
        try {
          const keys = JSON.parse(sub.keys_json) as { p256dh: string; auth: string };
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys,
            },
            payload
          );
          deliveredViaPush = true;
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Push delivery failed';
          pushError = message;
          const statusCode = (err as { statusCode?: number }).statusCode;
          if (statusCode === 404 || statusCode === 410 || /VapidPkHashMismatch/i.test(message)) {
            db.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).run(sub.id);
          }
        }
      }
    } else if (!vapidReady) {
      pushError = 'Server push keys not configured.';
    } else {
      pushError = 'Browser push subscription not registered yet; waiting for active browser permission.';
    }

    const finalStatus = deliveredViaPush
      ? 'delivered_push'
      : subscriptions.length > 0 && pushError
      ? 'failed'
      : 'pending_browser_permission';

    const updated = db
      .prepare(
        `UPDATE notification_schedules
         SET delivered_at = ?, status = ?, error = ?
         WHERE reminder_id = ? AND status = 'scheduled'`
      )
      .run(
        deliveredViaPush ? nowIso : null,
        finalStatus,
        deliveredViaPush ? null : pushError,
        reminder.id
      );

    if (updated.changes === 0) {
      db.prepare(
        `INSERT INTO notification_schedules (reminder_id, scheduled_for, delivered_at, status, error)
         VALUES (?, ?, ?, ?, ?)`
      ).run(
        reminder.id,
        reminder.due_at,
        deliveredViaPush ? nowIso : null,
        finalStatus,
        deliveredViaPush ? null : pushError
      );
    }

    const alertMsg = deliveredViaPush
      ? `Reminder triggered and delivered via push notification.`
      : finalStatus === 'failed'
      ? `Reminder is due now. Push delivery failed: ${pushError}`
      : `Reminder is due now. Enable browser notifications in Settings for desktop alerts.`;

    createInboxEvent({
      eventType: 'reminder_alert',
      title: `Reminder due: ${reminder.title}`,
      message: alertMsg,
      category: 'Reminders',
      relatedSection: 'reminders',
      relatedId: reminder.id,
      deliveryStatus: finalStatus,
    });
  }

  for (const listener of dueListeners) {
    try {
      listener(claimedReminders);
    } catch (err) {
      console.error('[SuniO Notifications] Due listener error:', err);
    }
  }

  return claimedReminders;
}

export async function processDueReminders(): Promise<ReminderRecord[]> {
  if (inFlightDueRun) {
    return inFlightDueRun;
  }
  inFlightDueRun = runProcessDueReminders().finally(() => {
    inFlightDueRun = null;
  });
  return inFlightDueRun;
}

export function startReminderScheduler(): NodeJS.Timeout {
  ensureVapidKeys();

  // Restore exact backend timers for all pending upcoming reminders on startup
  const upcoming = db
    .prepare(
      `SELECT id, due_at FROM reminders WHERE status = 'upcoming' AND notified_at IS NULL`
    )
    .all() as Array<{ id: number; due_at: string }>;

  for (const r of upcoming) {
    armExactTimer(r.id, r.due_at);
  }

  void processDueReminders().catch((err) => {
    console.error('[SuniO Notifications] Startup due check error:', err);
  });

  return setInterval(() => {
    void processDueReminders().catch((err) => {
      console.error('[SuniO Notifications] Scheduler sweep error:', err);
    });
  }, 15000);
}

export async function notifyBackgroundJobOutcome(params: {
  jobId: string;
  status: 'completed' | 'failed';
  title: string;
  body: string;
  conversationId: number | null;
}): Promise<{ inboxEventId: number; deliveredViaPush: boolean }> {
  const subscriptions = db
    .prepare(`SELECT id, endpoint, keys_json FROM push_subscriptions`)
    .all() as Array<{ id: number; endpoint: string; keys_json: string }>;

  const vapidReady = ensureVapidKeys();
  let deliveredViaPush = false;
  let pushError: string | null = null;

  if (vapidReady && subscriptions.length > 0) {
    const payload = JSON.stringify({
      title: params.title,
      body: params.body,
      section: params.conversationId ? 'conversation' : 'inbox',
      targetId: params.conversationId,
      tag: `sunio-job-${params.jobId}`,
    });

    for (const sub of subscriptions) {
      try {
        const keys = JSON.parse(sub.keys_json) as { p256dh: string; auth: string };
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys,
          },
          payload
        );
        deliveredViaPush = true;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Push delivery failed';
        pushError = message;
        const statusCode = (err as { statusCode?: number }).statusCode;
        if (statusCode === 404 || statusCode === 410 || /VapidPkHashMismatch/i.test(message)) {
          db.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).run(sub.id);
        }
      }
    }
  }

  const deliveryStatus = deliveredViaPush
    ? 'delivered_push'
    : params.status === 'failed' && pushError
    ? 'failed'
    : 'delivered_in_app';

  const inboxEventId = createInboxEvent({
    eventType: 'system_notice',
    title: params.title,
    message: params.body,
    category: 'Documents',
    relatedSection: params.conversationId ? 'conversation' : null,
    relatedId: params.conversationId,
    deliveryStatus,
  });

  return { inboxEventId, deliveredViaPush };
}
