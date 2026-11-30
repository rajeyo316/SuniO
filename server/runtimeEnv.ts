import fs from 'fs';
import os from 'os';
import path from 'path';

let cachedServerless: boolean | null = null;
let cachedWritableDir: string | null = null;

export function isDirectoryWritable(dirPath: string): boolean {
  try {
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function isServerlessRuntime(): boolean {
  if (cachedServerless !== null) return cachedServerless;

  const isVercelEnv =
    process.env.VERCEL === '1' ||
    Boolean(process.env.VERCEL_ENV) ||
    Boolean(process.env.VERCEL_URL) ||
    Boolean(process.env.VERCEL_REGION);
  const isAwsLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const cwdWritable = isDirectoryWritable(process.cwd());

  cachedServerless = isVercelEnv || isAwsLambda || !cwdWritable;
  return cachedServerless;
}

export function getWritableDataDir(): string {
  if (cachedWritableDir) return cachedWritableDir;

  if (!isServerlessRuntime()) {
    cachedWritableDir = process.cwd();
    return cachedWritableDir;
  }

  const tmpBase = path.resolve(os.tmpdir(), 'sunio');
  try {
    if (!fs.existsSync(tmpBase)) {
      fs.mkdirSync(tmpBase, { recursive: true });
    }
    cachedWritableDir = tmpBase;
    return cachedWritableDir;
  } catch {
    cachedWritableDir = os.tmpdir();
    return cachedWritableDir;
  }
}

function resolveFileInWritableDir(configuredEnvPath: string | undefined, defaultFilename: string): string {
  const trimmed = configuredEnvPath?.trim();
  const writableDir = getWritableDataDir();

  if (trimmed) {
    if (path.isAbsolute(trimmed)) {
      const parentDir = path.dirname(trimmed);
      if (isDirectoryWritable(parentDir) || !isServerlessRuntime()) {
        return trimmed;
      }
      return path.join(writableDir, path.basename(trimmed));
    }
    return path.resolve(writableDir, trimmed);
  }

  return path.join(writableDir, defaultFilename);
}

export function getDefaultProjectDbPath(): string {
  return path.resolve(process.cwd(), 'sunio.db');
}

export function getDefaultProjectKnowledgeDbPath(): string {
  return path.resolve(process.cwd(), 'sunio_intent_knowledge_v2.db');
}

export function resolveSunioDbPath(): string {
  return resolveFileInWritableDir(process.env.SUNIO_DB_PATH, 'sunio.db');
}

export function resolveKnowledgeDbPath(): string {
  return resolveFileInWritableDir(process.env.SUNIO_KNOWLEDGE_DB_PATH, 'sunio_intent_knowledge_v2.db');
}

export function resolveUploadsRootDir(): string {
  if (isServerlessRuntime()) {
    return path.join(getWritableDataDir(), 'uploads');
  }
  return path.resolve(process.cwd(), 'data', 'uploads');
}

export type DatabasePersistenceMode =
  | 'local-sqlite'
  | 'vercel-blob-sync'
  | 'upstash-redis-sync'
  | 'firebase-rtdb-sync'
  | 'tmp-ephemeral';

export function getDatabasePersistenceMode(): DatabasePersistenceMode {
  if (!isServerlessRuntime()) {
    return 'local-sqlite';
  }
  if ((process.env.BLOB_READ_WRITE_TOKEN || '').trim()) {
    return 'vercel-blob-sync';
  }
  const redisUrl = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').trim();
  const redisToken = (
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    ''
  ).trim();
  if (redisUrl && redisToken) {
    return 'upstash-redis-sync';
  }
  if ((process.env.FIREBASE_DATABASE_URL || '').trim()) {
    return 'firebase-rtdb-sync';
  }
  return 'tmp-ephemeral';
}

export function isPersistentDatabaseConfigured(): boolean {
  return getDatabasePersistenceMode() !== 'tmp-ephemeral';
}
