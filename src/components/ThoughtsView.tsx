import React, { useEffect, useRef, useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import type { ThoughtRecord } from '../types';
import { MagneticButton, SplitHeading } from './SunioMotion';

interface ThoughtsViewProps {
  items: ThoughtRecord[];
  highlightId?: number | null;
  onUpdated: (items: ThoughtRecord[]) => void;
}

export function ThoughtsView({ items, highlightId, onUpdated }: ThoughtsViewProps) {
  const [content, setContent] = useState('');
  const [topic, setTopic] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editTopic, setEditTopic] = useState('');
  const rowRefs = useRef<Record<number, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!highlightId) return;
    setTimeout(() => {
      rowRefs.current[highlightId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, [highlightId]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    const updated = await api.addThought({
      content: content.trim(),
      topic: topic.trim() || 'General',
    });
    onUpdated(updated);
    setContent('');
    setTopic('');
  };

  const handleSaveEdit = async (id: number) => {
    if (!editContent.trim()) return;
    const updated = await api.updateThought(id, {
      content: editContent.trim(),
      topic: editTopic.trim() || 'General',
    });
    onUpdated(updated);
    setEditingId(null);
  };

  const handleDelete = async (id: number) => {
    const updated = await api.deleteThought(id);
    onUpdated(updated);
  };

  return (
    <div className="max-w-[960px] mx-auto px-3.5 sm:px-8 py-5 sm:py-8 space-y-6 sm:space-y-7">
      <div className="border-b border-[#121215] pb-5 sm:pb-6">
        <p className="text-[12px] uppercase tracking-[0.12em] text-[#686c76] mb-1.5 sm:mb-2">
          Notes &amp; Reflections
        </p>
        <SplitHeading revealKey="thoughts" className="text-[32px] sm:text-[46px] leading-[0.95] text-white">
          THOUGHTS
        </SplitHeading>
      </div>

      <form
        onSubmit={(e) => void handleAdd(e)}
        className="flex flex-col sm:flex-row gap-2.5 bg-[#030304] border border-[#121215] rounded-xl p-3"
      >
        <input
          type="text"
          placeholder="Capture a note or thought..."
          value={content}
          onChange={(e) => setContent(e.target.value)}
          required
          className="flex-1 bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
        />
        <input
          type="text"
          placeholder="Topic (optional)"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          className="sm:w-40 bg-[#000000] border border-[#121215] rounded-lg px-3 py-2.5 sm:py-2 text-[14px] text-white placeholder:text-[#686c76] focus:outline-none focus:border-[#2F6BFF]"
        />
        <MagneticButton type="submit" className="min-h-[42px] justify-center">
          <Plus className="w-4 h-4" />
          Save Note
        </MagneticButton>
      </form>

      {items.length === 0 ? (
        <div className="bg-[#030304] border border-[#121215] rounded-2xl p-10 text-center">
          <p className="text-[16px] text-white font-medium">No thoughts saved yet.</p>
          <p className="mt-1.5 text-[14px] text-[#686c76]">
            Speak anything you want SuniO to remember that isn&apos;t an expense, reminder, or list item.
          </p>
        </div>
      ) : (
        <div className="bg-[#030304] border border-[#121215] rounded-xl divide-y divide-[#121215]">
          {items.map((row) => {
            const isHighlighted = highlightId === row.id;
            const isEditing = editingId === row.id;
            return (
              <div
                key={row.id}
                ref={(el) => {
                  rowRefs.current[row.id] = el;
                }}
                className={`px-4 py-4 transition-colors ${
                  isHighlighted ? 'bg-[#2F6BFF]/10' : 'hover:bg-[#050506]'
                }`}
              >
                {isEditing ? (
                  <div className="space-y-2.5">
                    <textarea
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      rows={2}
                      className="w-full bg-[#000000] border border-[#121215] rounded-lg px-3 py-2 text-[14px] text-white scroll-fade scrollbar-none"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <input
                        type="text"
                        value={editTopic}
                        onChange={(e) => setEditTopic(e.target.value)}
                        placeholder="Topic"
                        className="w-full sm:w-44 bg-[#000000] border border-[#121215] rounded-lg px-2.5 py-2 sm:py-1.5 text-[13px] text-white"
                      />
                      <div className="flex items-center gap-2 ml-auto">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-2 sm:p-1.5 rounded-md text-[#686c76] hover:text-white inline-flex items-center justify-center cursor-pointer"
                          aria-label="Cancel edit"
                        >
                          <X className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSaveEdit(row.id)}
                          className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-2 sm:p-1.5 rounded-md bg-[#2F6BFF] text-white inline-flex items-center justify-center cursor-pointer"
                          aria-label="Save thought"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3 sm:gap-4">
                    <div className="min-w-0">
                      <p className="text-[14.5px] text-white leading-relaxed break-words">{row.content}</p>
                      <div className="mt-1.5 text-[12.5px] text-[#686c76] flex flex-wrap items-center gap-2 tabular-nums">
                        <span>{row.topic}</span>
                        <span>·</span>
                        <span>{new Date(row.created_at).toLocaleDateString()}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(row.id);
                          setEditContent(row.content);
                          setEditTopic(row.topic);
                        }}
                        aria-label="Edit thought"
                        className="p-2.5 sm:p-1.5 rounded-md text-[#686c76] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                      >
                        <Pencil className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(row.id)}
                        aria-label="Delete thought"
                        className="p-2.5 sm:p-1.5 rounded-md text-[#686c76] hover:text-red-400 hover:bg-white/[0.06] cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                      </button>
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
