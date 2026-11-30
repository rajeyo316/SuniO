import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type Database from 'better-sqlite3';
import {
  getDatabasePersistenceMode,
  isServerlessRuntime,
  resolveSunioDbPath,
} from './runtimeEnv.ts';

const BLOB_SNAPSHOT_KEY = 'sunio-state/sunio.db.gz';
const UPSTASH_SNAPSHOT_KEY = (process.env.SUNIO_SNAPSHOT_KEY || 'sunio:db:snapshot:v1').trim();
const FIREBASE_SNAPSHOT_PATH = (process.env.SUNIO_FIREBASE_SNAPSHOT_PATH || 'sunio_state/db_snapshot_v1.json').replace(
  /^\/+/,
  ''
);

let hydratedOnce = false;
let hydrationPromise: Promise<void> | null = null;
let lastFlushedHash: string | null = null;
let flushInFlight: Promise<void> | null = null;

function removeSqliteSidecars(dbFilePath: string): void {
  for (const suffix of ['-wal', '-shm']) {
    const p = dbFilePath + suffix;
    if (fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch {
        // ignore sidecar removal failure
      }
    }
  }
}

function writeGzippedSnapshotToDisk(gzBuffer: Buffer, targetDbPath: string): boolean {
  const rawDb = zlib.gunzipSync(gzBuffer);
  // SQLite file header starts with "SQLite format 3\0"
  if (rawDb.length < 100 || rawDb.subarray(0, 15).toString('ascii') !== 'SQLite format 3') {
    throw new Error('Remote DB snapshot is not a valid SQLite database.');
  }

  const dir = path.dirname(targetDbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  removeSqliteSidecars(targetDbPath);

  const tmpFile = `${targetDbPath}.hydrating-${Date.now()}`;
  fs.writeFileSync(tmpFile, rawDb);
  fs.renameSync(tmpFile, targetDbPath);
  lastFlushedHash = crypto.createHash('sha256').update(rawDb).digest('hex');
  return true;
}

async function downloadSnapshotFromVercelBlob(): Promise<Buffer | null> {
  const token = (process.env.BLOB_READ_WRITE_TOKEN || '').trim();
  if (!token) return null;

  const listUrl = `https://blob.vercel-storage.com?prefix=${encodeURIComponent(BLOB_SNAPSHOT_KEY)}&limit=5`;
  const listRes = await fetch(listUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!listRes.ok) {
    throw new Error(`Vercel Blob list failed (${listRes.status})`);
  }
  const data = (await listRes.json()) as {
    blobs?: Array<{ pathname?: string; url?: string; downloadUrl?: string }>;
  };
  const match =
    data.blobs?.find((b) => b.pathname === BLOB_SNAPSHOT_KEY) || data.blobs?.[0];
  const fetchTarget = match?.downloadUrl || match?.url;
  if (!fetchTarget) return null;

  let fileRes = await fetch(fetchTarget, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!fileRes.ok && fileRes.status === 401) {
    fileRes = await fetch(fetchTarget);
  }
  if (!fileRes.ok) {
    throw new Error(`Vercel Blob download failed (${fileRes.status})`);
  }
  return Buffer.from(await fileRes.arrayBuffer());
}

async function uploadSnapshotToVercelBlob(gzBuffer: Buffer): Promise<void> {
  const token = (process.env.BLOB_READ_WRITE_TOKEN || '').trim();
  if (!token) return;

  const putUrl = `https://blob.vercel-storage.com/${BLOB_SNAPSHOT_KEY}`;
  const sendPut = async (accessMode: 'public' | 'private') =>
    fetch(putUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-add-random-suffix': '0',
        'x-allow-overwrite': 'true',
        'x-vercel-blob-access': accessMode,
        'Content-Type': 'application/gzip',
      },
      body: new Uint8Array(gzBuffer),
    });

  let res = await sendPut('public');
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (/private/i.test(errText) || res.status === 400 || res.status === 403) {
      res = await sendPut('private');
    } else {
      throw new Error(`Vercel Blob upload failed (${res.status}): ${errText.slice(0, 180)}`);
    }
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Vercel Blob upload failed (${res.status}): ${errText.slice(0, 180)}`);
  }
}

async function downloadSnapshotFromUpstash(): Promise<Buffer | null> {
  const url = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;

  const res = await fetch(`${url}/get/${encodeURIComponent(UPSTASH_SNAPSHOT_KEY)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Upstash Redis GET failed (${res.status})`);
  }
  const parsed = (await res.json()) as { result?: string | null };
  if (!parsed.result || typeof parsed.result !== 'string') return null;
  return Buffer.from(parsed.result, 'base64');
}

async function uploadSnapshotToUpstash(gzBuffer: Buffer): Promise<void> {
  const url = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return;

  const b64 = gzBuffer.toString('base64');
  const res = await fetch(`${url}/set/${encodeURIComponent(UPSTASH_SNAPSHOT_KEY)}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'text/plain',
    },
    body: b64,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Upstash Redis SET failed (${res.status}): ${errText.slice(0, 180)}`);
  }
}

function buildFirebaseUrl(): string {
  const baseUrl = (process.env.FIREBASE_DATABASE_URL || '').trim().replace(/\/+$/, '');
  const authToken = (
    process.env.FIREBASE_DATABASE_AUTH_TOKEN ||
    process.env.FIREBASE_DATABASE_SECRET ||
    ''
  ).trim();
  const full = `${baseUrl}/${FIREBASE_SNAPSHOT_PATH}`;
  return authToken ? `${full}?auth=${encodeURIComponent(authToken)}` : full;
}

async function downloadSnapshotFromFirebase(): Promise<Buffer | null> {
  if (!(process.env.FIREBASE_DATABASE_URL || '').trim()) return null;
  const res = await fetch(buildFirebaseUrl());
  if (!res.ok) {
    throw new Error(`Firebase RTDB GET failed (${res.status})`);
  }
  const data = (await res.json()) as { gzipBase64?: string } | null;
  if (!data?.gzipBase64) return null;
  return Buffer.from(data.gzipBase64, 'base64');
}

async function uploadSnapshotToFirebase(gzBuffer: Buffer): Promise<void> {
  if (!(process.env.FIREBASE_DATABASE_URL || '').trim()) return;
  const res = await fetch(buildFirebaseUrl(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      gzipBase64: gzBuffer.toString('base64'),
      updatedAt: new Date().toISOString(),
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firebase RTDB PUT failed (${res.status}): ${errText.slice(0, 180)}`);
  }
}

/**
 * On serverless cold starts, hydrate /tmp/sunio/sunio.db from configured cloud storage
 * BEFORE server/db.ts opens SQLite. Safe no-op locally or when no cloud snapshot store is configured.
 */
export async function hydrateCloudSnapshotIfNeeded(
  targetDbPath = resolveSunioDbPath()
): Promise<void> {
  if (!isServerlessRuntime()) return;
  if (hydratedOnce) return;
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async () => {
    const mode = getDatabasePersistenceMode();
    if (mode === 'local-sqlite' || mode === 'tmp-ephemeral') {
      hydratedOnce = true;
      return;
    }

    try {
      let gzBuffer: Buffer | null = null;
      if (mode === 'vercel-blob-sync') {
        gzBuffer = await downloadSnapshotFromVercelBlob();
      } else if (mode === 'upstash-redis-sync') {
        gzBuffer = await downloadSnapshotFromUpstash();
      } else if (mode === 'firebase-rtdb-sync') {
        gzBuffer = await downloadSnapshotFromFirebase();
      }

      if (gzBuffer && gzBuffer.length > 0) {
        writeGzippedSnapshotToDisk(gzBuffer, targetDbPath);
        console.log(`[SuniO Snapshot] Hydrated ${targetDbPath} from ${mode}.`);
      }
    } catch (err) {
      console.warn(`[SuniO Snapshot] Cold-start hydration warning (${mode}):`, err);
    } finally {
      hydratedOnce = true;
    }
  })();

  try {
    await hydrationPromise;
  } finally {
    hydrationPromise = null;
  }
}

/**
 * Flush SQLite WAL and upload compressed DB snapshot to configured cloud storage
 * when data actually changed during a serverless request.
 */
export async function flushCloudSnapshotIfDirty(
  sqliteDb: Database.Database,
  targetDbPath = resolveSunioDbPath()
): Promise<void> {
  if (!isServerlessRuntime()) return;
  const mode = getDatabasePersistenceMode();
  if (mode === 'local-sqlite' || mode === 'tmp-ephemeral') return;
  if (flushInFlight) {
    await flushInFlight;
  }

  flushInFlight = (async () => {
    try {
      try {
        sqliteDb.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // ignore checkpoint errors if in-memory or non-WAL
      }
      if (!fs.existsSync(targetDbPath)) return;
      const rawDb = fs.readFileSync(targetDbPath);
      if (rawDb.length < 100) return;

      const hash = crypto.createHash('sha256').update(rawDb).digest('hex');
      if (hash === lastFlushedHash) return;

      const gzBuffer = zlib.gzipSync(rawDb, { level: 6 });
      if (mode === 'vercel-blob-sync') {
        await uploadSnapshotToVercelBlob(gzBuffer);
      } else if (mode === 'upstash-redis-sync') {
        await uploadSnapshotToUpstash(gzBuffer);
      } else if (mode === 'firebase-rtdb-sync') {
        await uploadSnapshotToFirebase(gzBuffer);
      }
      lastFlushedHash = hash;
    } catch (err) {
      console.warn(`[SuniO Snapshot] Snapshot flush warning (${mode}):`, err);
    }
  })();

  try {
    await flushInFlight;
  } finally {
    flushInFlight = null;
  }
}
