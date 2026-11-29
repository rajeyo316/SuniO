import React from 'react';
import {
  Bell,
  HandCoins,
  Home,
  Lightbulb,
  MessageSquare,
  MessageSquarePlus,
  Receipt,
  Settings,
  ShoppingBasket,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type {
  Conversation,
  UserProfile,
  WorkspaceSection,
} from '../types';
import { SunioLogo, MorphSidebarToggle } from './SunioMotion';

interface SidebarProps {
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  onNewConversation: () => void;
  conversations: Conversation[];
  activeConversationId: number | null;
  onSelectConversation: (id: number) => void;
  onDeleteConversation: (id: number) => void;
  profile: UserProfile | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const SCROLLABLE_NAV_ITEMS: Array<{
  id: WorkspaceSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'expenses', label: 'Expenses', icon: Receipt },
  { id: 'reminders', label: 'Reminders', icon: Bell },
  { id: 'grocery', label: 'Grocery', icon: ShoppingBasket },
  { id: 'money_lent', label: 'Money Lent', icon: HandCoins },
  { id: 'thoughts', label: 'Thoughts', icon: Lightbulb },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  onNewConversation,
  conversations,
  activeConversationId,
  onSelectConversation,
  onDeleteConversation,
  profile,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const handleNavClick = (section: WorkspaceSection) => {
    onSelectSection(section);
    onCloseMobile();
  };

  const renderNavButton = (
    id: WorkspaceSection,
    label: string,
    Icon: React.ComponentType<{ className?: string }>,
    isCompact: boolean,
    neutralActive = false
  ) => {
    const isActive = activeSection === id;
    return (
      <button
        key={id}
        type="button"
        onClick={() => handleNavClick(id)}
        title={label}
        className={`group relative w-full flex items-center gap-3 rounded-lg transition-colors cursor-pointer ${
          isCompact ? 'justify-center h-10 px-0' : 'px-3 py-2'
        } ${
          isActive
            ? neutralActive
              ? 'bg-[#121212] text-white border border-[#1f1f1f]'
              : 'bg-[#121212] text-white'
            : neutralActive
              ? 'text-[#b4b4b4] hover:text-white hover:bg-[#0d0d0d] border border-transparent'
              : 'text-[#b4b4b4] hover:text-white hover:bg-[#0d0d0d]'
        }`}
      >
        <div className="relative shrink-0">
          <Icon
            className={`w-[17px] h-[17px] stroke-[1.65] transition-colors ${
              isActive
                ? neutralActive
                  ? 'text-white'
                  : 'text-[#2F6BFF]'
                : 'text-current group-hover:text-white'
            }`}
          />
        </div>
        {!isCompact && (
          <span className="flex-1 text-left text-[13.5px] font-medium truncate">{label}</span>
        )}
        {isActive && !neutralActive && (
          <span
            aria-hidden="true"
            className="absolute left-0 top-2 bottom-2 w-[2px] rounded-full bg-[#2F6BFF]"
          />
        )}
      </button>
    );
  };

  const isCompact = !mobileOpen && collapsed;

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-[90] md:hidden bg-black/65 backdrop-blur-xs"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        className={`app-sidebar bg-[#000000] text-white select-none ${
          isCompact ? 'is-collapsed' : ''
        } ${mobileOpen ? 'is-open' : ''}`}
      >
        {/* Frozen Header: Sunio Logo + Morphing Toggle */}
        <div
          className={`shrink-0 flex items-center min-h-12 pb-3 mb-3 border-b border-[#1f1f1f] ${
            isCompact ? 'justify-center px-0' : 'justify-between pl-2.5 pr-1'
          }`}
        >
          <button
            type="button"
            onClick={() => handleNavClick('home')}
            className="cursor-pointer focus:outline-none flex items-center"
            aria-label="Sunio Home"
          >
            <SunioLogo compact={isCompact} />
          </button>
          {mobileOpen ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="md:hidden w-9 h-9 rounded-lg flex items-center justify-center text-[#b4b4b4] hover:text-white hover:bg-[#121212] cursor-pointer"
            >
              <X className="w-5 h-5 stroke-[1.6]" />
            </button>
          ) : (
            <MorphSidebarToggle collapsed={collapsed} onClick={onToggleCollapse} />
          )}
        </div>

        {/* Frozen Top Actions: ONLY New Conversation & Home */}
        <div className="shrink-0 pb-3 mb-2 space-y-1.5 border-b border-[#1f1f1f]">
          <button
            type="button"
            onClick={() => {
              onNewConversation();
              onCloseMobile();
            }}
            title="New Conversation"
            className={`w-full flex items-center gap-3 rounded-xl border transition-colors cursor-pointer ${
              isCompact ? 'justify-center h-10 px-0' : 'px-3 py-2.5'
            } ${
              activeSection === 'conversation' && activeConversationId === null
                ? 'border-[#1f1f1f] bg-[#121212] text-white'
                : 'border-[#1f1f1f] bg-[#0a0a0a] hover:border-[#2a2a2a] hover:bg-[#141414] text-white'
            }`}
          >
            <MessageSquarePlus
              className={`w-4 h-4 shrink-0 stroke-[1.75] ${
                activeSection === 'conversation' && activeConversationId === null
                  ? 'text-white'
                  : 'text-[#b4b4b4]'
              }`}
            />
            {!isCompact && (
              <span className="text-[13.5px] font-medium text-white truncate">
                New Conversation
              </span>
            )}
          </button>

          {renderNavButton('home', 'Home', Home, isCompact, true)}
        </div>

        {/* Scrollable Middle Area: Workspace Options + Visible Recent Conversations Panel */}
        <div className="sidebar-navigation scroll-fade scrollbar-none py-1 space-y-4 pr-0.5">
          <nav className="space-y-0.5" aria-label="Workspace sections">
            {SCROLLABLE_NAV_ITEMS.map((item) =>
              renderNavButton(item.id, item.label, item.icon, isCompact)
            )}
          </nav>

          {/* Visible Recent Conversations Panel */}
          {!isCompact ? (
            <div className="rounded-xl border border-[#1f1f1f] bg-[#050505] p-2.5">
              <div className="flex items-center justify-between px-1.5 pb-2 border-b border-[#1f1f1f]">
                <span className="text-[11px] uppercase tracking-[0.12em] text-[#b4b4b4] font-medium">
                  Recent Conversations
                </span>
                <span className="text-[11px] text-[#b4b4b4] tabular-nums">
                  {conversations.length}
                </span>
              </div>

              <div className="mt-1.5 space-y-0.5">
                {conversations.length === 0 ? (
                  <p className="px-2 py-2.5 text-[12px] text-[#b4b4b4] leading-relaxed">
                    Start a new conversation to save your chat history here.
                  </p>
                ) : (
                  conversations.map((conv) => {
                    const isSelected =
                      activeSection === 'conversation' && activeConversationId === conv.id;
                    return (
                      <div
                        key={conv.id}
                        className={`group flex items-center justify-between rounded-lg px-2 py-1.5 transition-colors ${
                          isSelected
                            ? 'bg-[#121212] text-white border border-[#1f1f1f]'
                            : 'text-[#b4b4b4] hover:text-white hover:bg-[#0d0d0d] border border-transparent'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectConversation(conv.id);
                            onCloseMobile();
                          }}
                          className="flex-1 flex items-center gap-2 text-left text-[12.5px] truncate cursor-pointer pr-1"
                        >
                          <MessageSquare className="w-3.5 h-3.5 shrink-0 text-[#b4b4b4]" />
                          <span className="truncate">{conv.title}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteConversation(conv.id)}
                          aria-label={`Delete conversation ${conv.title}`}
                          className="opacity-0 group-hover:opacity-100 text-[#b4b4b4] hover:text-white transition-opacity cursor-pointer p-1"
                        >
                          <Trash2 className="w-3 h-3 stroke-[1.6]" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={onToggleCollapse}
                title="Expand to view recent conversations"
                className="w-10 h-10 rounded-lg flex items-center justify-center text-[#b4b4b4] hover:text-white hover:bg-[#121212] cursor-pointer"
              >
                <MessageSquare className="w-[17px] h-[17px] stroke-[1.6]" />
              </button>
            </div>
          )}
        </div>

        {/* Footer: User Profile + Settings Icon */}
        <div
          className={`sidebar-bottom ${
            isCompact
              ? 'flex flex-col items-center gap-1.5'
              : 'flex items-center justify-between gap-2'
          }`}
        >
          <button
            type="button"
            onClick={() => handleNavClick('settings')}
            title={profile?.name ? profile.name : 'Set up profile'}
            className={`flex items-center gap-3 rounded-lg hover:bg-[#0d0d0d] transition-colors cursor-pointer ${
              isCompact ? 'justify-center w-10 h-10 p-0' : 'flex-1 min-w-0 px-2 py-2'
            }`}
          >
            <div className="w-7 h-7 rounded-full bg-[#0a0a0a] border border-[#1f1f1f] flex items-center justify-center shrink-0">
              <User className="w-3.5 h-3.5 text-[#b4b4b4] stroke-[1.7]" />
            </div>
            {!isCompact && (
              <div className="min-w-0 text-left">
                <div className="text-[13px] font-medium text-white truncate">
                  {profile?.name ? profile.name : 'Your Profile'}
                </div>
              </div>
            )}
          </button>

          <button
            type="button"
            onClick={() => handleNavClick('settings')}
            aria-label="Settings"
            title="Settings"
            className={`shrink-0 flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
              isCompact ? 'w-10 h-10' : 'w-9 h-9'
            } ${
              activeSection === 'settings'
                ? 'bg-[#121212] text-[#2F6BFF]'
                : 'text-[#b4b4b4] hover:text-white hover:bg-[#121212]'
            }`}
          >
            <Settings className="w-[17px] h-[17px] stroke-[1.7]" />
          </button>
        </div>
      </aside>
    </>
  );
}
