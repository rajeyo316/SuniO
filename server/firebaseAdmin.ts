import fs from 'fs';
import path from 'path';
import {
  applicationDefault,
  cert,
  getApp,
  getApps,
  initializeApp,
  type App,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

export interface FirebaseAppletConfig {
  projectId: string;
  appId?: string;
  apiKey?: string;
  authDomain?: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

interface ParsedServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

let cachedConfig: FirebaseAppletConfig | null | undefined;
let cachedApp: App | null = null;
let cachedFirestore: Firestore | null = null;
let cachedAuth: Auth | null = null;
let firestoreReachablePromise: Promise<{ ok: boolean; error?: string }> | null = null;

export function getFirebaseAppletConfig(): FirebaseAppletConfig | null {
  if (cachedConfig !== undefined) return cachedConfig;
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) {
      cachedConfig = null;
      return null;
    }
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw) as FirebaseAppletConfig;
    if (!parsed?.projectId || parsed.projectId === 'remixed-project-id') {
      cachedConfig = null;
      return null;
    }
    cachedConfig = parsed;
    return parsed;
  } catch (err) {
    console.warn('[SuniO Firebase] Unable to read firebase-applet-config.json:', err);
    cachedConfig = null;
    return null;
  }
}

function parseServiceAccountFromEnv(): ParsedServiceAccount | null {
  const rawJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawJson) {
    try {
      const jsonText = rawJson.startsWith('{')
        ? rawJson
        : Buffer.from(rawJson, 'base64').toString('utf-8');
      const parsed = JSON.parse(jsonText) as {
        project_id?: string;
        projectId?: string;
        client_email?: string;
        clientEmail?: string;
        private_key?: string;
        privateKey?: string;
      };
      const projectId = (
        parsed.project_id ||
        parsed.projectId ||
        process.env.FIREBASE_PROJECT_ID ||
        getFirebaseAppletConfig()?.projectId ||
        ''
      ).trim();
      const clientEmail = (parsed.client_email || parsed.clientEmail || '').trim();
      const privateKey = (parsed.private_key || parsed.privateKey || '').replace(/\\n/g, '\n').trim();
      if (projectId && clientEmail && privateKey) {
        return { projectId, clientEmail, privateKey };
      }
    } catch (err) {
      console.error('[SuniO Firebase] Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON:', err);
    }
  }

  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  const projectId = (
    process.env.FIREBASE_PROJECT_ID ||
    getFirebaseAppletConfig()?.projectId ||
    ''
  ).trim();

  if (projectId && clientEmail && privateKey) {
    return { projectId, clientEmail, privateKey };
  }

  return null;
}

export function hasFirebaseServiceAccountCredentials(): boolean {
  if (parseServiceAccountFromEnv()) return true;
  const gacPath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (gacPath && fs.existsSync(gacPath)) return true;
  return false;
}

export function getResolvedFirebaseProjectId(): string | null {
  const sa = parseServiceAccountFromEnv();
  if (sa?.projectId) return sa.projectId;
  const envProj = (process.env.FIREBASE_PROJECT_ID || '').trim();
  if (envProj) return envProj;
  const cfg = getFirebaseAppletConfig();
  return cfg?.projectId || null;
}

export function getResolvedFirestoreDatabaseId(): string {
  const envDb = (process.env.FIREBASE_DATABASE_ID || '').trim();
  if (envDb) return envDb;
  const cfg = getFirebaseAppletConfig();
  const dbId = (cfg?.firestoreDatabaseId || '').trim();
  if (dbId && dbId !== 'remixed-firestore-database-id') {
    return dbId;
  }
  return '(default)';
}

export function getFirebaseAdminApp(): App {
  if (cachedApp) return cachedApp;
  const existingApps = getApps();
  if (existingApps.length > 0) {
    cachedApp = getApp();
    return cachedApp;
  }

  const projectId = getResolvedFirebaseProjectId();
  if (!projectId) {
    throw new Error(
      'Firebase projectId is not configured. Ensure firebase-applet-config.json or FIREBASE_PROJECT_ID is set.'
    );
  }

  const sa = parseServiceAccountFromEnv();
  if (sa) {
    const credentialAccount: ServiceAccount = {
      projectId: sa.projectId,
      clientEmail: sa.clientEmail,
      privateKey: sa.privateKey,
    };
    cachedApp = initializeApp({
      credential: cert(credentialAccount),
      projectId: sa.projectId,
    });
    return cachedApp;
  }

  const gacPath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();
  if (gacPath) {
    cachedApp = initializeApp({
      credential: applicationDefault(),
      projectId,
    });
    return cachedApp;
  }

  // GCP / AI Studio Application Default Credentials
  cachedApp = initializeApp({ projectId });
  return cachedApp;
}

export function getFirestoreAdminDb(): Firestore {
  if (cachedFirestore) return cachedFirestore;
  const app = getFirebaseAdminApp();
  const databaseId = getResolvedFirestoreDatabaseId();
  const fsDb =
    databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);
  try {
    fsDb.settings({ ignoreUndefinedProperties: true });
  } catch {
    // Ignore if settings were already applied on a hot reload
  }
  cachedFirestore = fsDb;
  return cachedFirestore;
}

export function getFirebaseAdminAuth(): Auth {
  if (cachedAuth) return cachedAuth;
  cachedAuth = getAuth(getFirebaseAdminApp());
  return cachedAuth;
}

export async function verifyFirebaseBearerToken(
  authHeader: string | undefined
): Promise<VerifiedFirebaseUser | null> {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return null;
  const idToken = match[1].trim();
  if (!idToken) return null;

  const decoded = await getFirebaseAdminAuth().verifyIdToken(idToken);
  return {
    uid: decoded.uid,
    email: typeof decoded.email === 'string' ? decoded.email : null,
    emailVerified: Boolean(decoded.email_verified),
    name: typeof decoded.name === 'string' ? decoded.name : null,
  };
}

export async function probeFirestoreAdminConnectivity(forceRefresh = false): Promise<{
  ok: boolean;
  error?: string;
}> {
  if (firestoreReachablePromise && !forceRefresh) {
    return firestoreReachablePromise;
  }

  firestoreReachablePromise = (async () => {
    try {
      const fsDb = getFirestoreAdminDb();
      await fsDb.collection('_sunio_health').limit(1).get();
      return { ok: true };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  })();

  return firestoreReachablePromise;
}

export function resetFirebaseAdminProbeCache(): void {
  firestoreReachablePromise = null;
}
