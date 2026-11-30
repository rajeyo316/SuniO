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
let hydrationPromise: Promise<boolean> | null = null;
let lastFlushedHash: string | null = null;
let lastRemoteMarker: string | null = null;
let remoteSyncUncertain = false;
let flushInFlight: Promise<void> | null = null;

function isDbModuleLoaded(): boolean {
  return Boolean((globalThis as Record<string, unknown>).__sunioDbModuleLoaded);
}

function getRedisCredentials(): { url: string; token: string } {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '')
    .trim()
    .replace(/\/+$/, '');
  const token = (
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    ''
  ).trim();
  return { url, token };
}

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

function hasNonEmptyWalFile(dbFilePath: string): boolean {
  try {
    const walPath = `${dbFilePath}-wal`;
    return fs.existsSync(walPath) && fs.statSync(walPath).size > 0;
  } catch {
    return false;
  }
}

function computeFileHash(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath);
    if (raw.length < 100) return null;
    return crypto.createHash('sha256').update(raw).digest('hex');
  } catch {
    return null;
  }
}

function localDbNeedsReconcile(targetDbPath: string): boolean {
  if (remoteSyncUncertain) return true;
  if (hasNonEmptyWalFile(targetDbPath)) return true;
  if (lastFlushedHash) {
    const existingHash = computeFileHash(targetDbPath);
    if (!existingHash || existingHash !== lastFlushedHash) {
      return true;
    }
  }
  return false;
}

async function writeGzippedSnapshotToDisk(
  gzBuffer: Buffer,
  targetDbPath: string
): Promise<{
  changed: boolean;
  hash: string;
}> {
  const rawDb = zlib.gunzipSync(gzBuffer);
  // SQLite file header starts with "SQLite format 3\0"
  if (rawDb.length < 100 || rawDb.subarray(0, 15).toString('ascii') !== 'SQLite format 3') {
    throw new Error('Remote DB snapshot is not a valid SQLite database.');
  }

  const nextHash = crypto.createHash('sha256').update(rawDb).digest('hex');
  const existingHash = computeFileHash(targetDbPath);
  const hasWal = hasNonEmptyWalFile(targetDbPath);
  if (existingHash && existingHash === nextHash && !hasWal && !remoteSyncUncertain) {
    lastFlushedHash = nextHash;
    remoteSyncUncertain = false;
    return { changed: false, hash: nextHash };
  }

  const dir = path.dirname(targetDbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const tmpFile = `${targetDbPath}.hydrating-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmpFile, rawDb);

  try {
    // Close active SQLite handle BEFORE deleting WAL/SHM sidecars and replacing the DB file,
    // otherwise an open handle retains stale WAL/inode state across warm serverless invocations.
    if (isDbModuleLoaded()) {
      const { closeActiveDatabase } = await import('./db.ts');
      closeActiveDatabase();
    }

    removeSqliteSidecars(targetDbPath);
    fs.renameSync(tmpFile, targetDbPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }

  lastFlushedHash = nextHash;
  remoteSyncUncertain = false;
  return { changed: true, hash: nextHash };
}

interface BlobMetadataMatch {
  fetchTarget: string;
  marker: string;
}

async function fetchVercelBlobMetadata(): Promise<BlobMetadataMatch | null> {
  const token = (process.env.BLOB_READ_WRITE_TOKEN || '').trim();
  if (!token) return null;

  const listUrl = `https://blob.vercel-storage.com?prefix=${encodeURIComponent(BLOB_SNAPSHOT_KEY)}&limit=5`;
  const listRes = await fetch(listUrl, {
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-api-version': '7',
    },
  });
  if (!listRes.ok) {
    throw new Error(`Vercel Blob list failed (${listRes.status})`);
  }
  const data = (await listRes.json()) as {
    blobs?: Array<{
      pathname?: string;
      url?: string;
      downloadUrl?: string;
      uploadedAt?: string;
      size?: number;
      etag?: string;
    }>;
  };
  const match =
    data.blobs?.find((b) => b.pathname === BLOB_SNAPSHOT_KEY) || data.blobs?.[0];
  const fetchTarget = match?.downloadUrl || match?.url;
  if (!fetchTarget) return null;

  const marker = [
    match?.etag || '',
    match?.uploadedAt || '',
    typeof match?.size === 'number' ? String(match.size) : '',
  ].join('|');
  return { fetchTarget, marker };
}

async function downloadSnapshotFromVercelBlob(forceCheck = false): Promise<{
  gzBuffer: Buffer;
  marker: string;
} | null> {
  const token = (process.env.BLOB_READ_WRITE_TOKEN || '').trim();
  if (!token) return null;

  const meta = await fetchVercelBlobMetadata();
  if (!meta) return null;

  if (
    !forceCheck &&
    hydratedOnce &&
    meta.marker &&
    lastRemoteMarker &&
    meta.marker === lastRemoteMarker
  ) {
    return null;
  }

  let fileRes = await fetch(meta.fetchTarget, {
    cache: 'no-store',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!fileRes.ok && fileRes.status === 401) {
    fileRes = await fetch(meta.fetchTarget, { cache: 'no-store' });
  }
  if (!fileRes.ok) {
    throw new Error(`Vercel Blob download failed (${fileRes.status})`);
  }
  return {
    gzBuffer: Buffer.from(await fileRes.arrayBuffer()),
    marker: meta.marker,
  };
}

async function uploadSnapshotToVercelBlob(gzBuffer: Buffer, rawHash: string): Promise<void> {
  const token = (process.env.BLOB_READ_WRITE_TOKEN || '').trim();
  if (!token) {
    throw new Error('BLOB_READ_WRITE_TOKEN is not configured.');
  }

  const putUrl = `https://blob.vercel-storage.com/${BLOB_SNAPSHOT_KEY}`;
  const sendPut = async (accessMode: 'public' | 'private') =>
    fetch(putUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'x-api-version': '7',
        'x-add-random-suffix': '0',
        'x-allow-overwrite': '1',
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

  const uploaded = (await res.json().catch(() => null)) as {
    etag?: string;
    uploadedAt?: string;
    size?: number;
  } | null;
  if (uploaded) {
    lastRemoteMarker = [
      uploaded.etag || '',
      uploaded.uploadedAt || '',
      typeof uploaded.size === 'number' ? String(uploaded.size) : '',
    ].join('|');
  } else {
    lastRemoteMarker = rawHash;
  }
}

async function downloadSnapshotFromUpstash(forceCheck = false): Promise<{
  gzBuffer: Buffer;
  marker: string;
} | null> {
  const { url, token } = getRedisCredentials();
  if (!url || !token) return null;

  const hashKey = `${UPSTASH_SNAPSHOT_KEY}:hash`;
  if (!forceCheck && hydratedOnce && lastFlushedHash) {
    const hashRes = await fetch(`${url}/get/${encodeURIComponent(hashKey)}`, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (hashRes.ok) {
      const parsedHash = (await hashRes.json()) as { result?: string | null };
      if (parsedHash.result && parsedHash.result === lastFlushedHash) {
        return null;
      }
    }
  }

  const res = await fetch(`${url}/get/${encodeURIComponent(UPSTASH_SNAPSHOT_KEY)}`, {
    cache: 'no-store',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Upstash Redis GET failed (${res.status})`);
  }
  const parsed = (await res.json()) as { result?: string | null };
  if (!parsed.result || typeof parsed.result !== 'string') return null;
  return {
    gzBuffer: Buffer.from(parsed.result, 'base64'),
    marker: lastFlushedHash || 'upstash',
  };
}

async function uploadSnapshotToUpstash(gzBuffer: Buffer, rawHash: string): Promise<void> {
  const { url, token } = getRedisCredentials();
  if (!url || !token) {
    throw new Error('Redis REST credentials are not configured.');
  }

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

  const hashKey = `${UPSTASH_SNAPSHOT_KEY}:hash`;
  await fetch(`${url}/set/${encodeURIComponent(hashKey)}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'text/plain',
    },
    body: rawHash,
  }).catch(() => {});

  lastRemoteMarker = rawHash;
}

function buildFirebaseUrl(subPath?: string): string {
  const baseUrl = (process.env.FIREBASE_DATABASE_URL || '').trim().replace(/\/+$/, '');
  const authToken = (
    process.env.FIREBASE_DATABASE_AUTH_TOKEN ||
    process.env.FIREBASE_DATABASE_SECRET ||
    ''
  ).trim();
  const targetPath = subPath
    ? `${FIREBASE_SNAPSHOT_PATH.replace(/\.json$/i, '')}/${subPath}.json`
    : FIREBASE_SNAPSHOT_PATH;
  const full = `${baseUrl}/${targetPath}`;
  return authToken ? `${full}?auth=${encodeURIComponent(authToken)}` : full;
}

async function downloadSnapshotFromFirebase(forceCheck = false): Promise<{
  gzBuffer: Buffer;
  marker: string;
} | null> {
  if (!(process.env.FIREBASE_DATABASE_URL || '').trim()) return null;

  if (!forceCheck && hydratedOnce && lastFlushedHash) {
    const hashRes = await fetch(buildFirebaseUrl('hash'), { cache: 'no-store' });
    if (hashRes.ok) {
      const remoteHash = (await hashRes.json()) as string | null;
      if (remoteHash && remoteHash === lastFlushedHash) {
        return null;
      }
    }
  }

  const res = await fetch(buildFirebaseUrl(), { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Firebase RTDB GET failed (${res.status})`);
  }
  const data = (await res.json()) as { gzipBase64?: string; hash?: string } | null;
  if (!data?.gzipBase64) return null;
  return {
    gzBuffer: Buffer.from(data.gzipBase64, 'base64'),
    marker: data.hash || 'firebase',
  };
}

async function uploadSnapshotToFirebase(gzBuffer: Buffer, rawHash: string): Promise<void> {
  if (!(process.env.FIREBASE_DATABASE_URL || '').trim()) {
    throw new Error('FIREBASE_DATABASE_URL is not configured.');
  }
  const res = await fetch(buildFirebaseUrl(), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      gzipBase64: gzBuffer.toString('base64'),
      hash: rawHash,
      updatedAt: new Date().toISOString(),
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firebase RTDB PUT failed (${res.status}): ${errText.slice(0, 180)}`);
  }
  lastRemoteMarker = rawHash;
}

/**
 * Hydrate or reconcile /tmp/sunio/sunio.db from configured cloud storage on every serverless request.
 * On warm containers, checks remote metadata/hash first and reopens the SQLite handle if another
 * instance wrote a newer snapshot, preventing stale reads across Vercel lambdas.
 */
export async function hydrateCloudSnapshotIfNeeded(
  targetDbPath = resolveSunioDbPath()
): Promise<boolean> {
  if (!isServerlessRuntime()) return false;
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async () => {
    const mode = getDatabasePersistenceMode();
    if (mode === 'local-sqlite' || mode === 'tmp-ephemeral') {
      hydratedOnce = true;
      return false;
    }

    const wasAlreadyHydrated = hydratedOnce;
    const forceCheck = localDbNeedsReconcile(targetDbPath);
    let reloaded = false;
    try {
      let downloaded: { gzBuffer: Buffer; marker: string } | null = null;
      if (mode === 'vercel-blob-sync') {
        downloaded = await downloadSnapshotFromVercelBlob(forceCheck);
      } else if (mode === 'upstash-redis-sync') {
        downloaded = await downloadSnapshotFromUpstash(forceCheck);
      } else if (mode === 'firebase-rtdb-sync') {
        downloaded = await downloadSnapshotFromFirebase(forceCheck);
      }

      if (downloaded && downloaded.gzBuffer.length > 0) {
        const writeRes = await writeGzippedSnapshotToDisk(downloaded.gzBuffer, targetDbPath);
        lastRemoteMarker = downloaded.marker || writeRes.hash;
        lastFlushedHash = writeRes.hash;
        if (writeRes.changed && (wasAlreadyHydrated || isDbModuleLoaded())) {
          const { reopenDatabase } = await import('./db.ts');
          reopenDatabase(targetDbPath);
          const { invalidateConversationContextCache, invalidateWorkspaceSnapshotCache } = await import(
            './actionEngine.ts'
          );
          const { invalidateWorkspaceContextCache } = await import(
            './conversationIntelligence.ts'
          );
          invalidateConversationContextCache();
          invalidateWorkspaceSnapshotCache();
          invalidateWorkspaceContextCache();
          reloaded = true;
        }
        console.log(
          `[SuniO Snapshot] ${wasAlreadyHydrated ? 'Reconciled' : 'Hydrated'} ${targetDbPath} from ${mode}.`
        );
      }
    } catch (err) {
      console.error(`[SuniO Snapshot] Hydration error (${mode}):`, err);
      if (!wasAlreadyHydrated) {
        // Surface failure loudly on cold-start read/write if remote snapshot store is unreachable
        throw err instanceof Error
          ? err
          : new Error(`Unable to hydrate cloud database snapshot (${mode}).`);
      }
    } finally {
      hydratedOnce = true;
    }

    return reloaded;
  })();

  try {
    return await hydrationPromise;
  } finally {
    hydrationPromise = null;
  }
}

/**
 * Flush SQLite WAL and upload compressed DB snapshot to configured cloud storage.
 * Throws on upload failure so mutating API routes never falsely confirm persistence.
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
    remoteSyncUncertain = true;
    try {
      sqliteDb.pragma('wal_checkpoint(TRUNCATE)');
    } catch (checkpointErr) {
      console.warn('[SuniO Snapshot] WAL checkpoint warning:', checkpointErr);
    }

    if (!fs.existsSync(targetDbPath)) {
      throw new Error('SQLite database file is missing before cloud snapshot upload.');
    }
    const rawDb = fs.readFileSync(targetDbPath);
    if (rawDb.length < 100) {
      throw new Error('SQLite database file is invalid or empty.');
    }

    const hash = crypto.createHash('sha256').update(rawDb).digest('hex');
    if (hash === lastFlushedHash) {
      remoteSyncUncertain = false;
      return;
    }

    const gzBuffer = zlib.gzipSync(rawDb, { level: 6 });
    if (mode === 'vercel-blob-sync') {
      await uploadSnapshotToVercelBlob(gzBuffer, hash);
    } else if (mode === 'upstash-redis-sync') {
      await uploadSnapshotToUpstash(gzBuffer, hash);
    } else if (mode === 'firebase-rtdb-sync') {
      await uploadSnapshotToFirebase(gzBuffer, hash);
    }
    lastFlushedHash = hash;
    remoteSyncUncertain = false;
  })();

  try {
    await flushInFlight;
  } finally {
    flushInFlight = null;
  }
}
