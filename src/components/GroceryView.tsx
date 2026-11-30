import React, { useEffect, useRef, useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import type { GroceryRecord } from '../types';
import { MagneticButton, SplitHeading } from './SunioMotion';

interface GroceryViewProps {
  items: GroceryRecord[];
  highlightId?: number | null;
  onUpdated: (items: GroceryRecord[]) => void;
}

export function GroceryView({ items, highlightId, onUpdated }: GroceryViewProps) {
  const [item, setItem] = useState('');
  const [quantity, setQuantity] = useState('');
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!highlightId) return;
    setTimeout(() => {
      rowRefs.current[highlightId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, [highlightId]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item.trim()) return;
    const updated = await api.addGrocery({ item: item.trim(), quantity: quantity.trim() });
    onUpdated(updated);
    setItem('');
    setQuantity('');
  };

  const handleToggle = async (g: GroceryRecord) => {
    const updated = await api.updateGrocery(g.id, { completed: !g.completed });
    onUpdated(updated);
  };

  const handleDelete = async (id: number) => {
    const updated = await api.deleteGrocery(id);
    onUpdated(updated);
  };

  const pendingCount = items.filter((g) => !g.completed).length;

  return (
    <div className="max-w-[960px] mx-auto px-3.5 sm:px-8 py-5 sm:py-8 space-y-6 sm:space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 sm:gap-4 border-b border-[#121215] pb-5 sm:pb-6">
        <div>
          <p className="text-[12px] uppercase tracking-[0.12em] text-[#686c76] mb-1.5 sm:mb-2">
            Shopping List
          </p>
          <SplitHeading revealKey="grocery" className="text-[32px] sm:text-[46px] leading-[0.95] text-white">
            GROCERY
          </SplitHeading>
        </div>

        <div className="text-[14px] text-[#686c76] tabular-nums">
          {pendingCount} remaining
        </div>
      </div>

      {/* Quick Add */}
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="flex flex-col sm:flex-row gap-2.5 bg-[#030304] border border-[#121215] rounded-xl p-3"
      >
        <input
          type="text"
          placeholder="Add item (e.g. Milk, Tomatoes, Coffee)"
          value={item}
          onChange={(e) => setItem(e.target.value)}
          required
          className="flex-1 bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
        />
        <input
          type="text"
          placeholder="Quantity (optional)"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          className="sm:w-40 bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
        />
        <MagneticButton type="submit" className="min-h-[42px] justify-center">
          <Plus className="w-4 h-4" />
          Add Item
        </MagneticButton>
      </form>

      {items.length === 0 ? (
        <div className="bg-[#030304] border border-[#121215] rounded-2xl p-10 text-center">
          <p className="text-[16px] text-white font-medium">Your grocery list is empty.</p>
          <p className="mt-1.5 text-[14px] text-[#686c76]">
            Say &ldquo;Add milk, eggs, and sourdough bread to grocery&rdquo; to add multiple items at once.
          </p>
        </div>
      ) : (
        <div className="bg-[#030304] border border-[#121215] rounded-xl divide-y divide-[#121215]">
          {items.map((g) => {
            const isHighlighted = highlightId === g.id;
            return (
              <div
                key={g.id}
                ref={(el) => {
                  rowRefs.current[g.id] = el;
                }}
                className={`px-3.5 sm:px-4 py-3.5 flex items-center justify-between gap-3 sm:gap-4 transition-colors ${
                  isHighlighted ? 'bg-[#2F6BFF]/10' : 'hover:bg-[#050506]'
                }`}
              >
                <div className="flex items-center gap-3 sm:gap-3.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => void handleToggle(g)}
                    aria-label={`Toggle ${g.item}`}
                    className={`w-6 h-6 sm:w-5 sm:h-5 rounded-md border flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
                      g.completed
                        ? 'bg-[#2F6BFF] border-[#2F6BFF] text-white'
                        : 'border-white/25 hover:border-[#2F6BFF]'
                    }`}
                  >
                    {Boolean(g.completed) && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                  </button>

                  <div className="min-w-0 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                    <span
                      className={`text-[14.5px] font-medium break-words ${
                        g.completed ? 'line-through text-[#686c76]' : 'text-white'
                      }`}
                    >
                      {g.item}
                    </span>
                    {g.quantity && (
                      <span className="text-[13px] text-[#686c76] shrink-0">· {g.quantity}</span>
                    )}
                    {g.needed_date && (
                      <span className="text-[12px] text-[#87CEFA] shrink-0 tabular-nums">
                        · Need by {g.needed_date}
                      </span>
                    )}
                    {g.category && g.category !== 'General' && g.category !== 'Groceries' && (
                      <span className="text-[12px] text-[#686c76] shrink-0">· {g.category}</span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void handleDelete(g.id)}
                  aria-label={`Remove ${g.item}`}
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
