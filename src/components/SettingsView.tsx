import React, { useEffect, useState } from 'react';
import { Bell, Brain, Check, Globe, LogIn, LogOut, MessageSquare, Trash2, User } from 'lucide-react';
import { api } from '../lib/api';
import {
  APP_LANGUAGES,
  type AppLanguage,
  type LearningMemoryEntry,
  type NotificationStatusInfo,
  type UserProfile,
  type WhatsAppStatusInfo,
} from '../types';
import { useFirebaseAuth } from './FirebaseProvider';
import { MagneticButton, SplitHeading } from './SunioMotion';

const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'Asia/Dhaka',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
];

interface SettingsViewProps {
  profile: UserProfile | null;
  onSaveProfile: (payload: {
    name?: string;
    language?: AppLanguage;
    currency?: string;
    timezone?: string;
  }) => Promise<void>;
  onChangeLanguage: (language: AppLanguage) => Promise<void>;
  notificationPermission: NotificationPermission | 'unsupported';
  onRequestNotificationPermission: () => Promise<void>;
  pushSubscribed: boolean;
  onEnableWebPush: () => Promise<string | null>;
}

export function SettingsView({
  profile,
  onSaveProfile,
  onChangeLanguage,
  notificationPermission,
  onRequestNotificationPermission,
  pushSubscribed,
  onEnableWebPush,
}: SettingsViewProps) {
  const { user, signingIn, signIn, signOut, healthInfo } = useFirebaseAuth();
  const [name, setName] = useState(profile?.name || '');
  const [language, setLanguage] = useState<AppLanguage>(profile?.language || 'English');
  const [timezone, setTimezone] = useState(profile?.timezone || 'Asia/Kolkata');
  const [savedBanner, setSavedBanner] = useState(false);

  const [notifStatus, setNotifStatus] = useState<NotificationStatusInfo | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [testPushFeedback, setTestPushFeedback] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [waStatus, setWaStatus] = useState<WhatsAppStatusInfo | null>(null);
  const [memoryUserKey, setMemoryUserKey] = useState<string>('default');
  const [memoryItems, setMemoryItems] = useState<LearningMemoryEntry[]>([]);
  const [memoryBusy, setMemoryBusy] = useState(false);

  useEffect(() => {
    setName(profile?.name || '');
    setLanguage(profile?.language || 'English');
    setTimezone(profile?.timezone || 'Asia/Kolkata');
  }, [profile]);

  useEffect(() => {
    void api.getNotificationStatus().then(setNotifStatus).catch(() => {});
    void api.getWhatsAppStatus().then(setWaStatus).catch(() => {});
  }, [pushSubscribed]);

  useEffect(() => {
    void api
      .listLearningMemory()
      .then((res) => {
        setMemoryUserKey(res.userKey);
        setMemoryItems(res.items);
      })
      .catch(() => {});
  }, [profile?.name]);

  const handleDeleteMemory = async (id: number) => {
    setMemoryBusy(true);
    try {
      const res = await api.deleteLearningMemoryEntry(id);
      setMemoryUserKey(res.userKey);
      setMemoryItems(res.items);
    } finally {
      setMemoryBusy(false);
    }
  };

  const handleClearMemory = async () => {
    setMemoryBusy(true);
    try {
      const res = await api.clearLearningMemory();
      setMemoryUserKey(res.userKey);
      setMemoryItems(res.items);
    } finally {
      setMemoryBusy(false);
    }
  };

  const handleEnablePushClick = async () => {
    setPushBusy(true);
    setTestPushFeedback(null);
    try {
      await onEnableWebPush();
      const updated = await api.getNotificationStatus();
      setNotifStatus(updated);
      setTestPushFeedback({
        ok: true,
        message: 'Background Web Push enabled for this browser.',
      });
    } catch (err: unknown) {
      setTestPushFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to register background push.',
      });
    } finally {
      setPushBusy(false);
    }
  };

  const handleSendTestNotification = async () => {
    setPushBusy(true);
    setTestPushFeedback(null);
    try {
      const endpoint = await onEnableWebPush();
      const res = await api.sendTestNotification(endpoint || undefined);
      const updated = await api.getNotificationStatus();
      setNotifStatus(updated);
      const firstDelivered = res.results.find((r) => r.delivered);
      setTestPushFeedback({
        ok: res.ok,
        message: res.ok
          ? `Test notification delivered via ${firstDelivered?.endpointHost || 'push service'} (HTTP ${firstDelivered?.statusCode ?? 201}).`
          : 'Push delivery failed.',
      });
    } catch (err: unknown) {
      setTestPushFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to send test notification.',
      });
    } finally {
      setPushBusy(false);
    }
  };

  const handleProfileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveProfile({ name, language, timezone });
    setSavedBanner(true);
    setTimeout(() => setSavedBanner(false), 2500);
  };

  const detectedTz =
    typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'Asia/Kolkata';
  const timezoneOptions = Array.from(new Set([timezone, detectedTz, ...COMMON_TIMEZONES].filter(Boolean)));

  return (
    <div className="settings-view max-w-[960px] mx-auto px-4 sm:px-8 py-8 space-y-8">
      <div className="border-b border-[#121215] pb-6">
        <p className="text-[12px] uppercase tracking-[0.12em] text-[#686c76] mb-2">
          Preferences &amp; Integrations
        </p>
        <SplitHeading revealKey="settings" className="text-[36px] sm:text-[46px] leading-[0.95] text-white">
          SETTINGS
        </SplitHeading>
      </div>

      {/* Profile & Language */}
      <form
        onSubmit={(e) => void handleProfileSubmit(e)}
        className="bg-[#030304] border border-[#121215] rounded-2xl p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
            <User className="w-4 h-4 text-[#2F6BFF]" />
            Profile &amp; Language
          </div>
          {user ? (
            <div className="flex items-center gap-3">
              <span className="text-[12px] text-[#9ea3b0] truncate max-w-[220px]">
                {user.email || user.displayName || 'Google Account'}
              </span>
              <button
                type="button"
                onClick={() => void signOut()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#000000] border border-[#121215] text-[12px] text-[#c2c6d0] hover:text-white hover:border-[#2F6BFF]/60 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={signingIn}
              onClick={() => void signIn()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2F6BFF] hover:bg-[#5A4CF5] text-[12px] font-medium text-white transition-colors cursor-pointer disabled:opacity-50"
            >
              <LogIn className="w-3.5 h-3.5" />
              {signingIn ? 'Signing in...' : 'Sign in with Google'}
            </button>
          )}
        </div>

        {healthInfo?.persistenceWarning && (
          <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-4 py-3 text-[12.5px] text-amber-200 leading-relaxed">
            {healthInfo.persistenceWarning}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] text-[#686c76]">Your Name</span>
            <input
              type="text"
              placeholder="Enter your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="bg-[#000000] border border-[#121215] rounded-lg px-3 py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[12px] text-[#686c76]">
              <Globe className="w-3.5 h-3.5 text-[#2F6BFF]" />
              App Language
            </span>
            <select
              aria-label="App Language"
              value={language}
              onChange={(e) => {
                const nextLang = e.target.value as AppLanguage;
                setLanguage(nextLang);
                void onChangeLanguage(nextLang).then(() => {
                  setSavedBanner(true);
                  setTimeout(() => setSavedBanner(false), 2000);
                });
              }}
              className="bg-[#000000] border border-[#121215] rounded-lg px-3 py-2 text-[14px] text-white focus:outline-none focus:border-[#2F6BFF] cursor-pointer"
            >
              {APP_LANGUAGES.map((l) => (
                <option key={l} value={l} className="bg-[#030304]">
                  {l}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] text-[#686c76]">Timezone</span>
            <select
              aria-label="Timezone"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="bg-[#000000] border border-[#121215] rounded-lg px-3 py-2 text-[14px] text-white focus:outline-none focus:border-[#2F6BFF] cursor-pointer"
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz} className="bg-[#030304]">
                  {tz}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex items-center justify-between pt-1">
          <div className="text-[13px] text-emerald-400">
            {savedBanner && (
              <span className="inline-flex items-center gap-1.5">
                <Check className="w-4 h-4" />
                Saved
              </span>
            )}
          </div>
          <MagneticButton type="submit">Save Preferences</MagneticButton>
        </div>
      </form>

      {/* Laptop Notifications & Web Push */}
      <div className="bg-[#030304] border border-[#121215] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
            <Bell className="w-4 h-4 text-[#2F6BFF]" />
            Laptop Notifications
          </div>
          <span className="text-[12.5px] text-[#686c76] capitalize">
            Permission: {notificationPermission}
          </span>
        </div>

        <div className="text-[13.5px] text-[#686c76] space-y-1.5">
          <div>
            Browser Notification Permission:{' '}
            <span className="text-white">{notificationPermission}</span>
          </div>
          <div>
            Background Web Push:{' '}
            <span className="text-white">
              {notifStatus?.vapidConfigured
                ? pushSubscribed
                  ? 'Active on this browser'
                  : 'Ready — browser subscription pending'
                : 'Not configured on server'}
            </span>
          </div>
          {testPushFeedback && (
            <div
              className={`text-[12.5px] pt-1 ${
                testPushFeedback.ok ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              {testPushFeedback.message}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-3 pt-1">
          {notificationPermission !== 'granted' && notificationPermission !== 'unsupported' && (
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void onRequestNotificationPermission()}
              className="px-4 py-2 rounded-lg bg-[#2F6BFF] text-white text-[13.5px] font-medium hover:bg-[#5A4CF5] transition-colors cursor-pointer disabled:opacity-50"
            >
              Allow Desktop Notifications
            </button>
          )}
          {notificationPermission === 'granted' && notifStatus?.vapidConfigured && !pushSubscribed && (
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void handleEnablePushClick()}
              className="px-4 py-2 rounded-lg bg-[#050506] border border-[#121215] text-white text-[13.5px] font-medium hover:border-[#2F6BFF] transition-colors cursor-pointer disabled:opacity-50"
            >
              Register Background Push
            </button>
          )}
          {notificationPermission === 'granted' && notifStatus?.vapidConfigured && (
            <button
              type="button"
              disabled={pushBusy}
              onClick={() => void handleSendTestNotification()}
              className="px-4 py-2 rounded-lg bg-[#000000] border border-[#121215] text-white text-[13.5px] font-medium hover:border-[#2F6BFF] transition-colors cursor-pointer disabled:opacity-50"
            >
              {pushBusy ? 'Sending…' : 'Send Test Notification'}
            </button>
          )}
        </div>
      </div>

      {/* WhatsApp Connection Status */}
      <div className="bg-[#030304] border border-[#121215] rounded-2xl p-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
            <MessageSquare className="w-4 h-4 text-[#2F6BFF]" />
            WhatsApp
          </div>
          <span
            className={`inline-flex items-center gap-2 text-[13px] font-medium ${
              waStatus?.configured ? 'text-emerald-400' : 'text-amber-300/90'
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full ${
                waStatus?.configured ? 'bg-emerald-400' : 'bg-amber-400/90'
              }`}
            />
            {waStatus?.configured ? 'WhatsApp Connected' : 'Connection Pending'}
          </span>
        </div>
      </div>

      {/* User-Specific Learning Memory */}
      <div className="bg-[#030304] border border-[#121215] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
            <Brain className="w-4 h-4 text-[#2F6BFF]" />
            Learning Memory
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[12px] text-[#686c76]">
              Profile scope: <span className="text-white">{memoryUserKey}</span> · {memoryItems.length} learned
            </span>
            {memoryItems.length > 0 && (
              <button
                type="button"
                disabled={memoryBusy}
                onClick={() => void handleClearMemory()}
                className="px-3 py-1.5 rounded-lg bg-[#000000] border border-[#121215] text-[12.5px] text-rose-300 hover:border-rose-400/60 transition-colors cursor-pointer disabled:opacity-50"
              >
                Clear All Memory
              </button>
            )}
          </div>
        </div>

        <p className="text-[13px] text-[#686c76]">
          Stores confirmed phrases, personal shorthand, and corrections isolated to your profile so Sunio understands your wording faster over time without storing raw audio.
        </p>

        {memoryItems.length === 0 ? (
          <div className="bg-[#000000] border border-white/[0.06] rounded-xl px-4 py-5 text-[13px] text-[#52555e]">
            No learned phrases yet. Confirmed commands and corrections will appear here automatically.
          </div>
        ) : (
          <div className="divide-y divide-[#121215] bg-[#000000] rounded-xl border border-white/[0.06] max-h-[380px] scroll-fade scrollbar-none overflow-y-auto">
            {memoryItems.map((entry) => (
              <div
                key={entry.id}
                className="px-4 py-3 flex items-start justify-between gap-4 text-[13px]"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-white font-medium break-words">
                      &ldquo;{entry.original_phrase}&rdquo;
                    </span>
                    <span className="text-[#52555e]">-&gt;</span>
                    <span className="text-[#d6e4ff] break-words">{entry.normalized_meaning}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#686c76]">
                    <span>Intent: {entry.detected_intent}</span>
                    <span>·</span>
                    <span>Section: {entry.target_section}</span>
                    {entry.category && (
                      <>
                        <span>·</span>
                        <span>Category: {entry.category}</span>
                      </>
                    )}
                    {entry.user_shorthand && (
                      <>
                        <span>·</span>
                        <span>Shorthand: {entry.user_shorthand}</span>
                      </>
                    )}
                    <span>·</span>
                    <span>Confidence: {Math.round(entry.confidence_score * 100)}%</span>
                    <span>·</span>
                    <span>Used {entry.usage_count}x</span>
                    {entry.is_user_correction && (
                      <span className="px-1.5 py-0.5 rounded bg-[#2F6BFF]/20 text-[#9cc0ff] border border-[#2F6BFF]/40">
                        User Correction
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={memoryBusy}
                  onClick={() => void handleDeleteMemory(entry.id)}
                  aria-label={`Delete learned phrase ${entry.original_phrase}`}
                  className="p-1.5 rounded-lg text-[#52555e] hover:text-rose-300 hover:bg-white/[0.05] transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
