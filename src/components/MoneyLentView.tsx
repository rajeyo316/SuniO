import React, { useEffect, useRef, useState } from 'react';
import { Check, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { formatCurrencyLabel } from '../lib/utils';
import type { MoneyLentRecord } from '../types';
import { MagneticButton, SplitHeading } from './SunioMotion';

interface MoneyLentViewProps {
  items: MoneyLentRecord[];
  pendingTotal: number;
  repaidTotal: number;
  defaultCurrency: string;
  highlightId?: number | null;
  onUpdated: (data: {
    items: MoneyLentRecord[];
    pendingTotal: number;
    repaidTotal: number;
  }) => void;
}

export function MoneyLentView({
  items,
  pendingTotal,
  repaidTotal,
  defaultCurrency,
  highlightId,
  onUpdated,
}: MoneyLentViewProps) {
  const [showAdd, setShowAdd] = useState(false);
  const [person, setPerson] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!highlightId) return;
    setTimeout(() => {
      rowRefs.current[highlightId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, [highlightId]);

  const currency = formatCurrencyLabel(items[0]?.currency || defaultCurrency);
  const inputCurrencyLabel = formatCurrencyLabel(defaultCurrency);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(amount);
    if (!person.trim() || !Number.isFinite(amt) || amt <= 0) return;
    const updated = await api.addMoneyLent({ person: person.trim(), amount: amt, date });
    onUpdated(updated);
    setPerson('');
    setAmount('');
    setShowAdd(false);
  };

  const handleToggleRepaid = async (row: MoneyLentRecord) => {
    const nextStatus = row.status === 'pending' ? 'repaid' : 'pending';
    const updated = await api.updateMoneyLent(row.id, { status: nextStatus });
    onUpdated(updated);
  };

  const handleDelete = async (id: number) => {
    const updated = await api.deleteMoneyLent(id);
    onUpdated(updated);
  };

  return (
    <div className="max-w-[960px] mx-auto px-3.5 sm:px-8 py-5 sm:py-8 space-y-6 sm:space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#121215] pb-5 sm:pb-6">
        <div>
          <p className="text-[12px] uppercase tracking-[0.12em] text-[#686c76] mb-1.5 sm:mb-2">
            Personal Balances
          </p>
          <SplitHeading revealKey="money_lent" className="text-[32px] sm:text-[46px] leading-[0.95] text-white">
            MONEY LENT
          </SplitHeading>
        </div>

        <div className="flex flex-wrap items-center sm:items-end justify-between sm:justify-end gap-4 sm:gap-6">
          <div className="text-left sm:text-right">
            <div className="text-[12px] text-[#686c76]">Pending</div>
            <div className="text-[24px] sm:text-[26px] font-medium text-white tabular-nums leading-tight">
              {currency} {pendingTotal.toFixed(2)}
            </div>
            <div className="text-[12px] text-[#686c76] tabular-nums">
              Settled: {currency} {repaidTotal.toFixed(2)}
            </div>
          </div>

          <MagneticButton type="button" onClick={() => setShowAdd((v) => !v)} className="min-h-[42px]">
            <Plus className="w-4 h-4" />
            Record Lent
          </MagneticButton>
        </div>
      </div>

      {showAdd && (
        <form
          onSubmit={(e) => void handleAdd(e)}
          className="bg-[#030304] border border-[#121215] rounded-xl p-3.5 sm:p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
        >
          <input
            type="text"
            placeholder="Recipient name"
            value={person}
            onChange={(e) => setPerson(e.target.value)}
            required
            className="sm:col-span-2 bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
          />
          <input
            type="number"
            step="0.01"
            min="0.01"
            placeholder={`Amount (${inputCurrencyLabel})`}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
            className="bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] tabular-nums focus:outline-none focus:border-[#2F6BFF]"
          />
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="flex-1 min-w-0 bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-2.5 sm:py-2 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
            />
            <button
              type="submit"
              className="min-h-[42px] sm:min-h-0 px-4 py-2 rounded-lg bg-[#2F6BFF] text-white text-[13.5px] font-medium hover:bg-[#5A4CF5] cursor-pointer shrink-0"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {items.length === 0 ? (
        <div className="bg-[#030304] border border-[#121215] rounded-2xl p-10 text-center">
          <p className="text-[16px] text-white font-medium">No money lent entries yet.</p>
          <p className="mt-1.5 text-[14px] text-[#686c76]">
            Say &ldquo;Lent 2000 to Rajeyo yesterday&rdquo; to track who owes you and settle when repaid.
          </p>
        </div>
      ) : (
        <div className="bg-[#030304] border border-[#121215] rounded-xl divide-y divide-[#121215]">
          {items.map((row) => {
            const isHighlighted = highlightId === row.id;
            const isRepaid = row.status === 'repaid';
            return (
              <div
                key={row.id}
                ref={(el) => {
                  rowRefs.current[row.id] = el;
                }}
                className={`px-3.5 sm:px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 transition-colors ${
                  isHighlighted ? 'bg-[#2F6BFF]/10' : 'hover:bg-[#050506]'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[14.5px] font-medium break-words ${
                        isRepaid ? 'line-through text-[#686c76]' : 'text-white'
                      }`}
                    >
                      {row.person}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-[#686c76] flex items-center gap-2 tabular-nums">
                    <span>{row.date}</span>
                    <span>·</span>
                    <span className={isRepaid ? 'text-emerald-400' : 'text-[#2F6BFF]'}>
                      {isRepaid ? 'Repaid' : 'Pending'}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2.5 sm:gap-3 shrink-0">
                  <span className="text-[15px] font-medium text-white tabular-nums">
                    {formatCurrencyLabel(row.currency)} {Number(row.amount).toFixed(2)}
                  </span>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleToggleRepaid(row)}
                      className="min-h-[38px] sm:min-h-0 inline-flex items-center gap-1.5 px-3 sm:px-2.5 py-1.5 rounded-lg border border-[#121215] text-[12.5px] text-white hover:border-[#2F6BFF] transition-colors cursor-pointer"
                    >
                      {isRepaid ? (
                        <>
                          <RotateCcw className="w-3.5 h-3.5" />
                          Reopen
                        </>
                      ) : (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Mark Paid
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDelete(row.id)}
                      aria-label={`Delete entry for ${row.person}`}
                      className="p-2.5 sm:p-1.5 rounded-md text-[#686c76] hover:text-red-400 hover:bg-white/[0.06] cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
