import React, { useEffect, useState } from 'react';
import { AudioLines, Bell, Brain, Check, Globe, MessageSquare, Trash2, User } from 'lucide-react';
import { api } from '../lib/api';
import {
  APP_LANGUAGES,
  type AppLanguage,
  type ElevenLabsStatusInfo,
  type LearningMemoryEntry,
  type NotificationStatusInfo,
  type UserProfile,
  type WhatsAppStatusInfo,
} from '../types';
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
  onEnableWebPush: () => Promise<void>;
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
  const [name, setName] = useState(profile?.name || '');
  const [language, setLanguage] = useState<AppLanguage>(profile?.language || 'English');
  const [currency, setCurrency] = useState(profile?.currency || 'INR');
  const [timezone, setTimezone] = useState(profile?.timezone || 'Asia/Kolkata');
  const [savedBanner, setSavedBanner] = useState(false);

  const [notifStatus, setNotifStatus] = useState<NotificationStatusInfo | null>(null);
  const [waStatus, setWaStatus] = useState<WhatsAppStatusInfo | null>(null);
  const [elevenLabsStatus, setElevenLabsStatus] = useState<ElevenLabsStatusInfo | null>(null);
  const [memoryUserKey, setMemoryUserKey] = useState<string>('default');
  const [memoryItems, setMemoryItems] = useState<LearningMemoryEntry[]>([]);
  const [memoryBusy, setMemoryBusy] = useState(false);

  useEffect(() => {
    setName(profile?.name || '');
    setLanguage(profile?.language || 'English');
    setCurrency(profile?.currency || 'INR');
    setTimezone(profile?.timezone || 'Asia/Kolkata');
  }, [profile]);

  useEffect(() => {
    void api.getNotificationStatus().then(setNotifStatus).catch(() => {});
    void api.getWhatsAppStatus().then(setWaStatus).catch(() => {});
    void api.getElevenLabsStatus().then(setElevenLabsStatus).catch(() => {});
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

  const handleProfileSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onSaveProfile({ name, language, currency, timezone });
    setSavedBanner(true);
    setTimeout(() => setSavedBanner(false), 2500);
  };

  const detectedTz =
    typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : 'Asia/Kolkata';
  const timezoneOptions = Array.from(new Set([timezone, detectedTz, ...COMMON_TIMEZONES].filter(Boolean)));

  const webhookUrl =
    typeof window !== 'undefined' && waStatus
      ? `${window.location.origin}${waStatus.webhookPath}`
      : '/api/whatsapp/webhook';

  return (
    <div className="max-w-[960px] mx-auto px-4 sm:px-8 py-8 space-y-8">
      <div className="border-b border-[#383838] pb-6">
        <p className="text-[12px] uppercase tracking-[0.12em] text-[#b4b4b4] mb-2">
          Preferences &amp; Integrations
        </p>
        <SplitHeading revealKey="settings" className="text-[36px] sm:text-[46px] leading-[0.95] text-white">
          SETTINGS
        </SplitHeading>
      </div>

      {/* Profile & Language */}
      <form
        onSubmit={(e) => void handleProfileSubmit(e)}
        className="bg-[#303030] border border-[#383838] rounded-2xl p-6 space-y-5"
      >
        <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
          <User className="w-4 h-4 text-[#2F6BFF]" />
          Profile &amp; Language
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] text-[#b4b4b4]">Your Name</span>
            <input
              type="text"
              placeholder="Enter your name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="bg-[#212121] border border-[#383838] rounded-lg px-3 py-2 text-[14px] text-white placeholder:text-[#b4b4b4] focus:outline-none focus:border-[#2F6BFF]"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="inline-flex items-center gap-1.5 text-[12px] text-[#b4b4b4]">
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
              className="bg-[#212121] border border-[#383838] rounded-lg px-3 py-2 text-[14px] text-white focus:outline-none focus:border-[#2F6BFF] cursor-pointer"
            >
              {APP_LANGUAGES.map((l) => (
                <option key={l} value={l} className="bg-[#303030]">
                  {l}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] text-[#b4b4b4]">Default Currency</span>
            <input
              type="text"
              maxLength={5}
              value={currency}
              onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              className="bg-[#212121] border border-[#383838] rounded-lg px-3 py-2 text-[14px] text-white focus:outline-none focus:border-[#2F6BFF]"
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-[12px] text-[#b4b4b4]">Timezone</span>
            <select
              aria-label="Timezone"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="bg-[#212121] border border-[#383838] rounded-lg px-3 py-2 text-[14px] text-white focus:outline-none focus:border-[#2F6BFF] cursor-pointer"
            >
              {timezoneOptions.map((tz) => (
                <option key={tz} value={tz} className="bg-[#303030]">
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
      <div className="bg-[#303030] border border-[#383838] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
            <Bell className="w-4 h-4 text-[#2F6BFF]" />
            Laptop Notifications
          </div>
          <span className="text-[12.5px] text-[#b4b4b4] capitalize">
            Permission: {notificationPermission}
          </span>
        </div>

        <div className="text-[13.5px] text-[#b4b4b4] space-y-1.5">
          <div>
            Browser Notification Permission:{' '}
            <span className="text-white">{notificationPermission}</span>
          </div>
          <div>
            Background Web Push (VAPID):{' '}
            <span className="text-white">
              {notifStatus?.vapidConfigured
                ? pushSubscribed
                  ? 'Subscribed on this browser'
                  : 'Server configured, browser subscription pending'
                : 'Not configured (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY unset — active tabs still deliver due reminders)'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 pt-1">
          {notificationPermission !== 'granted' && notificationPermission !== 'unsupported' && (
            <button
              type="button"
              onClick={() => void onRequestNotificationPermission()}
              className="px-4 py-2 rounded-lg bg-[#2F6BFF] text-white text-[13.5px] font-medium hover:bg-[#5A4CF5] transition-colors cursor-pointer"
            >
              Allow Desktop Notifications
            </button>
          )}
          {notificationPermission === 'granted' && notifStatus?.vapidConfigured && !pushSubscribed && (
            <button
              type="button"
              onClick={() => void onEnableWebPush()}
              className="px-4 py-2 rounded-lg bg-[#262626] border border-[#383838] text-white text-[13.5px] font-medium hover:border-[#2F6BFF] transition-colors cursor-pointer"
            >
              Register Background Push
            </button>
          )}
        </div>
      </div>

      {/* Official Meta WhatsApp Cloud API Status */}
      <div className="bg-[#303030] border border-[#383838] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
            <MessageSquare className="w-4 h-4 text-[#2F6BFF]" />
            WhatsApp Cloud API Integration
          </div>
          <span
            className={`text-[12.5px] ${
              waStatus?.configured ? 'text-emerald-400' : 'text-[#b4b4b4]'
            }`}
          >
            {waStatus?.configured ? 'Connected' : 'Not Connected'}
          </span>
        </div>

        <div className="text-[13.5px] text-[#b4b4b4] space-y-2">
          <div>
            Webhook Endpoint:{' '}
            <code className="text-white bg-[#212121] px-2 py-0.5 rounded border border-[#383838]">
              {webhookUrl}
            </code>
          </div>
          {waStatus && !waStatus.configured && (
            <div>
              Required server environment variables missing:{' '}
              <span className="text-white">{waStatus.missingFields.join(', ')}</span>
            </div>
          )}
          <p className="text-[13px] text-[#b4b4b4]">
            When connected, incoming WhatsApp messages, forwarded notices, and voice notes are verified and processed through the same SuniO action engine and logged in Activity.
          </p>
        </div>

        {waStatus && waStatus.recentEvents.length > 0 && (
          <div className="pt-2 border-t border-[#383838] space-y-2">
            <div className="text-[12px] uppercase tracking-[0.1em] text-[#b4b4b4]">
              Recent Webhook Events
            </div>
            <div className="divide-y divide-[#383838] bg-[#212121] rounded-lg border border-white/[0.06]">
              {waStatus.recentEvents.slice(0, 5).map((ev) => (
                <div key={ev.id} className="px-3 py-2 text-[12.5px] flex items-center justify-between gap-3">
                  <span className="text-white truncate">
                    {ev.raw_content || `[${ev.message_type}]`}
                  </span>
                  <span className="text-[#b4b4b4] shrink-0">
                    {ev.status} · {new Date(ev.created_at).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ElevenLabs Conversational AI Status */}
      <div className="bg-[#303030] border border-[#383838] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
            <AudioLines className="w-4 h-4 text-[#2F6BFF]" />
            ElevenLabs Conversational AI
          </div>
          <span
            className={`text-[12.5px] ${
              elevenLabsStatus?.configured ? 'text-emerald-400' : 'text-[#b4b4b4]'
            }`}
          >
            {elevenLabsStatus?.configured ? 'Ready' : 'Needs Configuration'}
          </span>
        </div>

        <div className="text-[13.5px] text-[#b4b4b4] space-y-2">
          <div>
            Active Voice ID:{' '}
            <code className="text-white bg-[#212121] px-2 py-0.5 rounded border border-[#383838]">
              {elevenLabsStatus?.voiceId || 'P1bg08DkjqiVEzOn76yG'}
            </code>
          </div>
          <div>
            Backend Session Endpoint:{' '}
            <code className="text-white bg-[#212121] px-2 py-0.5 rounded border border-[#383838]">
              /api/elevenlabs/session
            </code>
          </div>
          {elevenLabsStatus && !elevenLabsStatus.configured && (
            <div>
              Missing server environment variables:{' '}
              <span className="text-white">{elevenLabsStatus.missingFields.join(', ')}</span>
            </div>
          )}
          <p className="text-[13px] text-[#b4b4b4]">
            Powers the orb &ldquo;Speak with Agent&rdquo; two-way voice conversation mode using short-lived backend-signed WebSocket sessions. Your API key stays exclusively on the server.
          </p>
        </div>
      </div>

      {/* User-Specific Learning Memory */}
      <div className="bg-[#303030] border border-[#383838] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-[15px] font-medium text-white">
            <Brain className="w-4 h-4 text-[#2F6BFF]" />
            Learning Memory
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[12px] text-[#b4b4b4]">
              Profile scope: <span className="text-white">{memoryUserKey}</span> · {memoryItems.length} learned
            </span>
            {memoryItems.length > 0 && (
              <button
                type="button"
                disabled={memoryBusy}
                onClick={() => void handleClearMemory()}
                className="px-3 py-1.5 rounded-lg bg-[#212121] border border-[#383838] text-[12.5px] text-rose-300 hover:border-rose-400/60 transition-colors cursor-pointer disabled:opacity-50"
              >
                Clear All Memory
              </button>
            )}
          </div>
        </div>

        <p className="text-[13px] text-[#b4b4b4]">
          Stores confirmed phrases, personal shorthand, and corrections isolated to your profile so Sunio understands your wording faster over time without storing raw audio.
        </p>

        {memoryItems.length === 0 ? (
          <div className="bg-[#212121] border border-white/[0.06] rounded-xl px-4 py-5 text-[13px] text-[#8c8c8c]">
            No learned phrases yet. Confirmed commands and corrections will appear here automatically.
          </div>
        ) : (
          <div className="divide-y divide-[#383838] bg-[#212121] rounded-xl border border-white/[0.06] max-h-[380px] scroll-fade scrollbar-none overflow-y-auto">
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
                    <span className="text-[#8c8c8c]">-&gt;</span>
                    <span className="text-[#d6e4ff] break-words">{entry.normalized_meaning}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#b4b4b4]">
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
                  className="p-1.5 rounded-lg text-[#8c8c8c] hover:text-rose-300 hover:bg-white/[0.05] transition-colors shrink-0 cursor-pointer disabled:opacity-50"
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
