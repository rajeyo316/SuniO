import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Bell, Check, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import type { NotificationStatusInfo, ReminderRecord } from '../types';
import { MagneticButton, SplitHeading } from './SunioMotion';

interface RemindersViewProps {
  items: ReminderRecord[];
  highlightId?: number | null;
  notificationPermission: NotificationPermission | 'unsupported';
  onRequestNotificationPermission: () => Promise<void>;
  isLoading?: boolean;
  loadError?: string | null;
  onRefresh?: () => Promise<void>;
  onUpdated: (items: ReminderRecord[]) => void;
}

type ReminderTab = 'upcoming' | 'overdue' | 'completed';

export function RemindersView({
  items,
  highlightId,
  notificationPermission,
  onRequestNotificationPermission,
  isLoading = false,
  loadError = null,
  onRefresh,
  onUpdated,
}: RemindersViewProps) {
  const [tab, setTab] = useState<ReminderTab>('upcoming');
  const [showAdd, setShowAdd] = useState(false);
  const [title, setTitle] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notifInfo, setNotifInfo] = useState<NotificationStatusInfo | null>(null);
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    if (onRefreshRef.current) {
      void onRefreshRef.current();
    }
  }, []);

  const nowMs = Date.now();

  const { upcoming, overdue, completed } = useMemo(() => {
    const up: ReminderRecord[] = [];
    const ov: ReminderRecord[] = [];
    const comp: ReminderRecord[] = [];
    for (const r of items) {
      if (r.status === 'completed') {
        comp.push(r);
      } else if (Date.parse(r.due_at) < nowMs) {
        ov.push(r);
      } else {
        up.push(r);
      }
    }
    return { upcoming: up, overdue: ov, completed: comp };
  }, [items, nowMs]);

  useEffect(() => {
    void api.getNotificationStatus().then(setNotifInfo).catch(() => {});
  }, [items]);

  useEffect(() => {
    if (!highlightId) return;
    const match = items.find((r) => r.id === highlightId);
    if (!match) return;
    if (match.status === 'completed') {
      setTab('completed');
    } else if (Date.parse(match.due_at) < Date.now()) {
      setTab('overdue');
    } else {
      setTab('upcoming');
    }
    setTimeout(() => {
      rowRefs.current[highlightId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, [highlightId, items]);

  const deliveryByReminderId = useMemo(() => {
    const map = new Map<number, NotificationStatusInfo['recentDeliveries'][number]>();
    if (!notifInfo) return map;
    for (const d of notifInfo.recentDeliveries) {
      if (!map.has(d.reminder_id)) {
        map.set(d.reminder_id, d);
      }
    }
    return map;
  }, [notifInfo]);

  const activeList = tab === 'upcoming' ? upcoming : tab === 'overdue' ? overdue : completed;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !dueAt) return;
    setSubmitting(true);
    setActionError(null);
    try {
      const updated = await api.addReminder({ title: title.trim(), due_at: dueAt });
      onUpdated(updated);
      setTitle('');
      setDueAt('');
      setShowAdd(false);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Unable to save reminder.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (r: ReminderRecord) => {
    setActionError(null);
    try {
      const nextStatus = r.status === 'completed' ? 'upcoming' : 'completed';
      const updated = await api.updateReminder(r.id, { status: nextStatus });
      onUpdated(updated);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Unable to update reminder.');
    }
  };

  const handleDelete = async (id: number) => {
    setActionError(null);
    try {
      const updated = await api.deleteReminder(id);
      onUpdated(updated);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete reminder.');
    }
  };

  return (
    <div className="max-w-[960px] mx-auto px-3.5 sm:px-8 py-5 sm:py-8 space-y-6 sm:space-y-7">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#121215] pb-5 sm:pb-6">
        <div>
          <p className="text-[12px] uppercase tracking-[0.12em] text-[#686c76] mb-1.5 sm:mb-2">
            Schedule &amp; Alerts
          </p>
          <SplitHeading revealKey="reminders" className="text-[32px] sm:text-[46px] leading-[0.95] text-white">
            REMINDERS
          </SplitHeading>
        </div>

        <MagneticButton type="button" onClick={() => setShowAdd((v) => !v)} className="self-start sm:self-auto min-h-[42px]">
          <Plus className="w-4 h-4" />
          New Reminder
        </MagneticButton>
      </div>

      {/* Real Browser Notification Permission Banner (only when not granted) */}
      {notificationPermission !== 'granted' && (
        <div className="bg-[#030304] border border-[#2F6BFF]/35 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-[13.5px] text-[#686c76]">
            <Bell className="w-4 h-4 text-[#2F6BFF] shrink-0" />
            <span>
              {notificationPermission === 'unsupported'
                ? 'This browser does not support desktop Notifications.'
                : notificationPermission === 'denied'
                ? 'Laptop notifications are blocked in your browser settings.'
                : 'Enable laptop notifications to receive alerts when reminders become due.'}
            </span>
          </div>
          {notificationPermission === 'default' && (
            <button
              type="button"
              onClick={() => void onRequestNotificationPermission()}
              className="px-3.5 py-1.5 rounded-lg bg-[#2F6BFF] text-white text-[13px] font-medium hover:bg-[#5A4CF5] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Enable Notifications
            </button>
          )}
        </div>
      )}

      {/* Manual Add Form */}
      {showAdd && (
        <form
          onSubmit={(e) => void handleAdd(e)}
          className="bg-[#030304] border border-[#121215] rounded-xl p-3.5 sm:p-4 grid grid-cols-1 sm:grid-cols-3 gap-3"
        >
          <input
            type="text"
            placeholder="Reminder task"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            className="sm:col-span-2 bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
          />
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="datetime-local"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
              required
              className="flex-1 min-w-0 bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-2.5 sm:py-2 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
            />
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[42px] sm:min-h-0 px-4 py-2 rounded-lg bg-[#2F6BFF] text-white text-[13.5px] font-medium hover:bg-[#5A4CF5] cursor-pointer shrink-0 disabled:opacity-60"
            >
              {submitting ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      )}

      {/* Segmented Tabs: Upcoming / Overdue / Completed */}
      <div className="flex items-center gap-2 border-b border-[#121215] pb-3 scroll-fade scrollbar-none overflow-x-auto">
        {(
          [
            { id: 'upcoming', label: 'Upcoming', count: upcoming.length },
            { id: 'overdue', label: 'Overdue', count: overdue.length },
            { id: 'completed', label: 'Completed', count: completed.length },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2 sm:py-1.5 rounded-lg text-[13.5px] whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              tab === t.id
                ? 'bg-[#050506] text-white border border-[#121215]'
                : 'text-[#686c76] hover:text-white border border-transparent'
            }`}
          >
            {t.label} <span className="text-[#686c76] tabular-nums ml-1">{t.count}</span>
          </button>
        ))}
      </div>

      {(loadError || actionError) && (
        <div className="bg-red-950/35 border border-red-500/35 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-[13.5px] text-red-200">
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <span className="truncate">{actionError || loadError}</span>
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={() => {
                setActionError(null);
                void onRefresh();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[12.5px] font-medium cursor-pointer shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          )}
        </div>
      )}

      {/* List */}
      {isLoading && items.length === 0 ? (
        <div className="bg-[#030304] border border-[#121215] rounded-2xl p-10 text-center flex flex-col items-center gap-3">
          <Loader2 className="w-5 h-5 text-[#2F6BFF] animate-spin" />
          <p className="text-[14.5px] text-[#9ea3b0]">Loading reminders...</p>
        </div>
      ) : loadError && items.length === 0 ? (
        <div className="bg-[#030304] border border-red-500/25 rounded-2xl p-10 text-center">
          <p className="text-[16px] text-white font-medium">Could not load reminders.</p>
          <p className="mt-1.5 text-[14px] text-[#9ea3b0]">{loadError}</p>
        </div>
      ) : activeList.length === 0 ? (
        <div className="bg-[#030304] border border-[#121215] rounded-2xl p-10 text-center">
          <p className="text-[16px] text-white font-medium">No {tab} reminders.</p>
          <p className="mt-1.5 text-[14px] text-[#686c76]">
            Say &ldquo;Remind me to call Ananya tomorrow at 5 PM&rdquo; or create one above.
          </p>
        </div>
      ) : (
        <div className="bg-[#030304] border border-[#121215] rounded-xl divide-y divide-[#121215]">
          {activeList.map((r) => {
            const isHighlighted = highlightId === r.id;
            const isOverdue = r.status === 'upcoming' && Date.parse(r.due_at) < nowMs;
            const isAllDay = Boolean(r.is_all_day);
            const formattedDate = isAllDay
              ? `${new Date(r.due_at).toLocaleDateString(undefined, { dateStyle: 'medium' })} · All day`
              : new Date(r.due_at).toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                });

            const delivery = deliveryByReminderId.get(r.id);

            return (
              <div
                key={r.id}
                ref={(el) => {
                  rowRefs.current[r.id] = el;
                }}
                className={`px-3.5 sm:px-4 py-3.5 flex items-start sm:items-center justify-between gap-3 sm:gap-4 transition-colors ${
                  isHighlighted ? 'bg-[#2F6BFF]/10' : 'hover:bg-[#050506]'
                }`}
              >
                <div className="flex items-start sm:items-center gap-3 sm:gap-3.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => void handleToggle(r)}
                    aria-label={`Mark ${r.title} as ${
                      r.status === 'completed' ? 'upcoming' : 'completed'
                    }`}
                    className={`mt-0.5 sm:mt-0 w-6 h-6 sm:w-5 sm:h-5 rounded-md border flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                      r.status === 'completed'
                        ? 'bg-[#2F6BFF] border-[#2F6BFF] text-white'
                        : 'border-white/25 hover:border-[#2F6BFF]'
                    }`}
                  >
                    {r.status === 'completed' && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                  </button>

                  <div className="min-w-0">
                    <div
                      className={`text-[14.5px] font-medium break-words ${
                        r.status === 'completed' ? 'line-through text-[#686c76]' : 'text-white'
                      }`}
                    >
                      {r.title}
                    </div>
                    <div className="mt-0.5 text-[12.5px] text-[#686c76] flex flex-wrap items-center gap-2 tabular-nums">
                      <span className={isOverdue ? 'text-red-400' : ''}>{formattedDate}</span>
                      {r.timezone && r.timezone !== 'UTC' && (
                        <>
                          <span>·</span>
                          <span>{r.timezone}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="capitalize">{r.source}</span>
                      {delivery && (
                        <>
                          <span>·</span>
                          <span
                            className={
                              delivery.status === 'delivered_push' ||
                              delivery.status === 'delivered_browser'
                                ? 'text-emerald-400'
                                : delivery.status === 'failed' ||
                                  delivery.status === 'pending_browser_permission'
                                ? 'text-amber-400'
                                : 'text-[#686c76]'
                            }
                            title={delivery.error || undefined}
                          >
                            {delivery.status === 'delivered_push'
                              ? 'Delivered (Web Push)'
                              : delivery.status === 'delivered_browser'
                              ? 'Delivered (Browser)'
                              : delivery.status === 'scheduled'
                              ? 'Scheduled'
                              : delivery.status === 'pending_browser_permission'
                              ? 'Awaiting browser permission'
                              : `Failed: ${delivery.error || 'Delivery error'}`}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleDelete(r.id)}
                  aria-label={`Delete ${r.title}`}
                  className="p-2.5 sm:p-1.5 rounded-md text-[#686c76] hover:text-red-400 hover:bg-white/[0.06] cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
