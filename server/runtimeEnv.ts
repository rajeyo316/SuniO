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

export function hasConfiguredKvStore(): boolean {
  const url = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const token = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  return Boolean(url && token);
}

export type DatabasePersistenceMode =
  | 'local-sqlite'
  | 'serverless-kv-sqlite'
  | 'ephemeral-serverless-sqlite';

export function getDatabasePersistenceMode(): DatabasePersistenceMode {
  if (!isServerlessRuntime()) return 'local-sqlite';
  return hasConfiguredKvStore() ? 'serverless-kv-sqlite' : 'ephemeral-serverless-sqlite';
}

export function isPersistentDatabaseConfigured(): boolean {
  return !isServerlessRuntime() || hasConfiguredKvStore();
}
