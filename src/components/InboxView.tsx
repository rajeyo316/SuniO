import { AlertCircle, ArrowRight, Bell, Check, CheckCheck, Clock, Inbox } from 'lucide-react';
import type { InboxEventRecord, WorkspaceSection } from '../types';
import { SplitHeading } from './SunioMotion';

interface InboxViewProps {
  items: InboxEventRecord[];
  unreadCount: number;
  onMarkRead: (id: number) => Promise<void>;
  onMarkAllRead: () => Promise<void>;
  onNavigateSection: (section: WorkspaceSection, highlightId?: number) => void;
}

function getDeliveryLabel(status: string): { label: string; isError: boolean } {
  switch (status) {
    case 'delivered_push':
      return { label: 'Delivered via push', isError: false };
    case 'delivered_browser':
      return { label: 'Delivered in browser', isError: false };
    case 'failed':
      return { label: 'Delivery failed', isError: true };
    case 'pending_browser_permission':
      return { label: 'Awaiting browser permission', isError: false };
    case 'scheduled':
      return { label: 'Scheduled', isError: false };
    default:
      return { label: status.replace(/_/g, ' '), isError: false };
  }
}

export function InboxView({
  items,
  unreadCount,
  onMarkRead,
  onMarkAllRead,
  onNavigateSection,
}: InboxViewProps) {
  const handleItemClick = async (item: InboxEventRecord) => {
    if (!item.is_read) {
      await onMarkRead(item.id);
    }
    if (item.related_section) {
      onNavigateSection(item.related_section, item.related_id ?? undefined);
    }
  };

  return (
    <div className="max-w-[960px] mx-auto px-3.5 sm:px-8 py-5 sm:py-8 space-y-6 sm:space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 sm:gap-4 border-b border-[#121215] pb-5 sm:pb-6">
        <div>
          <p className="text-[12px] uppercase tracking-[0.12em] text-[#686c76] mb-1.5 sm:mb-2">
            Notifications &amp; Scheduled Alerts
          </p>
          <SplitHeading revealKey="inbox" className="text-[32px] sm:text-[46px] leading-[0.95] text-white">
            INBOX
          </SplitHeading>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[13px] text-[#686c76] tabular-nums">
            {unreadCount === 0 ? 'All caught up' : `${unreadCount} unread`}
          </span>
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={() => void onMarkAllRead()}
              className="min-h-[38px] sm:min-h-0 inline-flex items-center gap-1.5 rounded-lg border border-[#121215] bg-[#030304] px-3 py-1.5 text-[12.5px] text-white hover:bg-[#060608] hover:border-[#18181c] transition-colors cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5 text-[#686c76]" />
              Mark all read
            </button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="bg-[#030304] border border-[#121215] rounded-2xl p-10 text-center">
          <div className="w-10 h-10 rounded-full bg-[#060608] border border-[#121215] flex items-center justify-center mx-auto mb-3 text-[#686c76]">
            <Inbox className="w-4 h-4" />
          </div>
          <p className="text-[16px] text-white font-medium">Your inbox is empty.</p>
          <p className="mt-1.5 text-[14px] text-[#686c76]">
            Scheduled reminders, due alerts, and notification delivery updates appear here automatically.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {items.map((item) => {
            const delivery = getDeliveryLabel(item.delivery_status);
            const isUnread = item.is_read === 0;
            return (
              <div
                key={item.id}
                className={`rounded-2xl border px-3.5 sm:px-5 py-3.5 sm:py-4 flex items-start justify-between gap-3 sm:gap-4 transition-colors ${
                  isUnread
                    ? 'bg-[#030304] border-[#18181c] hover:bg-[#050506]'
                    : 'bg-[#030304] border-[#121215] hover:bg-[#050506] hover:border-[#18181c]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void handleItemClick(item)}
                  className="flex-1 text-left flex items-start gap-3 sm:gap-3.5 min-w-0 cursor-pointer group"
                >
                  <div className="mt-0.5 shrink-0 relative w-8 h-8 rounded-lg bg-[#060608] border border-[#121215] flex items-center justify-center">
                    {delivery.isError ? (
                      <AlertCircle className="w-4 h-4 text-red-400" />
                    ) : item.event_type === 'reminder_scheduled' ? (
                      <Clock className="w-4 h-4 text-[#686c76]" />
                    ) : (
                      <Bell className="w-4 h-4 text-white" />
                    )}
                    {isUnread && (
                      <span
                        aria-label="Unread"
                        className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-white"
                      />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[14.5px] break-words transition-colors group-hover:text-white ${
                          isUnread ? 'font-medium text-white' : 'font-normal text-[#d6d8df]'
                        }`}
                      >
                        {item.title}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[13px] text-[#686c76] leading-relaxed break-words">
                      {item.message}
                    </p>
                    <div className="mt-1.5 text-[12px] text-[#52555e] flex flex-wrap items-center gap-2 tabular-nums">
                      <span>{item.category}</span>
                      <span>·</span>
                      <span className={delivery.isError ? 'text-red-400' : 'text-[#52555e]'}>
                        {delivery.label}
                      </span>
                      <span>·</span>
                      <span>{new Date(item.created_at).toLocaleString()}</span>
                    </div>
                  </div>

                  {item.related_section && (
                    <ArrowRight className="w-4 h-4 text-[#52555e] group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0 mt-1.5" />
                  )}
                </button>

                {isUnread && (
                  <button
                    type="button"
                    onClick={() => void onMarkRead(item.id)}
                    title="Mark as read"
                    aria-label="Mark as read"
                    className="w-9 h-9 sm:w-7 sm:h-7 rounded-md flex items-center justify-center text-[#686c76] hover:text-white hover:bg-[#08080a] cursor-pointer shrink-0 mt-0.5"
                  >
                    <Check className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
