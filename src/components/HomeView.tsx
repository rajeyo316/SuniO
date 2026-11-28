import { useMemo } from 'react';
import {
  Bell,
  HandCoins,
  Inbox,
  Lightbulb,
  Receipt,
  ShoppingBasket,
} from 'lucide-react';
import type {
  AppLanguage,
  ExpenseRecord,
  GroceryRecord,
  InboxEventRecord,
  MoneyLentRecord,
  ReminderRecord,
  ThoughtRecord,
  UserProfile,
  WorkspaceSection,
} from '../types';
import { SplitHeading } from './Two26Motion';
import { GreetingText } from './GreetingText';
import MagicBento, { type MagicBentoItem } from './MagicBento';

interface HomeViewProps {
  profile: UserProfile | null;
  language: AppLanguage;
  expenses: ExpenseRecord[];
  reminders: ReminderRecord[];
  groceries: GroceryRecord[];
  moneyLentPendingTotal: number;
  moneyLentItems: MoneyLentRecord[];
  thoughts: ThoughtRecord[];
  inboxItems: InboxEventRecord[];
  inboxUnreadCount: number;
  onNavigateSection: (section: WorkspaceSection, highlightId?: number) => void;
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getLocalDatePrefix(): { today: string; month: string } {
  const now = new Date();
  const today = toLocalDateKey(now);
  return { today, month: today.slice(0, 7) };
}

function getLast7DayTotals(expenses: ExpenseRecord[]): number[] {
  const now = new Date();
  const dayBuckets: string[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    dayBuckets.push(toLocalDateKey(d));
  }

  const totalsByDay = new Map<string, number>();
  for (const key of dayBuckets) totalsByDay.set(key, 0);

  for (const exp of expenses) {
    if (totalsByDay.has(exp.date)) {
      totalsByDay.set(exp.date, (totalsByDay.get(exp.date) || 0) + (Number(exp.amount) || 0));
    }
  }

  return dayBuckets.map((key) => totalsByDay.get(key) || 0);
}

function formatShortDue(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function HomeView({
  profile,
  language,
  expenses,
  reminders,
  groceries,
  moneyLentPendingTotal,
  moneyLentItems,
  thoughts,
  inboxItems,
  inboxUnreadCount,
  onNavigateSection,
}: HomeViewProps) {
  const currency = profile?.currency || 'INR';

  const overview = useMemo(() => {
    const { today, month } = getLocalDatePrefix();
    let todayExpenses = 0;
    let monthExpenses = 0;
    for (const exp of expenses) {
      const amt = Number(exp.amount) || 0;
      if (exp.date === today) todayExpenses += amt;
      if (exp.date.startsWith(month)) monthExpenses += amt;
    }

    const weeklyTotals = getLast7DayTotals(expenses);
    const maxWeeklyTotal = Math.max(...weeklyTotals, 0);

    const pendingReminders = reminders.filter((r) => r.status === 'upcoming');
    const completedReminders = reminders.filter((r) => r.status === 'completed');
    const visibleReminders = [...pendingReminders, ...completedReminders].slice(0, 4);

    const remainingGrocery = groceries.filter((g) => !g.completed);
    const completedGrocery = groceries.filter((g) => Boolean(g.completed));
    const visibleGroceries = [...remainingGrocery, ...completedGrocery].slice(0, 4);

    const activeDebtors = moneyLentItems.filter((m) => m.status === 'pending');

    return {
      pendingRemindersCount: pendingReminders.length,
      nextReminder: pendingReminders[0] || null,
      visibleReminders,
      moneyLentTotal: moneyLentPendingTotal,
      activeDebtors,
      remainingGrocery,
      completedGroceryCount: completedGrocery.length,
      visibleGroceries,
      todayExpenses: Number(todayExpenses.toFixed(2)),
      monthExpenses: Number(monthExpenses.toFixed(2)),
      weeklyTotals,
      maxWeeklyTotal,
      thoughtsCount: thoughts.length,
      latestThought: thoughts[0] || null,
      latestInbox: inboxItems[0] || null,
    };
  }, [
    expenses,
    reminders,
    groceries,
    moneyLentPendingTotal,
    moneyLentItems,
    thoughts,
    inboxItems,
  ]);

  const bentoItems = useMemo<MagicBentoItem[]>(() => {
    const hasExpenseActivity = overview.maxWeeklyTotal > 0;

    return [
      {
        id: 'inbox',
        colSpan: 1,
        rowSpan: 1,
        icon: <Inbox className="w-3.5 h-3.5" strokeWidth={1.9} />,
        label:
          inboxUnreadCount > 0
            ? `${inboxUnreadCount} unread`
            : `${inboxItems.length} ${inboxItems.length === 1 ? 'alert' : 'alerts'}`,
        title: 'Inbox',
        description: overview.latestInbox
          ? `${overview.latestInbox.title} — ${overview.latestInbox.message}`
          : 'Notifications, scheduled reminders, and alert logs appear here.',
        onClick: () => onNavigateSection('inbox'),
        visual: (
          <div className="flex flex-col justify-end gap-2 h-full min-h-0">
            <div className="magic-bento__figure">
              <span className="magic-bento__figure-value">{inboxItems.length}</span>
              <span className="magic-bento__figure-note">
                {inboxUnreadCount > 0 ? `${inboxUnreadCount} unread` : 'All caught up'}
              </span>
            </div>
            <div className="magic-bento__well px-2.5 py-1.5 text-[11.5px] text-[var(--mb-muted)] truncate tabular-nums">
              {overview.latestInbox ? overview.latestInbox.title : 'No recent alerts'}
            </div>
          </div>
        ),
      },
      {
        id: 'expenses',
        colSpan: 1,
        rowSpan: 1,
        icon: <Receipt className="w-3.5 h-3.5" strokeWidth={1.9} />,
        label: `${expenses.length} ${expenses.length === 1 ? 'entry' : 'entries'}`,
        title: 'Expenses',
        description: `This month: ${currency} ${overview.monthExpenses.toFixed(2)}`,
        onClick: () => onNavigateSection('expenses'),
        visual: (
          <div className="magic-bento__bars">
            <div className="magic-bento__figure">
              <span className="magic-bento__figure-value">
                {currency} {overview.todayExpenses.toFixed(0)}
              </span>
              <span className="magic-bento__figure-note">Today</span>
            </div>
            <div className="magic-bento__bars-plot">
              {overview.weeklyTotals.map((value, idx) => {
                const ratio = hasExpenseActivity ? value / overview.maxWeeklyTotal : 0.14;
                const isPeak = hasExpenseActivity && value === overview.maxWeeklyTotal && value > 0;
                return (
                  <span
                    key={idx}
                    className="magic-bento__bar"
                    data-peak={isPeak ? '' : undefined}
                    style={{
                      ['--h' as string]: Math.max(0.14, ratio),
                      ['--i' as string]: idx,
                    }}
                  />
                );
              })}
            </div>
          </div>
        ),
      },
      {
        id: 'reminders',
        colSpan: 2,
        rowSpan: 2,
        icon: <Bell className="w-3.5 h-3.5" strokeWidth={1.9} />,
        label:
          overview.pendingRemindersCount === 0
            ? '0 pending'
            : `${overview.pendingRemindersCount} upcoming`,
        title: 'Reminders',
        description: overview.nextReminder
          ? `${overview.nextReminder.title} · ${formatShortDue(overview.nextReminder.due_at)}`
          : 'No upcoming reminders scheduled right now.',
        onClick: () => onNavigateSection('reminders'),
        visual: (
          <div
            className="magic-bento__flow"
            style={{ ['--n' as string]: Math.max(1, overview.visibleReminders.length) }}
          >
            <div className="magic-bento__flow-trigger magic-bento__tile">
              <span className="magic-bento__flow-glyph">
                <Bell className="w-3.5 h-3.5" strokeWidth={1.9} />
              </span>
              <span className="magic-bento__flow-copy">
                <span className="magic-bento__flow-name">
                  {overview.nextReminder ? overview.nextReminder.title : 'Schedule clear'}
                </span>
                <span className="magic-bento__flow-meta">
                  {overview.nextReminder
                    ? formatShortDue(overview.nextReminder.due_at)
                    : '0 upcoming'}
                </span>
              </span>
            </div>
            <ol className="magic-bento__steps magic-bento__well">
              <span className="magic-bento__rail" aria-hidden="true">
                <span className="magic-bento__rail-fill" />
              </span>
              {overview.visibleReminders.length === 0 ? (
                <li className="magic-bento__step text-[var(--mb-muted)]">
                  <span className="magic-bento__status">
                    <span className="magic-bento__done" />
                  </span>
                  <span className="magic-bento__step-label">
                    Ask AreyO to remind you about tasks or medicines
                  </span>
                </li>
              ) : (
                overview.visibleReminders.map((rem, idx) => (
                  <li
                    key={rem.id}
                    className="magic-bento__step"
                    style={{ ['--i' as string]: idx }}
                  >
                    <span className="magic-bento__status">
                      <span className="magic-bento__done">
                        {rem.status === 'completed' ? '✓' : '•'}
                      </span>
                    </span>
                    <span className="magic-bento__step-label">{rem.title}</span>
                    <span className="magic-bento__step-time">{formatShortDue(rem.due_at)}</span>
                  </li>
                ))
              )}
            </ol>
          </div>
        ),
      },
      {
        id: 'grocery',
        colSpan: 2,
        rowSpan: 2,
        icon: <ShoppingBasket className="w-3.5 h-3.5" strokeWidth={1.9} />,
        label: `${overview.remainingGrocery.length} ${
          overview.remainingGrocery.length === 1 ? 'item' : 'items'
        }`,
        title: 'Grocery',
        description:
          overview.remainingGrocery.length === 0
            ? 'Your shopping list is empty right now.'
            : `${overview.remainingGrocery.length} remaining · ${overview.completedGroceryCount} done`,
        onClick: () => onNavigateSection('grocery'),
        visual: (
          <div
            className="magic-bento__flow"
            style={{ ['--n' as string]: Math.max(1, overview.visibleGroceries.length) }}
          >
            <div className="magic-bento__flow-trigger magic-bento__tile">
              <span className="magic-bento__flow-glyph">
                <ShoppingBasket className="w-3.5 h-3.5" strokeWidth={1.9} />
              </span>
              <span className="magic-bento__flow-copy">
                <span className="magic-bento__flow-name">
                  {overview.remainingGrocery.length > 0
                    ? `${overview.remainingGrocery.length} items to pick up`
                    : 'Shopping list empty'}
                </span>
                <span className="magic-bento__flow-meta">
                  {groceries.length > 0 ? `${groceries.length} total` : 'Ready'}
                </span>
              </span>
            </div>
            <ol className="magic-bento__steps magic-bento__well">
              <span className="magic-bento__rail" aria-hidden="true">
                <span className="magic-bento__rail-fill" />
              </span>
              {overview.visibleGroceries.length === 0 ? (
                <li className="magic-bento__step text-[var(--mb-muted)]">
                  <span className="magic-bento__status">
                    <span className="magic-bento__done" />
                  </span>
                  <span className="magic-bento__step-label">
                    Mention items you need to add them here
                  </span>
                </li>
              ) : (
                overview.visibleGroceries.map((g, idx) => (
                  <li key={g.id} className="magic-bento__step" style={{ ['--i' as string]: idx }}>
                    <span className="magic-bento__status">
                      <span className="magic-bento__done">{g.completed ? '✓' : '•'}</span>
                    </span>
                    <span className="magic-bento__step-label">{g.item}</span>
                    <span className="magic-bento__step-time">
                      {g.quantity || (g.completed ? 'Done' : 'Pending')}
                    </span>
                  </li>
                ))
              )}
            </ol>
          </div>
        ),
      },
      {
        id: 'money_lent',
        colSpan: 1,
        rowSpan: 1,
        icon: <HandCoins className="w-3.5 h-3.5" strokeWidth={1.9} />,
        label: `${overview.activeDebtors.length} pending`,
        title: 'Money Lent',
        description:
          overview.activeDebtors.length === 0
            ? 'No outstanding balances right now.'
            : overview.activeDebtors
                .slice(0, 3)
                .map((d) => d.person)
                .join(', '),
        onClick: () => onNavigateSection('money_lent'),
        visual: (
          <div className="flex flex-col justify-end gap-2 h-full min-h-0">
            <div className="magic-bento__figure">
              <span className="magic-bento__figure-value">
                {currency} {overview.moneyLentTotal.toFixed(0)}
              </span>
              <span className="magic-bento__figure-note">Outstanding</span>
            </div>
            <div className="magic-bento__well px-2.5 py-1.5 text-[11.5px] text-[var(--mb-muted)] truncate tabular-nums">
              {overview.activeDebtors[0]
                ? `${overview.activeDebtors[0].person} · ${currency} ${Number(
                    overview.activeDebtors[0].amount
                  ).toFixed(0)}`
                : 'All balances settled'}
            </div>
          </div>
        ),
      },
      {
        id: 'thoughts',
        colSpan: 1,
        rowSpan: 1,
        icon: <Lightbulb className="w-3.5 h-3.5" strokeWidth={1.9} />,
        label: `${overview.thoughtsCount} ${overview.thoughtsCount === 1 ? 'note' : 'notes'}`,
        title: 'Thoughts',
        description: overview.latestThought
          ? overview.latestThought.content
          : 'Dictate or save a quick note anytime.',
        onClick: () => onNavigateSection('thoughts'),
        visual: (
          <div className="flex flex-col justify-end gap-2 h-full min-h-0">
            <div className="magic-bento__figure">
              <span className="magic-bento__figure-value">{overview.thoughtsCount}</span>
              <span className="magic-bento__figure-note">Saved</span>
            </div>
            <div className="magic-bento__well px-2.5 py-1.5 text-[11.5px] text-[var(--mb-muted)] truncate">
              {overview.latestThought?.topic ||
                (overview.latestThought ? 'Latest thought saved' : 'Capture ideas by voice')}
            </div>
          </div>
        ),
      },
    ];
  }, [
    currency,
    expenses.length,
    groceries.length,
    inboxItems.length,
    inboxUnreadCount,
    onNavigateSection,
    overview,
  ]);

  return (
    <div className="max-w-[1160px] mx-auto px-4 sm:px-8 py-4 sm:py-6 flex flex-col gap-4 sm:gap-5 bg-[#000000] min-h-full">
      {/* Compact Header */}
      <div className="shrink-0 flex flex-col sm:flex-row sm:items-end justify-between gap-2 border-b border-[#1f1f1f] pb-3 sm:pb-4">
        <div>
          <p className="text-[17px] sm:text-[19px] text-[#D4D4D4] mb-1 leading-snug">
            <GreetingText name={profile?.name} language={language} />
          </p>
          <SplitHeading
            revealKey="home-overview"
            className="text-[32px] sm:text-[40px] leading-[0.95] text-white"
          >
            HOME
          </SplitHeading>
        </div>

        <div className="text-[12.5px] text-[#b4b4b4] tabular-nums">
          {language} · {currency}
        </div>
      </div>

      {/* MagicBento 6-Card Workspace Grid */}
      <section aria-label="Everyday overview cards" className="pb-4">
        <MagicBento
          items={bentoItems}
          columns={4}
          rowHeight={200}
          gap={12}
          radius={20}
          enableBorderGlow
          enableSpotlight
          spotlightRadius={300}
          clickEffect
          enableStars={false}
          particleCount={24}
          enableTilt={false}
          enableMagnetism={false}
          textAutoHide
          intro
        />
      </section>
    </div>
  );
}
