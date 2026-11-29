import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import type { ExpenseRecord } from '../types';
import { MagneticButton, SplitHeading } from './SunioMotion';

interface ExpensesViewProps {
  items: ExpenseRecord[];
  total: number;
  byCategory: Record<string, number>;
  defaultCurrency: string;
  highlightId?: number | null;
  onUpdated: (data: { items: ExpenseRecord[]; total: number; byCategory: Record<string, number> }) => void;
}

const CATEGORIES = [
  'All',
  'Food & Dining',
  'Transport',
  'Groceries',
  'Utilities',
  'Shopping',
  'Health',
  'Entertainment',
  'Other',
];

export function ExpensesView({
  items,
  total,
  byCategory,
  defaultCurrency,
  highlightId,
  onUpdated,
}: ExpensesViewProps) {
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [showAdd, setShowAdd] = useState(false);
  const [newItem, setNewItem] = useState('');
  const [newAmount, setNewAmount] = useState('');
  const [newCategory, setNewCategory] = useState('Food & Dining');
  const [newDate, setNewDate] = useState(new Date().toISOString().slice(0, 10));
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<{ item: string; amount: string; category: string; date: string }>({
    item: '',
    amount: '',
    category: 'Other',
    date: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!highlightId) return;
    setSelectedCategory('All');
    setTimeout(() => {
      rowRefs.current[highlightId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, [highlightId]);

  const filtered = useMemo(() => {
    if (selectedCategory === 'All') return items;
    return items.filter((e) => e.category === selectedCategory);
  }, [items, selectedCategory]);

  const filteredTotal = useMemo(
    () => filtered.reduce((acc, row) => acc + (Number(row.amount) || 0), 0),
    [filtered]
  );

  const displayCurrency = items[0]?.currency || defaultCurrency || 'INR';

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(newAmount);
    if (!newItem.trim() || !Number.isFinite(amt) || amt <= 0) return;
    setSubmitting(true);
    try {
      const updated = await api.addExpense({
        item: newItem.trim(),
        amount: amt,
        currency: defaultCurrency,
        category: newCategory,
        date: newDate,
      });
      onUpdated(updated);
      setNewItem('');
      setNewAmount('');
      setShowAdd(false);
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (row: ExpenseRecord) => {
    setEditingId(row.id);
    setEditForm({
      item: row.item,
      amount: String(row.amount),
      category: row.category,
      date: row.date,
    });
  };

  const handleSaveEdit = async (id: number) => {
    const amt = Number(editForm.amount);
    if (!editForm.item.trim() || !Number.isFinite(amt) || amt <= 0) return;
    const updated = await api.updateExpense(id, {
      item: editForm.item.trim(),
      amount: amt,
      category: editForm.category,
      date: editForm.date,
    });
    onUpdated(updated);
    setEditingId(null);
  };

  const handleDelete = async (id: number) => {
    const updated = await api.deleteExpense(id);
    onUpdated(updated);
  };

  return (
    <div className="max-w-[960px] mx-auto px-4 sm:px-8 py-8 space-y-8">
      {/* Header & Summary */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#121215] pb-6">
        <div>
          <p className="text-[12px] uppercase tracking-[0.12em] text-[#686c76] mb-2">
            Spending Ledger
          </p>
          <SplitHeading revealKey="expenses" className="text-[36px] sm:text-[46px] leading-[0.95] text-white">
            EXPENSES
          </SplitHeading>
        </div>

        <div className="flex items-end gap-6">
          <div className="text-right">
            <div className="text-[12px] text-[#686c76]">
              {selectedCategory === 'All' ? 'Total Spent' : selectedCategory}
            </div>
            <div className="text-[28px] font-medium text-white tabular-nums leading-tight">
              {displayCurrency} {(selectedCategory === 'All' ? total : filteredTotal).toFixed(2)}
            </div>
          </div>

          <MagneticButton type="button" onClick={() => setShowAdd((v) => !v)}>
            <Plus className="w-4 h-4" />
            Add Expense
          </MagneticButton>
        </div>
      </div>

      {/* Add Form */}
      {showAdd && (
        <form
          onSubmit={(e) => void handleAdd(e)}
          className="bg-[#030304] border border-[#121215] rounded-xl p-4 grid grid-cols-1 sm:grid-cols-5 gap-3"
        >
          <input
            type="text"
            placeholder="Item or merchant"
            value={newItem}
            onChange={(e) => setNewItem(e.target.value)}
            required
            className="sm:col-span-2 bg-[#000000] border border-[#121215] rounded-lg px-3 py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
          />
          <input
            type="number"
            step="0.01"
            min="0.01"
            placeholder={`Amount (${defaultCurrency})`}
            value={newAmount}
            onChange={(e) => setNewAmount(e.target.value)}
            required
            className="bg-[#000000] border border-[#121215] rounded-lg px-3 py-2 text-[14px] text-white placeholder:text-[#686c76] tabular-nums focus:outline-none focus:border-[#2F6BFF]"
          />
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
            className="bg-[#000000] border border-[#121215] rounded-lg px-3 py-2 text-[14px] text-white focus:outline-none focus:border-[#2F6BFF]"
          >
            {CATEGORIES.filter((c) => c !== 'All').map((c) => (
              <option key={c} value={c} className="bg-[#030304]">
                {c}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <input
              type="date"
              value={newDate}
              onChange={(e) => setNewDate(e.target.value)}
              className="flex-1 min-w-0 bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-2 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
            />
            <button
              type="submit"
              disabled={submitting}
              className="px-4 rounded-lg bg-[#2F6BFF] text-white text-[13.5px] font-medium hover:bg-[#5A4CF5] transition-colors cursor-pointer shrink-0"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Category Filter Tabs */}
      {items.length > 0 && (
        <div className="flex items-center gap-1.5 scroll-fade scrollbar-none overflow-x-auto pb-1">
          {CATEGORIES.filter((cat) => cat === 'All' || byCategory[cat]).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3 py-1.5 rounded-lg text-[13px] transition-colors whitespace-nowrap cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-[#050506] text-white border border-[#121215]'
                  : 'text-[#686c76] hover:text-white border border-transparent'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      )}

      {/* Table / Empty State */}
      {filtered.length === 0 ? (
        <div className="bg-[#030304] border border-[#121215] rounded-2xl p-10 text-center">
          <p className="text-[16px] text-white font-medium">No expenses recorded yet.</p>
          <p className="mt-1.5 text-[14px] text-[#686c76]">
            Say something like &ldquo;Spent 320 on lunch&rdquo; or add an entry manually above.
          </p>
        </div>
      ) : (
        <div className="bg-[#030304] border border-[#121215] rounded-xl overflow-hidden divide-y divide-[#121215]">
          {filtered.map((row) => {
            const isHighlighted = highlightId === row.id;
            const isEditing = editingId === row.id;
            return (
              <div
                key={row.id}
                ref={(el) => {
                  rowRefs.current[row.id] = el;
                }}
                className={`px-4 py-3.5 transition-colors ${
                  isHighlighted ? 'bg-[#2F6BFF]/10' : 'hover:bg-[#050506]'
                }`}
              >
                {isEditing ? (
                  <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5 items-center">
                    <input
                      type="text"
                      value={editForm.item}
                      onChange={(e) => setEditForm((f) => ({ ...f, item: e.target.value }))}
                      className="sm:col-span-2 bg-[#000000] border border-[#121215] rounded-md px-2.5 py-1.5 text-[13.5px] text-white"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={editForm.amount}
                      onChange={(e) => setEditForm((f) => ({ ...f, amount: e.target.value }))}
                      className="bg-[#000000] border border-[#121215] rounded-md px-2.5 py-1.5 text-[13.5px] text-white tabular-nums"
                    />
                    <select
                      value={editForm.category}
                      onChange={(e) => setEditForm((f) => ({ ...f, category: e.target.value }))}
                      className="bg-[#000000] border border-[#121215] rounded-md px-2.5 py-1.5 text-[13.5px] text-white"
                    >
                      {CATEGORIES.filter((c) => c !== 'All').map((c) => (
                        <option key={c} value={c} className="bg-[#030304]">
                          {c}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center justify-end gap-1.5">
                      <input
                        type="date"
                        value={editForm.date}
                        onChange={(e) => setEditForm((f) => ({ ...f, date: e.target.value }))}
                        className="w-28 bg-[#000000] border border-[#121215] rounded-md px-2 py-1.5 text-[12px] text-white"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSaveEdit(row.id)}
                        className="p-1.5 rounded-md bg-[#2F6BFF] text-white cursor-pointer"
                        aria-label="Save expense"
                      >
                        <Check className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="p-1.5 rounded-md text-[#686c76] hover:text-white cursor-pointer"
                        aria-label="Cancel edit"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="text-[14.5px] font-medium text-white truncate">{row.item}</div>
                      <div className="mt-0.5 text-[12.5px] text-[#686c76] flex items-center gap-2">
                        <span>{row.category}</span>
                        <span>·</span>
                        <span className="tabular-nums">
                          {row.date}
                          {row.expense_time ? ` · ${row.expense_time}` : ''}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <span className="text-[15px] font-medium text-white tabular-nums">
                        {row.currency} {Number(row.amount).toFixed(2)}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEdit(row)}
                          aria-label={`Edit ${row.item}`}
                          className="p-1.5 rounded-md text-[#686c76] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(row.id)}
                          aria-label={`Delete ${row.item}`}
                          className="p-1.5 rounded-md text-[#686c76] hover:text-red-400 hover:bg-white/[0.06] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
