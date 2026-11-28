import { useMemo } from 'react';
import {
  Bell,
  CheckCircle2,
  Circle,
  HandCoins,
  Lightbulb,
  Receipt,
  ShoppingBasket,
} from 'lucide-react';
import type {
  AppLanguage,
  ExpenseRecord,
  GroceryRecord,
  MoneyLentRecord,
  ReminderRecord,
  ThoughtRecord,
  UserProfile,
  WorkspaceSection,
} from '../types';
import { SplitHeading } from './Two26Motion';
import { GreetingText } from './GreetingText';
import { BentoCard, BentoGrid } from './ui/bento-grid';
import { Marquee } from './ui/marquee';

interface HomeViewProps {
  profile: UserProfile | null;
  language: AppLanguage;
  expenses: ExpenseRecord[];
  reminders: ReminderRecord[];
  groceries: GroceryRecord[];
  moneyLentPendingTotal: number;
  moneyLentItems: MoneyLentRecord[];
  thoughts: ThoughtRecord[];
  onNavigateSection: (section: WorkspaceSection, highlightId?: number) => void;
}

function getLocalDatePrefix(): { today: string; month: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { today: `${y}-${m}-${d}`, month: `${y}-${m}` };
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

    const pendingReminders = reminders.filter((r) => r.status === 'upcoming');
    const remainingGrocery = groceries.filter((g) => !g.completed);
    const activeDebtors = moneyLentItems.filter((m) => m.status === 'pending');

    return {
      pendingReminders,
      pendingRemindersCount: pendingReminders.length,
      nextReminder: pendingReminders[0] || null,
      recentExpenses: expenses.slice(0, 6),
      moneyLentTotal: moneyLentPendingTotal,
      activeDebtors,
      remainingGrocery,
      todayExpenses: Number(todayExpenses.toFixed(2)),
      monthExpenses: Number(monthExpenses.toFixed(2)),
      thoughtsCount: thoughts.length,
      latestThought: thoughts[0] || null,
      recentThoughts: thoughts.slice(0, 6),
    };
  }, [expenses, reminders, groceries, moneyLentPendingTotal, moneyLentItems, thoughts]);

  const expenseMarqueeItems =
    overview.recentExpenses.length > 0
      ? overview.recentExpenses.map((e) => ({
          title: e.item,
          subtitle: `${e.category} · ${e.date}`,
          amount: `${e.currency || currency} ${Number(e.amount).toFixed(2)}`,
        }))
      : [
          { title: 'Food & Dining', subtitle: 'Meals, chai & coffee', amount: `${currency} 0.00` },
          { title: 'Transport', subtitle: 'Auto, metro & fuel', amount: `${currency} 0.00` },
          { title: 'Groceries', subtitle: 'Daily essentials', amount: `${currency} 0.00` },
          { title: 'Utilities', subtitle: 'Bills & recharges', amount: `${currency} 0.00` },
        ];

  const reminderFeedItems =
    overview.pendingReminders.length > 0
      ? overview.pendingReminders.slice(0, 3).map((r) => ({
          title: r.title,
          time: formatShortDue(r.due_at),
          active: true,
        }))
      : [
          { title: 'Morning medicine', time: 'Daily · 8:00 AM', active: false },
          { title: 'Pay electricity bill', time: 'Voice scheduled', active: false },
          { title: 'Call family', time: 'Evening · 7:00 PM', active: false },
        ];

  const thoughtMarqueeItems =
    overview.recentThoughts.length > 0
      ? overview.recentThoughts.map((t) => ({
          topic: t.topic || 'General',
          content: t.content,
        }))
      : [
          { topic: 'Idea', content: 'Say "Note: ..." anytime to save a quick thought.' },
          { topic: 'Plan', content: 'Keep meeting notes, drafts, and reminders organized.' },
          { topic: 'Voice', content: 'Speak naturally in English, Hindi, Hinglish, or regional scripts.' },
        ];

  return (
    <div className="max-w-[1040px] mx-auto px-4 sm:px-8 py-8 space-y-8 bg-[#000000]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#1f1f1f] pb-6">
        <div>
          <p className="text-[19px] sm:text-[21px] text-[#D4D4D4] mb-1.5 leading-snug">
            <GreetingText name={profile?.name} language={language} />
          </p>
          <SplitHeading
            revealKey="home-overview"
            className="text-[36px] sm:text-[46px] leading-[0.95] text-white"
          >
            HOME
          </SplitHeading>
        </div>

        <div className="text-[12.5px] text-[#b4b4b4] tabular-nums">
          {language} · {currency}
        </div>
      </div>

      {/* Bento Grid Overview */}
      <section aria-label="Everyday overview cards">
        <BentoGrid>
          {/* 1) Reminders (1 col) */}
          <BentoCard
            Icon={Bell}
            name="Reminders"
            metric={
              overview.pendingRemindersCount === 0
                ? '0 pending'
                : `${overview.pendingRemindersCount} upcoming`
            }
            description={
              overview.nextReminder
                ? `${overview.nextReminder.title} · ${formatShortDue(overview.nextReminder.due_at)}`
                : 'No upcoming reminders'
            }
            cta="Open Reminders"
            className="col-span-1 lg:col-span-1"
            onClick={() => onNavigateSection('reminders')}
            background={
              <div className="absolute inset-x-4 top-5 flex flex-col gap-2 [mask-image:linear-gradient(to_top,transparent_18%,#000_100%)] transition-transform duration-300 ease-out group-hover:scale-[1.03]">
                {reminderFeedItems.map((rem, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-3 rounded-xl bg-white/[0.04] px-3.5 py-2.5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Bell
                        className={`h-3.5 w-3.5 shrink-0 ${
                          rem.active ? 'text-[#2F6BFF]' : 'text-neutral-500'
                        }`}
                      />
                      <span className="truncate text-[12.5px] text-neutral-200">
                        {rem.title}
                      </span>
                    </div>
                    <span className="shrink-0 text-[11px] text-neutral-400 tabular-nums">
                      {rem.time}
                    </span>
                  </div>
                ))}
              </div>
            }
          />

          {/* 2) Expenses (2 cols) */}
          <BentoCard
            Icon={Receipt}
            name="Expenses"
            metric={`${currency} ${overview.todayExpenses.toFixed(2)} today`}
            description={`This month: ${currency} ${overview.monthExpenses.toFixed(2)} across ${expenses.length} ${expenses.length === 1 ? 'entry' : 'entries'}`}
            cta="View Expenses"
            className="col-span-1"
            onClick={() => onNavigateSection('expenses')}
            background={
              <Marquee
                pauseOnHover
                className="absolute top-5 inset-x-0 [--duration:26s] [mask-image:linear-gradient(to_top,transparent_25%,#000_100%)]"
              >
                {expenseMarqueeItems.map((item, idx) => (
                  <figure
                    key={idx}
                    className="w-48 rounded-xl bg-white/[0.04] p-3.5 blur-[0.6px] transition-all duration-300 ease-out group-hover:blur-none hover:bg-white/[0.07]"
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <figcaption className="truncate text-[13px] font-medium text-white">
                        {item.title}
                      </figcaption>
                      <span className="shrink-0 text-[12px] font-medium text-[#87CEFA] tabular-nums">
                        {item.amount}
                      </span>
                    </div>
                    <p className="mt-1.5 truncate text-[11.5px] text-neutral-400 tabular-nums">
                      {item.subtitle}
                    </p>
                  </figure>
                ))}
              </Marquee>
            }
          />

          {/* 3) Money Lent (2 cols) */}
          <BentoCard
            Icon={HandCoins}
            name="Money Lent"
            metric={`${currency} ${overview.moneyLentTotal.toFixed(2)}`}
            description={
              overview.activeDebtors.length === 0
                ? 'No outstanding balances'
                : `${overview.activeDebtors.length} pending · ${overview.activeDebtors
                    .slice(0, 3)
                    .map((d) => d.person)
                    .join(', ')}`
            }
            cta="Track Balances"
            className="col-span-1"
            onClick={() => onNavigateSection('money_lent')}
            background={
              <div className="absolute inset-x-6 top-5 h-36 flex items-center justify-between [mask-image:linear-gradient(to_top,transparent_14%,#000_100%)] transition-transform duration-300 ease-out group-hover:scale-[1.03]">
                <div className="z-10 flex items-center gap-2 rounded-xl bg-white/[0.05] px-3.5 py-2 text-[12.5px] text-white">
                  <HandCoins className="h-4 w-4 text-[#2F6BFF]" />
                  <span>You</span>
                </div>

                <svg
                  aria-hidden="true"
                  viewBox="0 0 220 90"
                  className="flex-1 h-24 mx-2 overflow-visible"
                >
                  <path
                    d="M 0 45 C 70 45, 130 14, 220 14"
                    fill="none"
                    stroke="rgba(47,107,255,0.35)"
                    strokeWidth="1.5"
                  />
                  <path
                    d="M 0 45 L 220 45"
                    fill="none"
                    stroke="rgba(135,206,250,0.45)"
                    strokeWidth="1.5"
                  />
                  <path
                    d="M 0 45 C 70 45, 130 76, 220 76"
                    fill="none"
                    stroke="rgba(47,107,255,0.35)"
                    strokeWidth="1.5"
                  />
                </svg>

                <div className="z-10 flex flex-col gap-2 w-44">
                  {(overview.activeDebtors.length > 0
                    ? overview.activeDebtors.slice(0, 3).map((d) => ({
                        person: d.person,
                        amount: `${d.currency || currency} ${Number(d.amount).toFixed(0)}`,
                      }))
                    : [
                        { person: 'Friends', amount: `${currency} 0` },
                        { person: 'Shared bills', amount: `${currency} 0` },
                        { person: 'Settled', amount: 'All clear' },
                      ]
                  ).map((row, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between gap-2 rounded-lg bg-white/[0.04] px-3 py-1.5 text-[12px]"
                    >
                      <span className="truncate text-neutral-200">{row.person}</span>
                      <span className="shrink-0 text-[#87CEFA] tabular-nums">
                        {row.amount}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            }
          />

          {/* 4) Grocery (1 col) */}
          <BentoCard
            Icon={ShoppingBasket}
            name="Grocery"
            metric={`${overview.remainingGrocery.length} ${overview.remainingGrocery.length === 1 ? 'item' : 'items'}`}
            description={
              overview.remainingGrocery.length === 0
                ? 'Shopping list is empty'
                : overview.remainingGrocery
                    .slice(0, 3)
                    .map((g) => g.item)
                    .join(' · ')
            }
            cta="Open Grocery"
            className="col-span-1 lg:col-span-1"
            onClick={() => onNavigateSection('grocery')}
            background={
              <div className="absolute inset-x-4 top-5 flex flex-col gap-2 [mask-image:linear-gradient(to_top,transparent_18%,#000_100%)] transition-transform duration-300 ease-out group-hover:scale-95">
                {(groceries.length > 0
                  ? groceries.slice(0, 3).map((g) => ({
                      label: g.quantity ? `${g.item} · ${g.quantity}` : g.item,
                      done: Boolean(g.completed),
                    }))
                  : [
                      { label: 'Milk · 1L', done: false },
                      { label: 'Whole wheat bread', done: true },
                      { label: 'Fresh vegetables', done: false },
                    ]
                ).map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-2.5 rounded-xl bg-white/[0.04] px-3.5 py-2.5 text-[12.5px]"
                  >
                    {item.done ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <Circle className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                    )}
                    <span
                      className={`truncate ${
                        item.done ? 'line-through text-neutral-500' : 'text-neutral-200'
                      }`}
                    >
                      {item.label}
                    </span>
                  </div>
                ))}
              </div>
            }
          />

          {/* 5) Thoughts (full 3-col span) */}
          <BentoCard
            Icon={Lightbulb}
            name="Thoughts"
            metric={
              overview.thoughtsCount === 0
                ? '0 saved'
                : `${overview.thoughtsCount} ${overview.thoughtsCount === 1 ? 'note' : 'notes'}`
            }
            description={
              overview.latestThought
                ? overview.latestThought.content
                : 'No thoughts saved yet'
            }
            cta="View Thoughts"
            className="col-span-1"
            onClick={() => onNavigateSection('thoughts')}
            background={
              <Marquee
                reverse
                pauseOnHover
                className="absolute top-5 inset-x-0 [--duration:34s] [mask-image:linear-gradient(to_top,transparent_28%,#000_100%)]"
              >
                {thoughtMarqueeItems.map((th, idx) => (
                  <figure
                    key={idx}
                    className="w-64 rounded-xl bg-white/[0.04] p-3.5 blur-[0.5px] transition-all duration-300 ease-out group-hover:blur-none"
                  >
                    <figcaption className="text-[11.5px] font-medium text-[#87CEFA]">
                      {th.topic}
                    </figcaption>
                    <blockquote className="mt-1.5 text-[12px] text-neutral-300 line-clamp-2">
                      {th.content}
                    </blockquote>
                  </figure>
                ))}
              </Marquee>
            }
          />
        </BentoGrid>
      </section>
    </div>
  );
}
