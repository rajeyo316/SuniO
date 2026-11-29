import { useCallback, useEffect, useState } from 'react';
import { api } from './lib/api';
import Aurora from './components/Aurora';
import { ExpensesView } from './components/ExpensesView';
import { GroceryView } from './components/GroceryView';
import { HelloLoader } from './components/HelloLoader';
import { HomeAssistant } from './components/HomeAssistant';
import { HomeView } from './components/HomeView';
import { InboxView } from './components/InboxView';
import { MoneyLentView } from './components/MoneyLentView';
import { RemindersView } from './components/RemindersView';
import { SettingsView } from './components/SettingsView';
import { ThoughtsView } from './components/ThoughtsView';
import { SunioLogo } from './components/SunioMotion';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { AppSidebar } from '@/components/app-sidebar';
import type {
  AppLanguage,
  Conversation,
  ConversationMessage,
  ExpenseRecord,
  GroceryRecord,
  InboxEventRecord,
  MoneyLentRecord,
  ReminderRecord,
  ThoughtRecord,
  UserProfile,
  WorkspaceSection,
} from './types';

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

const SECTION_TITLES: Record<WorkspaceSection, string> = {
  home: 'Home',
  conversation: 'Sunio Assistant',
  expenses: 'Expenses',
  reminders: 'Reminders',
  grocery: 'Grocery',
  money_lent: 'Money Lent',
  thoughts: 'Thoughts',
  inbox: 'Inbox',
  settings: 'Settings',
};

export default function App() {
  const [showHelloLoader, setShowHelloLoader] = useState(true);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('conversation');
  const [highlightId, setHighlightId] = useState<number | null>(null);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [language, setLanguage] = useState<AppLanguage>('English');
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);
  const [activeMessages, setActiveMessages] = useState<ConversationMessage[]>([]);

  const [expensesData, setExpensesData] = useState<{
    items: ExpenseRecord[];
    total: number;
    byCategory: Record<string, number>;
  }>({ items: [], total: 0, byCategory: {} });
  const [reminders, setReminders] = useState<ReminderRecord[]>([]);
  const [groceries, setGroceries] = useState<GroceryRecord[]>([]);
  const [moneyLentData, setMoneyLentData] = useState<{
    items: MoneyLentRecord[];
    pendingTotal: number;
    repaidTotal: number;
  }>({ items: [], pendingTotal: 0, repaidTotal: 0 });
  const [thoughts, setThoughts] = useState<ThoughtRecord[]>([]);
  const [inboxData, setInboxData] = useState<{
    items: InboxEventRecord[];
    unreadCount: number;
  }>({ items: [], unreadCount: 0 });

  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported'
  );
  const [pushSubscribed, setPushSubscribed] = useState(false);

  const refreshAllData = useCallback(async () => {
    const [prof, convs, exp, rem, groc, lent, th, inbox] = await Promise.all([
      api.getProfile(),
      api.listConversations(),
      api.listExpenses(),
      api.listReminders(),
      api.listGroceries(),
      api.listMoneyLent(),
      api.listThoughts(),
      api.listInbox(),
    ]);
    setProfile(prof);
    setLanguage(prof.language || 'English');
    setConversations(convs);
    setExpensesData(exp);
    setReminders(rem);
    setGroceries(groc);
    setMoneyLentData(lent);
    setThoughts(th);
    setInboxData(inbox);
  }, []);

  useEffect(() => {
    void refreshAllData().catch((err) => {
      console.error('Initial load error:', err);
    });
  }, [refreshAllData]);

  // Handle query navigation (?section=reminders&highlight=1) or SW postMessage clicks
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const sec = params.get('section') as WorkspaceSection | null;
    const hl = params.get('highlight');
    if (sec) {
      setActiveSection(sec);
      if (hl && Number.isFinite(Number(hl))) {
        setHighlightId(Number(hl));
      }
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
      const onMessage = (event: MessageEvent) => {
        const data = event.data as { type?: string; section?: WorkspaceSection; targetId?: number };
        if (data?.type === 'SUNIO_NAVIGATE' && data.section) {
          setActiveSection(data.section);
          setHighlightId(data.targetId ?? null);
        }
      };
      navigator.serviceWorker.addEventListener('message', onMessage);
      return () => {
        navigator.serviceWorker.removeEventListener('message', onMessage);
      };
    }
    return undefined;
  }, []);

  const enableWebPush = useCallback(async (): Promise<string | null> => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      throw new Error('Background Web Push is not supported in this browser.');
    }
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission !== 'granted') {
      throw new Error('Notification permission must be granted before subscribing.');
    }
    const status = await api.getNotificationStatus();
    if (!status.vapidConfigured || !status.vapidPublicKey) {
      throw new Error('Server push keys are not configured.');
    }

    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const expectedKey = urlBase64ToUint8Array(status.vapidPublicKey);

    let sub = await reg.pushManager.getSubscription();
    if (sub && sub.options?.applicationServerKey) {
      const existingKey = new Uint8Array(sub.options.applicationServerKey);
      const keyMismatch =
        existingKey.length !== expectedKey.length ||
        existingKey.some((byte, idx) => byte !== expectedKey[idx]);
      if (keyMismatch) {
        const oldEndpoint = sub.endpoint;
        await sub.unsubscribe().catch(() => {});
        await api.unsubscribePush(oldEndpoint).catch(() => {});
        sub = null;
      }
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: expectedKey.buffer as ArrayBuffer,
      });
    }
    await api.subscribePush(sub.toJSON());
    setPushSubscribed(true);
    return sub.endpoint;
  }, []);

  useEffect(() => {
    if (notificationPermission === 'granted') {
      void enableWebPush().catch(() => {});
    }
  }, [enableWebPush, notificationPermission]);

  const requestNotificationPermission = useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotificationPermission('unsupported');
      return;
    }
    const perm = await Notification.requestPermission();
    setNotificationPermission(perm);
    if (perm === 'granted') {
      await enableWebPush().catch(() => {});
    }
  }, [enableWebPush]);

  // Poll & stream due reminders for active browser desktop notification when permission granted
  const handleDeliveredDueReminders = useCallback(
    async (dueReminders: ReminderRecord[]) => {
      if (!dueReminders || dueReminders.length === 0) return;
      if (notificationPermission === 'granted') {
        const reg =
          'serviceWorker' in navigator
            ? await navigator.serviceWorker.getRegistration('/sw.js')
            : undefined;

        for (const rem of dueReminders) {
          try {
            if (!pushSubscribed) {
              if (reg) {
                await reg.showNotification('SuniO Reminder', {
                  body: rem.title,
                  tag: `sunio-reminder-${rem.id}`,
                  data: { section: 'reminders', targetId: rem.id },
                });
              } else {
                const notif = new Notification('SuniO Reminder', {
                  body: rem.title,
                  tag: `sunio-reminder-${rem.id}`,
                });
                notif.onclick = () => {
                  window.focus();
                  setActiveSection('reminders');
                  setHighlightId(rem.id);
                };
              }
            }
            await api.ackNotification({ reminderId: rem.id, delivered: true }).catch(() => {});
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'Browser notification failed.';
            await api
              .ackNotification({ reminderId: rem.id, delivered: false, error: msg })
              .catch(() => {});
          }
        }
      } else {
        const reason =
          notificationPermission === 'denied'
            ? 'Browser notifications blocked by user.'
            : notificationPermission === 'unsupported'
            ? 'Browser notifications unsupported.'
            : 'Browser notification permission not granted yet.';
        for (const rem of dueReminders) {
          await api
            .ackNotification({ reminderId: rem.id, delivered: false, error: reason })
            .catch(() => {});
        }
      }
      const [updatedRem, updatedInbox] = await Promise.all([
        api.listReminders(),
        api.listInbox(),
      ]);
      setReminders(updatedRem);
      setInboxData(updatedInbox);
    },
    [notificationPermission, pushSubscribed]
  );

  useEffect(() => {
    const checkDue = async () => {
      try {
        const { dueReminders } = await api.checkDueReminders();
        if (dueReminders.length > 0) {
          await handleDeliveredDueReminders(dueReminders);
        }
      } catch {
        // ignore transient polling failure
      }
    };

    void checkDue();
    const interval = setInterval(() => {
      void checkDue();
    }, 15000);

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connectEventsWs = () => {
      if (disposed || typeof window === 'undefined') return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/events`);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as {
            type?: string;
            reminders?: ReminderRecord[];
          };
          if (msg.type === 'reminder_due' && Array.isArray(msg.reminders)) {
            void handleDeliveredDueReminders(msg.reminders);
          }
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        if (!disposed) {
          reconnectTimer = setTimeout(connectEventsWs, 4000);
        }
      };
    };

    connectEventsWs();

    return () => {
      disposed = true;
      clearInterval(interval);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, [handleDeliveredDueReminders]);

  const handleSelectSection = (section: WorkspaceSection, targetHighlightId?: number) => {
    setActiveSection(section);
    setHighlightId(targetHighlightId ?? null);
  };

  const handleNewConversation = () => {
    setActiveConversationId(null);
    setActiveMessages([]);
    setActiveSection('conversation');
    setHighlightId(null);
  };

  const handleSelectConversation = async (id: number) => {
    setActiveConversationId(id);
    setActiveSection('conversation');
    setHighlightId(null);
    const res = await api.getConversation(id);
    setActiveMessages(res.messages);
  };

  const handleDeleteConversation = async (id: number) => {
    await api.deleteConversation(id);
    if (activeConversationId === id) {
      setActiveConversationId(null);
      setActiveMessages([]);
    }
    const convs = await api.listConversations();
    setConversations(convs);
  };

  const handleConversationUpdated = async (
    convId: number,
    newMessages?: ConversationMessage[],
    replaceFromMessageId?: number
  ) => {
    setActiveConversationId(convId);
    if (newMessages && newMessages.length > 0) {
      setActiveMessages((prev) => {
        const base =
          replaceFromMessageId !== undefined
            ? prev.filter((m) => m.id < replaceFromMessageId)
            : prev;
        return [...base, ...newMessages];
      });
      // Refresh conversation list silently in background without blocking the message reveal
      void api.listConversations().then(setConversations).catch(() => {});
      return;
    }

    const [convs, convData] = await Promise.all([
      api.listConversations(),
      api.getConversation(convId),
    ]);
    setConversations(convs);
    setActiveMessages(convData.messages);
  };

  const handleChangeLanguage = async (nextLang: AppLanguage) => {
    setLanguage(nextLang);
    const updated = await api.updateProfile({ language: nextLang });
    setProfile(updated);
  };

  const handleSaveProfile = async (payload: {
    name?: string;
    language?: AppLanguage;
    currency?: string;
    timezone?: string;
  }) => {
    const updated = await api.updateProfile(payload);
    setProfile(updated);
    setLanguage(updated.language);
  };

  return (
    <>
      {showHelloLoader && <HelloLoader onComplete={() => setShowHelloLoader(false)} />}
      <SidebarProvider>
        <AppSidebar
          activeSection={activeSection}
          onSelectSection={(sec) => handleSelectSection(sec)}
          onNewConversation={handleNewConversation}
          conversations={conversations}
          activeConversationId={activeConversationId}
          onSelectConversation={(id) => void handleSelectConversation(id)}
          onDeleteConversation={(id) => void handleDeleteConversation(id)}
          profile={profile}
          inboxUnreadCount={inboxData.unreadCount}
        />

        <SidebarInset>
          <header className="shrink-0 h-12 md:h-11 px-3 sm:px-5 border-b border-[#121215]/75 bg-[#000000]/80 backdrop-blur-md flex items-center justify-between gap-4 z-20">
            <div className="flex items-center gap-2.5 min-w-0">
              <SidebarTrigger className="-ml-1" />
              <span
                className="hidden md:inline-block h-4 w-px bg-[#121215]"
                aria-hidden="true"
              />
              <span className="text-[12.5px] font-medium text-[#686c76] truncate">
                {SECTION_TITLES[activeSection]}
              </span>
            </div>

            <button
              type="button"
              onClick={handleNewConversation}
              className="md:hidden cursor-pointer flex items-center"
              aria-label="Sunio New Conversation"
            >
              <SunioLogo compact />
            </button>
          </header>

          <div className="relative flex-1 min-h-0 overflow-hidden">
            {activeSection !== 'settings' && (
              <div aria-hidden="true" className="aurora-workspace-layer">
                <Aurora
                  colorStops={['#1e40af', '#296cff', '#5A4CF5', '#38bdf8']}
                  amplitude={0.85}
                  blend={0.55}
                  height={0.48}
                  speed={0.7}
                  glow={0.55}
                  scale={1.05}
                  brightness={0.9}
                  layers={2}
                  direction="top"
                  opacity={0.45}
                  mouseInteraction
                  intro
                  lightMode={false}
                  dpr={1.25}
                />
              </div>
            )}

            <div className="absolute inset-0 z-10 overflow-y-auto scroll-fade scrollbar-none">
              {activeSection === 'home' && (
          <HomeView
            profile={profile}
            language={language}
            expenses={expensesData.items}
            reminders={reminders}
            groceries={groceries}
            moneyLentPendingTotal={moneyLentData.pendingTotal}
            moneyLentItems={moneyLentData.items}
            thoughts={thoughts}
            inboxItems={inboxData.items}
            inboxUnreadCount={inboxData.unreadCount}
            onNavigateSection={handleSelectSection}
          />
        )}

        {activeSection === 'conversation' && (
          <HomeAssistant
            profile={profile}
            language={language}
            conversationId={activeConversationId}
            messages={activeMessages}
            notificationPermission={notificationPermission}
            onRequestNotificationPermission={requestNotificationPermission}
            onConversationUpdated={handleConversationUpdated}
            onNavigateSection={handleSelectSection}
            onDataMutated={refreshAllData}
          />
        )}

        {activeSection === 'expenses' && (
          <ExpensesView
            items={expensesData.items}
            total={expensesData.total}
            byCategory={expensesData.byCategory}
            defaultCurrency={profile?.currency || 'INR'}
            highlightId={highlightId}
            onUpdated={setExpensesData}
          />
        )}

        {activeSection === 'reminders' && (
          <RemindersView
            items={reminders}
            highlightId={highlightId}
            notificationPermission={notificationPermission}
            onRequestNotificationPermission={requestNotificationPermission}
            onUpdated={setReminders}
          />
        )}

        {activeSection === 'grocery' && (
          <GroceryView
            items={groceries}
            highlightId={highlightId}
            onUpdated={setGroceries}
          />
        )}

        {activeSection === 'money_lent' && (
          <MoneyLentView
            items={moneyLentData.items}
            pendingTotal={moneyLentData.pendingTotal}
            repaidTotal={moneyLentData.repaidTotal}
            defaultCurrency={profile?.currency || 'INR'}
            highlightId={highlightId}
            onUpdated={setMoneyLentData}
          />
        )}

        {activeSection === 'thoughts' && (
          <ThoughtsView
            items={thoughts}
            highlightId={highlightId}
            onUpdated={setThoughts}
          />
        )}

        {activeSection === 'inbox' && (
          <InboxView
            items={inboxData.items}
            unreadCount={inboxData.unreadCount}
            onMarkRead={async (id) => {
              const next = await api.markInboxRead(id);
              setInboxData(next);
            }}
            onMarkAllRead={async () => {
              const next = await api.markAllInboxRead();
              setInboxData(next);
            }}
            onNavigateSection={handleSelectSection}
          />
        )}

        {activeSection === 'settings' && (
          <SettingsView
            profile={profile}
            onSaveProfile={handleSaveProfile}
            onChangeLanguage={handleChangeLanguage}
            notificationPermission={notificationPermission}
            onRequestNotificationPermission={requestNotificationPermission}
            pushSubscribed={pushSubscribed}
            onEnableWebPush={enableWebPush}
          />
        )}

            </div>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </>
  );
}
