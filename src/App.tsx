import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, Paperclip } from 'lucide-react';
import { api, type HealthResponse } from './lib/api';
import {
  DEFAULT_UPLOAD_LIMITS,
  validateClientFilesForUpload,
} from './lib/fileUploadValidation';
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
import { SunioLogo } from './components/SunioMotion';
import { ThoughtsView } from './components/ThoughtsView';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { toast, Toaster } from '@/components/ui/toast';
import { AppSidebar } from '@/components/app-sidebar';
import type {
  AppLanguage,
  BackgroundJobRecord,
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
  WorkspaceUpdates,
} from './types';

const NOTIFIED_JOBS_STORAGE_KEY = 'sunio_notified_jobs_v1';

function readNotifiedJobIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(NOTIFIED_JOBS_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? new Set(arr.filter((v): v is string => typeof v === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeNotifiedJobIds(ids: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = [...ids].slice(-60);
    window.localStorage.setItem(NOTIFIED_JOBS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

function mergeJobsList(prev: BackgroundJobRecord[], incoming: BackgroundJobRecord[]): BackgroundJobRecord[] {
  const map = new Map<string, BackgroundJobRecord>();
  for (const j of prev) map.set(j.id, j);
  for (const j of incoming) map.set(j.id, j);
  return [...map.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, 40);
}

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

export default function App() {
  const [healthInfo, setHealthInfo] = useState<HealthResponse | null>(null);
  const [dismissedPersistenceWarn, setDismissedPersistenceWarn] = useState(false);
  const [showHelloLoader, setShowHelloLoader] = useState(true);
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('conversation');
  const [highlightId, setHighlightId] = useState<number | null>(null);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [language, setLanguage] = useState<AppLanguage>('English');
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);
  const [activeMessages, setActiveMessages] = useState<ConversationMessage[]>([]);
  const [backgroundJobs, setBackgroundJobs] = useState<BackgroundJobRecord[]>([]);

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
  const [sectionLoading, setSectionLoading] = useState<
    Partial<Record<'expenses' | 'reminders' | 'grocery' | 'money_lent' | 'thoughts' | 'inbox', boolean>>
  >({});
  const [sectionErrors, setSectionErrors] = useState<
    Partial<Record<'expenses' | 'reminders' | 'grocery' | 'money_lent' | 'thoughts' | 'inbox', string | null>>
  >({});

  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | 'unsupported'
  >(() =>
    typeof window !== 'undefined' && 'Notification' in window
      ? Notification.permission
      : 'unsupported'
  );
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [uploadLimits, setUploadLimits] = useState<{ maxFileSizeBytes: number; maxFiles: number }>(
    DEFAULT_UPLOAD_LIMITS
  );
  const [isGlobalDraggingFiles, setIsGlobalDraggingFiles] = useState(false);
  const [pendingDroppedBatch, setPendingDroppedBatch] = useState<{
    id: string;
    files: File[];
  } | null>(null);
  const globalDragCounterRef = useRef(0);

  const activeConversationIdRef = useRef<number | null>(activeConversationId);
  const activeSectionRef = useRef<WorkspaceSection>(activeSection);
  const notifiedJobsRef = useRef<Set<string>>(readNotifiedJobIds());
  const notificationPermissionRef = useRef(notificationPermission);
  const pushSubscribedRef = useRef(pushSubscribed);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    activeSectionRef.current = activeSection;
  }, [activeSection]);

  useEffect(() => {
    notificationPermissionRef.current = notificationPermission;
  }, [notificationPermission]);

  useEffect(() => {
    pushSubscribedRef.current = pushSubscribed;
  }, [pushSubscribed]);

  const applyWorkspaceUpdates = useCallback((updates?: WorkspaceUpdates) => {
    if (!updates) return;
    if (updates.expenses) {
      setExpensesData(updates.expenses);
      setSectionErrors((prev) => ({ ...prev, expenses: null }));
    }
    if (updates.reminders) {
      setReminders(updates.reminders);
      setSectionErrors((prev) => ({ ...prev, reminders: null }));
    }
    if (updates.groceries) {
      setGroceries(updates.groceries);
      setSectionErrors((prev) => ({ ...prev, grocery: null }));
    }
    if (updates.moneyLent) {
      setMoneyLentData(updates.moneyLent);
      setSectionErrors((prev) => ({ ...prev, money_lent: null }));
    }
    if (updates.thoughts) {
      setThoughts(updates.thoughts);
      setSectionErrors((prev) => ({ ...prev, thoughts: null }));
    }
  }, []);

  const refreshAllData = useCallback(async (): Promise<WorkspaceUpdates> => {
    setSectionLoading({
      expenses: true,
      reminders: true,
      grocery: true,
      money_lent: true,
      thoughts: true,
      inbox: true,
    });
    setSectionErrors({});

    const results = await Promise.allSettled([
      api.getProfile(),
      api.listConversations(),
      api.listExpenses(),
      api.listReminders(),
      api.listGroceries(),
      api.listMoneyLent(),
      api.listThoughts(),
      api.listInbox(),
    ]);

    const [profRes, convsRes, expRes, remRes, grocRes, lentRes, thRes, inboxRes] = results;
    let firstError: Error | null = null;
    const captureErr = (reason: unknown, fallback: string) => {
      const msg = reason instanceof Error ? reason.message : fallback;
      if (!firstError) firstError = new Error(msg);
      return msg;
    };

    if (profRes.status === 'fulfilled') {
      setProfile(profRes.value);
      setLanguage(profRes.value.language || 'English');
    } else {
      captureErr(profRes.reason, 'Failed to load profile.');
    }
    if (convsRes.status === 'fulfilled') {
      setConversations(convsRes.value);
    } else {
      captureErr(convsRes.reason, 'Failed to load conversations.');
    }

    const nextErrors: Partial<
      Record<'expenses' | 'reminders' | 'grocery' | 'money_lent' | 'thoughts' | 'inbox', string | null>
    > = {};
    const fetchedUpdates: WorkspaceUpdates = {};

    if (expRes.status === 'fulfilled') {
      setExpensesData(expRes.value);
      fetchedUpdates.expenses = expRes.value;
    } else {
      nextErrors.expenses = captureErr(expRes.reason, 'Failed to load expenses.');
    }
    if (remRes.status === 'fulfilled') {
      setReminders(remRes.value);
      fetchedUpdates.reminders = remRes.value;
    } else {
      nextErrors.reminders = captureErr(remRes.reason, 'Failed to load reminders.');
    }
    if (grocRes.status === 'fulfilled') {
      setGroceries(grocRes.value);
      fetchedUpdates.groceries = grocRes.value;
    } else {
      nextErrors.grocery = captureErr(grocRes.reason, 'Failed to load grocery list.');
    }
    if (lentRes.status === 'fulfilled') {
      setMoneyLentData(lentRes.value);
      fetchedUpdates.moneyLent = lentRes.value;
    } else {
      nextErrors.money_lent = captureErr(lentRes.reason, 'Failed to load money lent.');
    }
    if (thRes.status === 'fulfilled') {
      setThoughts(thRes.value);
      fetchedUpdates.thoughts = thRes.value;
    } else {
      nextErrors.thoughts = captureErr(thRes.reason, 'Failed to load thoughts.');
    }
    if (inboxRes.status === 'fulfilled') {
      setInboxData(inboxRes.value);
    } else {
      nextErrors.inbox = captureErr(inboxRes.reason, 'Failed to load inbox.');
    }

    setSectionErrors(nextErrors);
    setSectionLoading({});

    const allCoreFailed =
      expRes.status === 'rejected' &&
      remRes.status === 'rejected' &&
      grocRes.status === 'rejected' &&
      lentRes.status === 'rejected' &&
      thRes.status === 'rejected';
    if (allCoreFailed && firstError) {
      throw firstError;
    }

    return fetchedUpdates;
  }, []);

  const refreshSectionData = useCallback(
    async (section: WorkspaceSection) => {
      if (section === 'home') {
        await refreshAllData();
        return;
      }
      if (
        section !== 'expenses' &&
        section !== 'reminders' &&
        section !== 'grocery' &&
        section !== 'money_lent' &&
        section !== 'thoughts' &&
        section !== 'inbox'
      ) {
        return;
      }

      setSectionLoading((prev) => ({ ...prev, [section]: true }));
      setSectionErrors((prev) => ({ ...prev, [section]: null }));
      try {
        if (section === 'expenses') {
          const data = await api.listExpenses();
          setExpensesData(data);
        } else if (section === 'reminders') {
          const data = await api.listReminders();
          setReminders(data);
        } else if (section === 'grocery') {
          const data = await api.listGroceries();
          setGroceries(data);
        } else if (section === 'money_lent') {
          const data = await api.listMoneyLent();
          setMoneyLentData(data);
        } else if (section === 'thoughts') {
          const data = await api.listThoughts();
          setThoughts(data);
        } else if (section === 'inbox') {
          const data = await api.listInbox();
          setInboxData(data);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : `Failed to load ${section}.`;
        setSectionErrors((prev) => ({ ...prev, [section]: msg }));
      } finally {
        setSectionLoading((prev) => ({ ...prev, [section]: false }));
      }
    },
    [refreshAllData]
  );

  const refreshExpenses = useCallback(() => refreshSectionData('expenses'), [refreshSectionData]);
  const refreshReminders = useCallback(() => refreshSectionData('reminders'), [refreshSectionData]);

  const handleSelectConversation = useCallback(async (id: number) => {
    setActiveConversationId(id);
    setActiveSection('conversation');
    setHighlightId(null);
    const res = await api.getConversation(id);
    setActiveMessages(res.messages);
  }, []);

  const handleSelectSection = useCallback(
    (section: WorkspaceSection, targetHighlightId?: number) => {
      if (section === 'conversation' && targetHighlightId) {
        void handleSelectConversation(targetHighlightId);
        return;
      }
      const alreadyActive = activeSectionRef.current === section;
      setActiveSection(section);
      setHighlightId(targetHighlightId ?? null);
      if (alreadyActive || (section !== 'expenses' && section !== 'reminders')) {
        void refreshSectionData(section);
      }
    },
    [handleSelectConversation, refreshSectionData]
  );

  const processObservedJobs = useCallback(
    async (incomingJobs: BackgroundJobRecord[], isInitialHydration = false) => {
      if (incomingJobs.length === 0) return;
      setBackgroundJobs((prev) => mergeJobsList(prev, incomingJobs));

      let shouldRefreshConv = false;
      let shouldRefreshInbox = false;
      const convsToRefresh = new Set<number>();

      for (const job of incomingJobs) {
        const isTerminal = job.status === 'completed' || job.status === 'failed';
        if (!isTerminal) continue;

        const alreadyNotified = notifiedJobsRef.current.has(job.id);
        if (isInitialHydration) {
          // On initial reload, avoid replaying old notifications, but still notify jobs completed in the last 3 minutes if never notified
          const completedAgeMs = job.completed_at
            ? Date.now() - Date.parse(job.completed_at)
            : Number.POSITIVE_INFINITY;
          if (alreadyNotified || !Number.isFinite(completedAgeMs) || completedAgeMs > 3 * 60 * 1000) {
            notifiedJobsRef.current.add(job.id);
            continue;
          }
        }

        if (alreadyNotified) continue;
        notifiedJobsRef.current.add(job.id);
        writeNotifiedJobIds(notifiedJobsRef.current);

        shouldRefreshConv = true;
        shouldRefreshInbox = true;
        if (job.conversation_id) {
          convsToRefresh.add(job.conversation_id);
        }

        const fileNames = job.files.map((f) => f.name).join(', ') || 'Document';
        const isFailed = job.status === 'failed';
        const toastTitle = isFailed
          ? `Could not finish ${fileNames}`
          : job.pending_count > 0
          ? `Ready to review (${job.pending_count})`
          : `Finished reading ${fileNames}`;
        const toastDesc = isFailed
          ? job.error || job.result_summary || 'Document analysis failed.'
          : job.pending_count > 0
          ? `${fileNames} — tap Open to Confirm & Save.`
          : job.result_summary || `${fileNames} finished processing.`;

        const toastId = toast.add({
          category: 'Documents',
          title: toastTitle,
          description: toastDesc,
          ...(job.conversation_id
            ? {
                actionProps: {
                  children: 'Open',
                  onClick() {
                    toast.close(toastId);
                    handleSelectSection('conversation', job.conversation_id ?? undefined);
                  },
                },
              }
            : {}),
        });

        // Browser notification fallback when permission is granted and Web Push isn't subscribed
        if (
          notificationPermissionRef.current === 'granted' &&
          !pushSubscribedRef.current &&
          typeof document !== 'undefined' &&
          (document.hidden || activeSectionRef.current !== 'conversation')
        ) {
          try {
            const reg =
              'serviceWorker' in navigator
                ? await navigator.serviceWorker.getRegistration('/sw.js')
                : undefined;
            if (reg) {
              await reg.showNotification(toastTitle, {
                body: toastDesc,
                tag: `sunio-job-${job.id}`,
                data: {
                  section: job.conversation_id ? 'conversation' : 'inbox',
                  targetId: job.conversation_id ?? null,
                },
              });
            } else {
              const notif = new Notification(toastTitle, {
                body: toastDesc,
                tag: `sunio-job-${job.id}`,
              });
              notif.onclick = () => {
                window.focus();
                if (job.conversation_id) {
                  handleSelectSection('conversation', job.conversation_id);
                }
              };
            }
          } catch {
            // ignore notification errors
          }
        }
      }

      if (shouldRefreshConv) {
        void api.listConversations().then(setConversations).catch(() => {});
      }
      if (shouldRefreshInbox) {
        void api.listInbox().then(setInboxData).catch(() => {});
      }
      const activeConv = activeConversationIdRef.current;
      if (activeConv && convsToRefresh.has(activeConv)) {
        void api
          .getConversation(activeConv)
          .then((res) => {
            if (activeConversationIdRef.current === activeConv) {
              setActiveMessages(res.messages);
            }
          })
          .catch(() => {});
      }
    },
    [handleSelectSection]
  );

  useEffect(() => {
    void refreshAllData().catch((err) => {
      console.error('Initial load error:', err);
    });
    void api
      .listJobs(40)
      .then((res) => void processObservedJobs(res.jobs, true))
      .catch(() => {});
    void api
      .getUploadConfig()
      .then((cfg) => {
        setUploadLimits({
          maxFileSizeBytes: cfg.maxFileSizeBytes,
          maxFiles: cfg.maxFiles,
        });
      })
      .catch(() => {});
  }, [processObservedJobs, refreshAllData]);

  // Global window-level drag-and-drop file interception across all views
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const isFileDrag = (e: DragEvent): boolean =>
      Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));

    const resetDragState = () => {
      globalDragCounterRef.current = 0;
      setIsGlobalDraggingFiles(false);
    };

    const onDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      globalDragCounterRef.current += 1;
      setIsGlobalDraggingFiles(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
      if (!isGlobalDraggingFiles) {
        setIsGlobalDraggingFiles(true);
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      globalDragCounterRef.current = Math.max(0, globalDragCounterRef.current - 1);
      if (globalDragCounterRef.current === 0 || (e.clientX === 0 && e.clientY === 0)) {
        resetDragState();
      }
    };

    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer?.files?.length && !isFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      resetDragState();

      const droppedFiles = Array.from(e.dataTransfer?.files || []);
      if (droppedFiles.length === 0) return;

      const validation = validateClientFilesForUpload(droppedFiles, uploadLimits);
      if (validation.validFiles.length === 0) {
        toast.add({
          category: 'Documents',
          title: 'Unsupported or invalid file',
          description:
            validation.firstError ||
            'Please drop JPG, JPEG, PNG, WEBP images or PDF documents.',
        });
        if (activeSectionRef.current !== 'conversation') {
          return;
        }
      }

      const batchId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `drop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      setActiveSection('conversation');
      setHighlightId(null);
      setPendingDroppedBatch({
        id: batchId,
        files: droppedFiles,
      });
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    window.addEventListener('dragend', resetDragState);
    window.addEventListener('blur', resetDragState);

    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('dragend', resetDragState);
      window.removeEventListener('blur', resetDragState);
    };
  }, [isGlobalDraggingFiles, uploadLimits]);

  // Handle query navigation (?section=reminders&highlight=1) or SW postMessage clicks
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const sec = params.get('section') as WorkspaceSection | null;
    const hl = params.get('highlight');
    if (sec) {
      const targetId = hl && Number.isFinite(Number(hl)) ? Number(hl) : undefined;
      handleSelectSection(sec, targetId);
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
      const onMessage = (event: MessageEvent) => {
        const data = event.data as { type?: string; section?: WorkspaceSection; targetId?: number };
        if (data?.type === 'SUNIO_NAVIGATE' && data.section) {
          handleSelectSection(data.section, data.targetId ?? undefined);
        }
      };
      navigator.serviceWorker.addEventListener('message', onMessage);
      return () => {
        navigator.serviceWorker.removeEventListener('message', onMessage);
      };
    }
    return undefined;
  }, [handleSelectSection]);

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

  // Backup polling for active background jobs so even if WebSocket reconnects mid-task, status recovers immediately
  const hasActiveBackgroundJob = backgroundJobs.some(
    (j) => j.status !== 'completed' && j.status !== 'failed'
  );

  useEffect(() => {
    if (!hasActiveBackgroundJob) return;
    const timer = setInterval(() => {
      void api
        .listJobs(20)
        .then((res) => void processObservedJobs(res.jobs, false))
        .catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [hasActiveBackgroundJob, processObservedJobs]);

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
    let consecutiveFailures = 0;

    const connectEventsWs = () => {
      if (disposed || typeof window === 'undefined') return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws/events`);
      ws.onopen = () => {
        consecutiveFailures = 0;
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data as string) as {
            type?: string;
            reminders?: ReminderRecord[];
            job?: BackgroundJobRecord;
          };
          if (msg.type === 'reminder_due' && Array.isArray(msg.reminders)) {
            void handleDeliveredDueReminders(msg.reminders);
          } else if (msg.type === 'job_update' && msg.job) {
            void processObservedJobs([msg.job], false);
          } else if (msg.type === 'inbox_update') {
            void api.listInbox().then(setInboxData).catch(() => {});
          }
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        if (!disposed) {
          consecutiveFailures += 1;
          if (consecutiveFailures <= 2) {
            reconnectTimer = setTimeout(connectEventsWs, 3000);
          }
        }
      };
    };

    void api
      .getHealth()
      .then((health) => {
        if (!disposed) {
          setHealthInfo(health);
          if (health.websocketSupported) {
            connectEventsWs();
          }
        }
      })
      .catch(() => {
        if (!disposed) {
          connectEventsWs();
        }
      });

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        void api
          .listJobs(20)
          .then((res) => void processObservedJobs(res.jobs, false))
          .catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      disposed = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };
  }, [handleDeliveredDueReminders, processObservedJobs]);

  const handleNewConversation = () => {
    setActiveConversationId(null);
    setActiveMessages([]);
    setActiveSection('conversation');
    setHighlightId(null);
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
    replaceFromMessageId?: number,
    patchMessage?: {
      matchId: number;
      patch: Partial<ConversationMessage>;
    }
  ) => {
    setActiveConversationId(convId);
    if (newMessages && newMessages.length > 0) {
      setActiveMessages((prev) => {
        const base =
          replaceFromMessageId !== undefined
            ? prev.filter((m) => m.id < replaceFromMessageId)
            : prev;
        const incomingById = new Map(newMessages.map((m) => [m.id, m]));
        const merged = base.map((m) => incomingById.get(m.id) ?? m);
        const existingIds = new Set(merged.map((m) => m.id));
        for (const nm of newMessages) {
          if (!existingIds.has(nm.id)) {
            merged.push(nm);
          }
        }
        return merged;
      });
      // Refresh conversation list silently in background without blocking the message reveal
      void api
        .listConversations()
        .then((convs) => {
          if (convs.length > 0) setConversations(convs);
        })
        .catch(() => {});
      return;
    }

    const [convs, convData] = await Promise.all([
      api.listConversations(),
      api.getConversation(convId),
    ]);
    if (convs.length > 0) {
      setConversations(convs);
    }
    if (convData.messages.length === 0) {
      if (patchMessage) {
        setActiveMessages((prev) =>
          prev.map((m) => (m.id === patchMessage.matchId ? { ...m, ...patchMessage.patch } : m))
        );
        return;
      }
      throw new Error('Saved conversation could not be verified in the database.');
    }
    setActiveMessages(
      patchMessage
        ? convData.messages.map((m) =>
            m.id === patchMessage.matchId ||
            (patchMessage.patch.id !== undefined && m.id === patchMessage.patch.id)
              ? { ...m, ...patchMessage.patch }
              : m
          )
        : convData.messages
    );
  };

  const handleJobCreated = useCallback(
    async (job: BackgroundJobRecord, inlineMessages?: ConversationMessage[]) => {
      setBackgroundJobs((prev) => mergeJobsList(prev, [job]));
      if (job.conversation_id) {
        if (inlineMessages && inlineMessages.length > 0) {
          setActiveConversationId(job.conversation_id);
          setActiveMessages(inlineMessages);
          void api
            .listConversations()
            .then((convs) => {
              if (convs.length > 0) setConversations(convs);
            })
            .catch(() => {});
        } else {
          await handleConversationUpdated(job.conversation_id);
        }
      }
      if (job.status === 'completed' || job.status === 'failed') {
        await processObservedJobs([job], false);
        if (job.status === 'completed') {
          void refreshAllData().catch(() => {});
        }
      }
    },
    [processObservedJobs, refreshAllData]
  );

  const handleChangeLanguage = async (nextLang: AppLanguage) => {
    setLanguage(nextLang);
    const updated = await api.updateProfile({ language: nextLang });
    setProfile(updated);
  };

  const handleDroppedBatchConsumed = useCallback((batchId: string) => {
    setPendingDroppedBatch((curr) => (curr && curr.id === batchId ? null : curr));
  }, []);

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
          {/* In-flow Mobile Top Navigation Bar (prevents floating trigger overlap) */}
          <header className="md:hidden shrink-0 z-30 flex items-center justify-between gap-2 px-3 min-h-[52px] pt-[env(safe-area-inset-top)] bg-[#000000]/85 backdrop-blur-md border-b border-white/[0.06]">
            <SidebarTrigger className="w-10 h-10 border border-white/[0.1] bg-[#050507]" />
            <button
              type="button"
              onClick={handleNewConversation}
              aria-label="Go to Sunio conversation"
              className="inline-flex items-center justify-center py-1 px-2 rounded-lg active:opacity-80 cursor-pointer"
            >
              <SunioLogo className="h-[19px]" />
            </button>
            <button
              type="button"
              onClick={handleNewConversation}
              aria-label="New conversation"
              title="New conversation"
              className="w-10 h-10 rounded-lg inline-flex items-center justify-center text-[#9ea3b0] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <MessageSquarePlus className="w-[18px] h-[18px]" />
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
              {healthInfo?.persistenceWarning && !dismissedPersistenceWarn && (
                <div className="mx-auto max-w-[760px] px-3 sm:px-4 pt-3">
                  <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 sm:px-4 py-2.5 text-[12.5px] text-amber-200 flex flex-wrap items-center justify-between gap-2.5">
                    <span className="min-w-0 flex-1">{healthInfo.persistenceWarning}</span>
                    <button
                      type="button"
                      onClick={() => setDismissedPersistenceWarn(true)}
                      className="text-amber-200/80 hover:text-white text-[12px] px-2 py-1 rounded-md shrink-0 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}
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
                  backgroundJobs={backgroundJobs}
                  onJobCreated={handleJobCreated}
                  pendingDroppedBatch={pendingDroppedBatch}
                  onDroppedBatchConsumed={handleDroppedBatchConsumed}
                  notificationPermission={notificationPermission}
                  onRequestNotificationPermission={requestNotificationPermission}
                  websocketSupported={healthInfo?.websocketSupported ?? true}
                  onConversationUpdated={handleConversationUpdated}
                  onNavigateSection={handleSelectSection}
                  onDataMutated={refreshAllData}
                  onWorkspaceUpdates={applyWorkspaceUpdates}
                />
              )}

              {activeSection === 'expenses' && (
                <ExpensesView
                  items={expensesData.items}
                  total={expensesData.total}
                  byCategory={expensesData.byCategory}
                  defaultCurrency={profile?.currency || 'INR'}
                  highlightId={highlightId}
                  isLoading={Boolean(sectionLoading.expenses)}
                  loadError={sectionErrors.expenses ?? null}
                  onRefresh={refreshExpenses}
                  onUpdated={setExpensesData}
                />
              )}

              {activeSection === 'reminders' && (
                <RemindersView
                  items={reminders}
                  highlightId={highlightId}
                  notificationPermission={notificationPermission}
                  onRequestNotificationPermission={requestNotificationPermission}
                  isLoading={Boolean(sectionLoading.reminders)}
                  loadError={sectionErrors.reminders ?? null}
                  onRefresh={refreshReminders}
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
                  healthInfo={healthInfo}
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
      <Toaster />
      {isGlobalDraggingFiles && (
        <div
          aria-live="polite"
          className="fixed inset-2 sm:inset-4 z-[100] px-4 text-center rounded-2xl bg-[#030304]/92 backdrop-blur-md border-2 border-dashed border-[#2F6BFF]/80 flex flex-col items-center justify-center gap-3 pointer-events-none shadow-[0_24px_80px_rgba(0,0,0,0.85)]"
        >
          <div className="w-12 h-12 rounded-full bg-[#2F6BFF]/15 border border-[#2F6BFF]/45 flex items-center justify-center text-[#87CEFA]">
            <Paperclip className="w-5 h-5" />
          </div>
          <p className="text-[15px] font-medium text-white">
            Drop images or PDFs anywhere to analyze
          </p>
          <p className="text-[12.5px] text-[#9ea3b0]">
            Supports JPG, JPEG, PNG, WEBP, and PDF up to{' '}
            {Math.max(1, Math.round((uploadLimits.maxFileSizeBytes || 10 * 1024 * 1024) / (1024 * 1024)))} MB
          </p>
        </div>
      )}
    </>
  );
}
