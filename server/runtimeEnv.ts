import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  getResolvedFirebaseProjectId,
  hasFirebaseServiceAccountCredentials,
} from './firebaseAdmin.ts';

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
  | 'firestore-admin'
  | 'local-sqlite'
  | 'firebase-credentials-missing';

export function getDatabasePersistenceMode(): DatabasePersistenceMode {
  const hasProject = Boolean(getResolvedFirebaseProjectId());
  const hasCreds = hasFirebaseServiceAccountCredentials();

  if (isServerlessRuntime()) {
    if (hasProject && hasCreds) {
      return 'firestore-admin';
    }
    return 'firebase-credentials-missing';
  }

  if (hasProject && hasCreds) {
    return 'firestore-admin';
  }

  return 'local-sqlite';
}

export function isPersistentDatabaseConfigured(): boolean {
  return getDatabasePersistenceMode() !== 'firebase-credentials-missing';
}
