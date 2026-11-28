import { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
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
    const latestThought = thoughts[0] || null;

    return {
      pendingRemindersCount: pendingReminders.length,
      nextReminder: pendingReminders[0] || null,
      moneyLentTotal: moneyLentPendingTotal,
      activeDebtors,
      remainingGrocery,
      todayExpenses: Number(todayExpenses.toFixed(2)),
      monthExpenses: Number(monthExpenses.toFixed(2)),
      thoughtsCount: thoughts.length,
      latestThought,
    };
  }, [expenses, reminders, groceries, moneyLentPendingTotal, moneyLentItems, thoughts]);

  const cardBase =
    'group text-left bg-[#303030] border border-[#383838] hover:border-[#2F6BFF]/60 hover:bg-[#262626] rounded-2xl p-6 transition-colors cursor-pointer flex flex-col justify-between min-h-[168px]';

  return (
    <div className="max-w-[960px] mx-auto px-4 sm:px-8 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#383838] pb-6">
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

      {/* Live Overview Cards Grid (3 top + 2 bottom for balanced alignment) */}
      <section aria-label="Everyday overview cards" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
        {/* Reminders */}
        <button
          type="button"
          onClick={() => onNavigateSection('reminders')}
          className={`${cardBase} lg:col-span-2`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11.5px] uppercase tracking-[0.12em] text-[#b4b4b4]">
              Reminders
            </span>
            <ArrowRight className="w-4 h-4 text-[#b4b4b4] group-hover:text-[#2F6BFF] group-hover:translate-x-0.5 transition-all" />
          </div>

          <div className="mt-5">
            <div className="text-[28px] font-medium text-white tabular-nums leading-tight">
              {overview.pendingRemindersCount === 0
                ? '0 pending'
                : `${overview.pendingRemindersCount} upcoming`}
            </div>
            <p className="mt-2 text-[13.5px] text-[#b4b4b4] truncate">
              {overview.nextReminder
                ? `${overview.nextReminder.title} · ${formatShortDue(overview.nextReminder.due_at)}`
                : 'No upcoming reminders'}
            </p>
          </div>
        </button>

        {/* Money Lent */}
        <button
          type="button"
          onClick={() => onNavigateSection('money_lent')}
          className={`${cardBase} lg:col-span-2`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11.5px] uppercase tracking-[0.12em] text-[#b4b4b4]">
              Money Lent
            </span>
            <ArrowRight className="w-4 h-4 text-[#b4b4b4] group-hover:text-[#2F6BFF] group-hover:translate-x-0.5 transition-all" />
          </div>

          <div className="mt-5">
            <div className="text-[28px] font-medium text-white tabular-nums leading-tight">
              {currency} {overview.moneyLentTotal.toFixed(2)}
            </div>
            <p className="mt-2 text-[13.5px] text-[#b4b4b4] truncate tabular-nums">
              {overview.activeDebtors.length === 0
                ? 'No outstanding balances'
                : `${overview.activeDebtors.length} pending · ${overview.activeDebtors
                    .slice(0, 2)
                    .map((d) => d.person)
                    .join(', ')}`}
            </p>
          </div>
        </button>

        {/* Grocery */}
        <button
          type="button"
          onClick={() => onNavigateSection('grocery')}
          className={`${cardBase} lg:col-span-2`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11.5px] uppercase tracking-[0.12em] text-[#b4b4b4]">
              Grocery
            </span>
            <ArrowRight className="w-4 h-4 text-[#b4b4b4] group-hover:text-[#2F6BFF] group-hover:translate-x-0.5 transition-all" />
          </div>

          <div className="mt-5">
            <div className="text-[28px] font-medium text-white tabular-nums leading-tight">
              {overview.remainingGrocery.length}{' '}
              {overview.remainingGrocery.length === 1 ? 'item' : 'items'}
            </div>
            <p className="mt-2 text-[13.5px] text-[#b4b4b4] truncate">
              {overview.remainingGrocery.length === 0
                ? 'Shopping list is empty'
                : overview.remainingGrocery
                    .slice(0, 3)
                    .map((g) => g.item)
                    .join(' · ')}
            </p>
          </div>
        </button>

        {/* Expenses */}
        <button
          type="button"
          onClick={() => onNavigateSection('expenses')}
          className={`${cardBase} lg:col-span-3`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11.5px] uppercase tracking-[0.12em] text-[#b4b4b4]">
              Expenses
            </span>
            <ArrowRight className="w-4 h-4 text-[#b4b4b4] group-hover:text-[#2F6BFF] group-hover:translate-x-0.5 transition-all" />
          </div>

          <div className="mt-5 flex flex-wrap items-baseline justify-between gap-4">
            <div>
              <div className="text-[11.5px] text-[#b4b4b4] mb-0.5">Today</div>
              <div className="text-[28px] font-medium text-white tabular-nums leading-tight">
                {currency} {overview.todayExpenses.toFixed(2)}
              </div>
            </div>

            <div className="sm:text-right">
              <div className="text-[11.5px] text-[#b4b4b4] mb-0.5">This Month</div>
              <div className="text-[22px] font-medium text-[#D4D4D4] tabular-nums leading-tight">
                {currency} {overview.monthExpenses.toFixed(2)}
              </div>
            </div>
          </div>
        </button>

        {/* Thoughts */}
        <button
          type="button"
          onClick={() => onNavigateSection('thoughts')}
          className={`${cardBase} lg:col-span-3`}
        >
          <div className="flex items-center justify-between gap-3">
            <span className="text-[11.5px] uppercase tracking-[0.12em] text-[#b4b4b4]">
              Thoughts
            </span>
            <ArrowRight className="w-4 h-4 text-[#b4b4b4] group-hover:text-[#2F6BFF] group-hover:translate-x-0.5 transition-all" />
          </div>

          <div className="mt-5">
            <div className="text-[28px] font-medium text-white tabular-nums leading-tight">
              {overview.thoughtsCount === 0
                ? '0 saved'
                : `${overview.thoughtsCount} ${overview.thoughtsCount === 1 ? 'note' : 'notes'}`}
            </div>
            <p className="mt-2 text-[13.5px] text-[#b4b4b4] line-clamp-2">
              {overview.latestThought
                ? overview.latestThought.content
                : 'No thoughts saved yet'}
            </p>
          </div>
        </button>
      </section>
    </div>
  );
}
