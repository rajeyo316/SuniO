import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { AlertTriangle, LogIn, RefreshCw, ShieldCheck } from 'lucide-react';
import { auth, signInWithGoogle, signOutUser, testConnection } from '../firebase';
import { api, registerUnauthorizedListener, type HealthResponse } from '../lib/api';

interface FirebaseAuthContextValue {
  user: User | null;
  authReady: boolean;
  authError: string | null;
  signingIn: boolean;
  authRequired: boolean;
  healthInfo: HealthResponse | null;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}

const FirebaseAuthContext = createContext<FirebaseAuthContextValue | null>(null);

export function useFirebaseAuth(): FirebaseAuthContextValue {
  const ctx = useContext(FirebaseAuthContext);
  if (!ctx) {
    throw new Error('useFirebaseAuth must be used inside FirebaseProvider.');
  }
  return ctx;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected application error occurred.',
    };
  }

  override componentDidCatch(error: Error) {
    console.error('[Sunio ErrorBoundary]', error);
  }

  override render() {
    if (this.state.hasError) {
      let displayMsg = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message) as { error?: string; path?: string };
        if (parsed?.error) {
          displayMsg = `${parsed.error}${parsed.path ? ` (${parsed.path})` : ''}`;
        }
      } catch {
        // plain string message
      }

      return (
        <div className="min-h-screen w-full bg-[#020203] text-white flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-2xl bg-[#070709] border border-white/[0.12] p-6 space-y-4 shadow-[0_24px_80px_rgba(0,0,0,0.8)]">
            <div className="flex items-center gap-3 text-amber-300">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h1 className="text-[16px] font-semibold text-white">Something went wrong</h1>
            </div>
            <p className="text-[13px] text-[#9ea3b0] leading-relaxed break-words">
              {displayMsg}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#2F6BFF] hover:bg-[#5A4CF5] text-white text-[13px] font-medium transition-colors cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              Reload Sunio
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(auth.currentUser);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [healthInfo, setHealthInfo] = useState<HealthResponse | null>(null);
  const [healthChecked, setHealthChecked] = useState(false);
  const [serverRequiredAuth, setServerRequiredAuth] = useState(false);

  useEffect(() => {
    void testConnection();
    const unsubAuth = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        setAuthError(null);
        setServerRequiredAuth(false);
      }
    });

    const unsubUnauth = registerUnauthorizedListener(() => {
      setServerRequiredAuth(true);
    });

    void api
      .getHealth()
      .then((info) => {
        setHealthInfo(info);
        if (info.dbPersistence !== 'local-sqlite' || info.runtime === 'serverless') {
          setServerRequiredAuth(true);
        }
      })
      .catch(() => {})
      .finally(() => {
        setHealthChecked(true);
      });

    return () => {
      unsubAuth();
      unsubUnauth();
    };
  }, []);

  const signIn = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setAuthError('Sign-in popup was closed. Click Sign in with Google to continue.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
      }
    } finally {
      setSigningIn(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    setAuthError(null);
    await signOutUser();
  }, []);

  const authRequired =
    serverRequiredAuth ||
    Boolean(healthInfo && (healthInfo.dbPersistence !== 'local-sqlite' || healthInfo.runtime === 'serverless'));

  const showSignInGate = authReady && healthChecked && authRequired && !user;

  return (
    <FirebaseAuthContext.Provider
      value={{
        user,
        authReady: authReady && healthChecked,
        authError,
        signingIn,
        authRequired,
        healthInfo,
        signIn,
        signOut: handleSignOut,
      }}
    >
      {showSignInGate ? (
        <div className="min-h-screen w-full bg-[#020204] text-white flex items-center justify-center p-6 relative overflow-hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-60"
            style={{
              background:
                'radial-gradient(circle at 50% 25%, rgba(47, 107, 255, 0.22), rgba(90, 76, 245, 0.08) 42%, transparent 72%)',
            }}
          />
          <div className="relative z-10 max-w-md w-full rounded-3xl bg-[#060609]/90 border border-white/[0.12] backdrop-blur-xl p-8 space-y-6 shadow-[0_28px_90px_rgba(0,0,0,0.85)]">
            <div className="space-y-2 text-center">
              <div className="mx-auto w-14 h-14 rounded-full bg-gradient-to-br from-[#2F6BFF]/30 via-[#5A4CF5]/25 to-cyan-400/20 border border-[#2F6BFF]/40 flex items-center justify-center shadow-[0_0_32px_rgba(47,107,255,0.35)]">
                <ShieldCheck className="w-6 h-6 text-[#87CEFA]" />
              </div>
              <h1 className="text-[22px] font-semibold tracking-tight text-white pt-1">
                Sign in to Sunio
              </h1>
              <p className="text-[13.5px] text-[#9ea3b0] leading-relaxed">
                Say It. Sunio Reminds You When It Matters. Sign in with Google to sync your expenses, reminders, groceries, and memory securely to Cloud Firestore.
              </p>
            </div>

            {healthInfo?.persistenceWarning && (
              <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-4 py-3 text-[12.5px] text-amber-200 leading-relaxed">
                {healthInfo.persistenceWarning}
              </div>
            )}

            {authError && (
              <div className="rounded-xl border border-rose-400/35 bg-rose-500/10 px-4 py-3 text-[12.5px] text-rose-200">
                {authError}
              </div>
            )}

            <button
              type="button"
              disabled={signingIn}
              onClick={() => void signIn()}
              className="w-full h-11 rounded-xl bg-[#2F6BFF] hover:bg-[#3f78ff] text-white text-[14px] font-medium flex items-center justify-center gap-2.5 transition-colors cursor-pointer disabled:opacity-60 shadow-[0_8px_28px_rgba(47,107,255,0.35)]"
            >
              <LogIn className="w-4 h-4" />
              {signingIn ? 'Signing in...' : 'Sign in with Google'}
            </button>
          </div>
        </div>
      ) : (
        children
      )}
    </FirebaseAuthContext.Provider>
  );
}
