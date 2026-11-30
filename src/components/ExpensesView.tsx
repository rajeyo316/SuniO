import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, Loader2, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import { formatCurrencyLabel } from '../lib/utils';
import type { ExpenseRecord } from '../types';
import { MagneticButton, SplitHeading } from './SunioMotion';

interface ExpensesViewProps {
  items: ExpenseRecord[];
  total: number;
  byCategory: Record<string, number>;
  defaultCurrency: string;
  highlightId?: number | null;
  isLoading?: boolean;
  loadError?: string | null;
  onRefresh?: () => Promise<void>;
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
  isLoading = false,
  loadError = null,
  onRefresh,
  onUpdated,
}: ExpensesViewProps) {
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [showAdd, setShowAdd] = useState(false);
  const [newItem, setNewItem] = useState('');
  const [newAmount, setNewAmount] = useState('');
  const [newCategory, setNewCategory] = useState('Food & Dining');
  const [newDate, setNewDate] = useState(new Date().toISOString().slice(0, 10));
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<{
    item: string;
    amount: string;
    quantity: string;
    unit: string;
    unitPrice: string;
    category: string;
    date: string;
  }>({
    item: '',
    amount: '',
    quantity: '',
    unit: '',
    unitPrice: '',
    category: 'Other',
    date: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    if (onRefreshRef.current) {
      void onRefreshRef.current();
    }
  }, []);

  useEffect(() => {
    if (!highlightId) return;
    setSelectedCategory('All');
    setTimeout(() => {
      rowRefs.current[highlightId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, [highlightId]);

  const availableCategories = useMemo(() => {
    const presentByKey = new Map<string, string>();
    for (const row of items) {
      const cat = (row.category || '').trim();
      if (cat) {
        const key = cat.toLowerCase();
        if (!presentByKey.has(key)) presentByKey.set(key, cat);
      }
    }
    for (const [k, v] of Object.entries(byCategory || {})) {
      const cat = (k || '').trim();
      if (cat && v > 0) {
        const key = cat.toLowerCase();
        if (!presentByKey.has(key)) presentByKey.set(key, cat);
      }
    }
    const baseKeys = new Set(CATEGORIES.map((c) => c.toLowerCase()));
    const base = CATEGORIES.filter((cat) => cat === 'All' || presentByKey.has(cat.toLowerCase()));
    const extras = [...presentByKey.entries()]
      .filter(([key]) => !baseKeys.has(key))
      .map(([, label]) => label);
    return [...base, ...extras];
  }, [byCategory, items]);

  useEffect(() => {
    if (
      selectedCategory !== 'All' &&
      !availableCategories.some((c) => c.toLowerCase() === selectedCategory.toLowerCase())
    ) {
      setSelectedCategory('All');
    }
  }, [availableCategories, selectedCategory]);

  const filtered = useMemo(() => {
    if (selectedCategory === 'All') return items;
    const target = selectedCategory.trim().toLowerCase();
    return items.filter((e) => (e.category || '').trim().toLowerCase() === target);
  }, [items, selectedCategory]);

  const filteredTotal = useMemo(
    () => filtered.reduce((acc, row) => acc + (Number(row.amount) || 0), 0),
    [filtered]
  );

  const displayCurrency = formatCurrencyLabel(items[0]?.currency || defaultCurrency);
  const inputCurrencyLabel = formatCurrencyLabel(defaultCurrency);

  const formatExpenseBreakdown = (row: ExpenseRecord): string | null => {
    const qty = typeof row.quantity === 'number' && row.quantity > 0 ? row.quantity : null;
    const unit = row.unit?.trim() || '';
    const unitPrice = typeof row.unit_price === 'number' && row.unit_price > 0 ? row.unit_price : null;
    const curLabel = formatCurrencyLabel(row.currency);
    const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
    const unitDisplay =
      unit && qty !== null && qty !== 1 && !['kg', 'g', 'ml', 'dozen'].includes(unit) && !unit.endsWith('s')
        ? unit === 'box'
          ? 'boxes'
          : `${unit}s`
        : unit;

    if (row.price_mode === 'unit' && qty && unitPrice) {
      const qtyStr = unitDisplay ? `${qty} ${unitDisplay}` : String(qty);
      const perUnitSuffix = unit ? `/${unit}` : ' each';
      return `${qtyStr} × ${curLabel} ${fmt(unitPrice)}${perUnitSuffix}`;
    }
    if (qty) {
      return unitDisplay ? `${qty} ${unitDisplay}` : `Qty ${qty}`;
    }
    return null;
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(newAmount);
    if (!newItem.trim() || !Number.isFinite(amt) || amt <= 0) return;
    setSubmitting(true);
    setActionError(null);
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
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Unable to save expense.');
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (row: ExpenseRecord) => {
    setEditingId(row.id);
    setEditForm({
      item: row.item,
      amount: String(row.amount),
      quantity: row.quantity ? String(row.quantity) : '',
      unit: row.unit || '',
      unitPrice: row.unit_price ? String(row.unit_price) : '',
      category: row.category,
      date: row.date,
    });
  };

  const handleSaveEdit = async (id: number) => {
    const qtyNum = editForm.quantity.trim() ? Number(editForm.quantity) : undefined;
    const unitPriceNum = editForm.unitPrice.trim() ? Number(editForm.unitPrice) : undefined;
    const hasUnitMode =
      typeof qtyNum === 'number' &&
      Number.isFinite(qtyNum) &&
      qtyNum > 0 &&
      typeof unitPriceNum === 'number' &&
      Number.isFinite(unitPriceNum) &&
      unitPriceNum > 0;
    const amt = hasUnitMode
      ? Number((Math.round(qtyNum! * Math.round(unitPriceNum! * 100)) / 100).toFixed(2))
      : Number(editForm.amount);
    if (!editForm.item.trim() || !Number.isFinite(amt) || amt <= 0) return;
    setActionError(null);
    try {
      const updated = await api.updateExpense(id, {
        item: editForm.item.trim(),
        amount: amt,
        quantity: qtyNum && Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : null,
        unit: editForm.unit.trim() || '',
        unit_price: hasUnitMode ? unitPriceNum : null,
        price_mode: hasUnitMode ? 'unit' : 'total',
        category: editForm.category,
        date: editForm.date,
      });
      onUpdated(updated);
      setEditingId(null);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Unable to update expense.');
    }
  };

  const handleDelete = async (id: number) => {
    setActionError(null);
    try {
      const updated = await api.deleteExpense(id);
      onUpdated(updated);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete expense.');
    }
  };

  return (
    <div className="max-w-[960px] mx-auto px-3.5 sm:px-8 py-5 sm:py-8 space-y-6 sm:space-y-8">
      {/* Header & Summary */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#121215] pb-5 sm:pb-6">
        <div>
          <p className="text-[12px] uppercase tracking-[0.12em] text-[#686c76] mb-1.5 sm:mb-2">
            Spending Ledger
          </p>
          <SplitHeading revealKey="expenses" className="text-[32px] sm:text-[46px] leading-[0.95] text-white">
            EXPENSES
          </SplitHeading>
        </div>

        <div className="flex flex-wrap items-center sm:items-end justify-between sm:justify-end gap-4 sm:gap-6">
          <div className="text-left sm:text-right">
            <div className="text-[12px] text-[#686c76]">
              {selectedCategory === 'All' ? 'Total Spent' : selectedCategory}
            </div>
            <div className="text-[24px] sm:text-[28px] font-medium text-white tabular-nums leading-tight">
              {displayCurrency} {(selectedCategory === 'All' ? total : filteredTotal).toFixed(2)}
            </div>
          </div>

          <MagneticButton type="button" onClick={() => setShowAdd((v) => !v)} className="min-h-[42px]">
            <Plus className="w-4 h-4" />
            Add Expense
          </MagneticButton>
        </div>
      </div>

      {/* Add Form */}
      {showAdd && (
        <form
          onSubmit={(e) => void handleAdd(e)}
          className="bg-[#030304] border border-[#121215] rounded-xl p-3.5 sm:p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3"
        >
          <input
            type="text"
            placeholder="Item or merchant"
            value={newItem}
            onChange={(e) => setNewItem(e.target.value)}
            required
            className="sm:col-span-2 bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
          />
          <input
            type="number"
            step="0.01"
            min="0.01"
            placeholder={`Amount (${inputCurrencyLabel})`}
            value={newAmount}
            onChange={(e) => setNewAmount(e.target.value)}
            required
            className="bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] tabular-nums focus:outline-none focus:border-[#2F6BFF]"
          />
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value)}
            className="bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white focus:outline-none focus:border-[#2F6BFF]"
          >
            {CATEGORIES.filter((c) => c !== 'All').map((c) => (
              <option key={c} value={c} className="bg-[#030304]">
                {c}
              </option>
            ))}
          </select>
          <div className="flex flex-col sm:flex-row lg:col-span-1 sm:col-span-2 gap-2">
            <input
              type="date"
              value={newDate}
              onChange={(e) => setNewDate(e.target.value)}
              className="flex-1 min-w-0 bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-2.5 sm:py-2 text-[13px] text-white focus:outline-none focus:border-[#2F6BFF]"
            />
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[42px] sm:min-h-0 px-4 py-2 rounded-lg bg-[#2F6BFF] text-white text-[13.5px] font-medium hover:bg-[#5A4CF5] transition-colors cursor-pointer shrink-0"
            >
              Save
            </button>
          </div>
        </form>
      )}

      {/* Category Filter Tabs */}
      {items.length > 0 && (
        <div className="flex items-center gap-1.5 scroll-fade scrollbar-none overflow-x-auto pb-1">
          {availableCategories.map((cat) => (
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

      {/* Table / Loading / Error / Empty State */}
      {isLoading && items.length === 0 ? (
        <div className="bg-[#030304] border border-[#121215] rounded-2xl p-10 text-center flex flex-col items-center gap-3">
          <Loader2 className="w-5 h-5 text-[#2F6BFF] animate-spin" />
          <p className="text-[14.5px] text-[#9ea3b0]">Loading expenses...</p>
        </div>
      ) : loadError && items.length === 0 ? (
        <div className="bg-[#030304] border border-red-500/25 rounded-2xl p-10 text-center">
          <p className="text-[16px] text-white font-medium">Could not load expenses.</p>
          <p className="mt-1.5 text-[14px] text-[#9ea3b0]">{loadError}</p>
        </div>
      ) : filtered.length === 0 ? (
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
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-6 gap-2.5 items-center">
                      <input
                        type="text"
                        value={editForm.item}
                        onChange={(e) => setEditForm((f) => ({ ...f, item: e.target.value }))}
                        placeholder="Item"
                        className="sm:col-span-2 bg-[#000000] border border-[#121215] rounded-md px-2.5 py-2 sm:py-1.5 text-[13.5px] text-white"
                      />
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={editForm.quantity}
                        onChange={(e) => {
                          const qStr = e.target.value;
                          const q = Number(qStr);
                          const up = Number(editForm.unitPrice);
                          const nextAmt =
                            qStr && Number.isFinite(q) && q > 0 && editForm.unitPrice && Number.isFinite(up) && up > 0
                              ? String(Number((Math.round(q * Math.round(up * 100)) / 100).toFixed(2)))
                              : editForm.amount;
                          setEditForm((f) => ({ ...f, quantity: qStr, amount: nextAmt }));
                        }}
                        placeholder="Qty"
                        className="bg-[#000000] border border-[#121215] rounded-md px-2.5 py-2 sm:py-1.5 text-[13.5px] text-white tabular-nums"
                      />
                      <input
                        type="text"
                        value={editForm.unit}
                        onChange={(e) => setEditForm((f) => ({ ...f, unit: e.target.value }))}
                        placeholder="Unit"
                        className="bg-[#000000] border border-[#121215] rounded-md px-2.5 py-2 sm:py-1.5 text-[13.5px] text-white"
                      />
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={editForm.unitPrice}
                        onChange={(e) => {
                          const upStr = e.target.value;
                          const up = Number(upStr);
                          const q = Number(editForm.quantity || '1');
                          const nextAmt =
                            upStr && Number.isFinite(up) && up > 0 && Number.isFinite(q) && q > 0
                              ? String(Number((Math.round(q * Math.round(up * 100)) / 100).toFixed(2)))
                              : editForm.amount;
                          setEditForm((f) => ({ ...f, unitPrice: upStr, amount: nextAmt }));
                        }}
                        placeholder={`Unit (${inputCurrencyLabel})`}
                        className="bg-[#000000] border border-[#121215] rounded-md px-2.5 py-2 sm:py-1.5 text-[13.5px] text-white tabular-nums"
                      />
                      <input
                        type="number"
                        step="0.01"
                        value={editForm.amount}
                        onChange={(e) =>
                          setEditForm((f) => ({ ...f, amount: e.target.value, unitPrice: '' }))
                        }
                        placeholder={`Total (${inputCurrencyLabel})`}
                        className="bg-[#000000] border border-[#121215] rounded-md px-2.5 py-2 sm:py-1.5 text-[13.5px] text-white tabular-nums"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <select
                        value={editForm.category}
                        onChange={(e) => setEditForm((f) => ({ ...f, category: e.target.value }))}
                        className="flex-1 sm:flex-initial min-w-[130px] bg-[#000000] border border-[#121215] rounded-md px-2.5 py-2 sm:py-1.5 text-[13px] text-white"
                      >
                        {CATEGORIES.filter((c) => c !== 'All').map((c) => (
                          <option key={c} value={c} className="bg-[#030304]">
                            {c}
                          </option>
                        ))}
                      </select>
                      <input
                        type="date"
                        value={editForm.date}
                        onChange={(e) => setEditForm((f) => ({ ...f, date: e.target.value }))}
                        className="flex-1 sm:flex-initial sm:w-36 bg-[#000000] border border-[#121215] rounded-md px-2 py-2 sm:py-1.5 text-[12px] text-white"
                      />
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleSaveEdit(row.id)}
                          className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-2 sm:p-1.5 rounded-md bg-[#2F6BFF] text-white inline-flex items-center justify-center cursor-pointer"
                          aria-label="Save expense"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-2 sm:p-1.5 rounded-md text-[#686c76] hover:text-white inline-flex items-center justify-center cursor-pointer"
                          aria-label="Cancel edit"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
                        <span className="text-[14.5px] font-medium text-white break-words">{row.item}</span>
                        {formatExpenseBreakdown(row) && (
                          <span className="text-[12px] text-[#87CEFA]/90 tabular-nums shrink-0">
                            {formatExpenseBreakdown(row)}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 text-[12.5px] text-[#686c76] flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span>{row.category}</span>
                        <span>·</span>
                        <span className="tabular-nums">
                          {row.date}
                          {row.expense_time ? ` · ${row.expense_time}` : ''}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between sm:justify-end gap-3 sm:gap-4 shrink-0">
                      <span className="text-[15px] font-medium text-white tabular-nums">
                        {formatCurrencyLabel(row.currency)} {Number(row.amount).toFixed(2)}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEdit(row)}
                          aria-label={`Edit ${row.item}`}
                          className="p-2.5 sm:p-1.5 rounded-md text-[#686c76] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                        >
                          <Pencil className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(row.id)}
                          aria-label={`Delete ${row.item}`}
                          className="p-2.5 sm:p-1.5 rounded-md text-[#686c76] hover:text-red-400 hover:bg-white/[0.06] cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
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
