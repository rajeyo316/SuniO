import React from 'react';
import {
  Bell,
  ChevronDown,
  Globe,
  HandCoins,
  Home,
  Inbox,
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
import {
  APP_LANGUAGES,
  type AppLanguage,
  type Conversation,
  type UserProfile,
  type WorkspaceSection,
} from '../types';
import { AreyoLogo, MorphSidebarToggle } from './Two26Motion';

interface SidebarProps {
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  onNewConversation: () => void;
  conversations: Conversation[];
  activeConversationId: number | null;
  onSelectConversation: (id: number) => void;
  onDeleteConversation: (id: number) => void;
  inboxUnreadCount: number;
  language: AppLanguage;
  onChangeLanguage: (lang: AppLanguage) => void;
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
  { id: 'inbox', label: 'Inbox', icon: Inbox },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  onNewConversation,
  conversations,
  activeConversationId,
  onSelectConversation,
  onDeleteConversation,
  inboxUnreadCount,
  language,
  onChangeLanguage,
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
    isCompact: boolean
  ) => {
    const isActive = activeSection === id;
    const badgeCount = id === 'inbox' ? inboxUnreadCount : 0;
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
            ? 'bg-[#303030] text-white'
            : 'text-[#b4b4b4] hover:text-white hover:bg-[#262626]'
        }`}
      >
        <div className="relative shrink-0">
          <Icon
            className={`w-[17px] h-[17px] stroke-[1.65] transition-colors ${
              isActive ? 'text-[#2F6BFF]' : 'text-current group-hover:text-white'
            }`}
          />
          {isCompact && badgeCount > 0 && (
            <span
              aria-label={`${badgeCount} unread`}
              className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-[#2F6BFF]"
            />
          )}
        </div>
        {!isCompact && (
          <span className="flex-1 text-left text-[13.5px] font-medium truncate">{label}</span>
        )}
        {!isCompact && badgeCount > 0 && (
          <span className="text-[11.5px] font-medium text-[#87CEFA] tabular-nums">
            {badgeCount > 99 ? '99+' : badgeCount}
          </span>
        )}
        {isActive && (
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
        className={`app-sidebar text-white select-none ${
          isCompact ? 'is-collapsed' : ''
        } ${mobileOpen ? 'is-open' : ''}`}
      >
        {/* Frozen Header: AreyO Logo + Morphing Toggle */}
        <div
          className={`shrink-0 flex items-center h-12 pb-3 mb-3 border-b border-[#383838] ${
            isCompact ? 'justify-center px-0' : 'justify-between px-1'
          }`}
        >
          {!isCompact && (
            <button
              type="button"
              onClick={() => handleNavClick('home')}
              className="cursor-pointer focus:outline-none"
            >
              <AreyoLogo />
            </button>
          )}
          {mobileOpen ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="md:hidden w-9 h-9 rounded-lg flex items-center justify-center text-[#b4b4b4] hover:text-white hover:bg-[#262626] cursor-pointer"
            >
              <X className="w-5 h-5 stroke-[1.6]" />
            </button>
          ) : (
            <MorphSidebarToggle collapsed={collapsed} onClick={onToggleCollapse} />
          )}
        </div>

        {/* Frozen Top Actions: ONLY New Conversation & Home */}
        <div className="shrink-0 pb-3 mb-2 space-y-1.5 border-b border-[#383838]">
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
                ? 'border-[#2F6BFF]/70 bg-[#2F6BFF]/15 text-white'
                : 'border-[#383838] bg-[#303030] hover:border-[#2F6BFF]/60 hover:bg-[#262626] text-white'
            }`}
          >
            <MessageSquarePlus className="w-4 h-4 text-[#2F6BFF] shrink-0 stroke-[1.75]" />
            {!isCompact && (
              <span className="text-[13.5px] font-medium text-white truncate">
                New Conversation
              </span>
            )}
          </button>

          {renderNavButton('home', 'Home', Home, isCompact)}
        </div>

        {/* Scrollable Middle Area: Workspace Options + Visible Recent Conversations Panel */}
        <div className="sidebar-navigation py-1 space-y-4 pr-0.5">
          <nav className="space-y-0.5" aria-label="Workspace sections">
            {SCROLLABLE_NAV_ITEMS.map((item) =>
              renderNavButton(item.id, item.label, item.icon, isCompact)
            )}
          </nav>

          {/* Visible Recent Conversations Panel */}
          {!isCompact ? (
            <div className="rounded-xl border border-[#383838] bg-[#212121]/80 p-2.5">
              <div className="flex items-center justify-between px-1.5 pb-2 border-b border-[#383838]">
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
                            ? 'bg-[#303030] text-white border border-[#383838]'
                            : 'text-[#b4b4b4] hover:text-white hover:bg-[#262626] border border-transparent'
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
                className="w-10 h-10 rounded-lg flex items-center justify-center text-[#b4b4b4] hover:text-white hover:bg-[#262626] cursor-pointer"
              >
                <MessageSquare className="w-[17px] h-[17px] stroke-[1.6]" />
              </button>
            </div>
          )}
        </div>

        {/* Footer: Language Selector, Settings, User Profile */}
        <div className="sidebar-bottom space-y-1.5">
          <div
            className={`flex items-center rounded-lg bg-[#262626] border border-[#383838] ${
              isCompact ? 'justify-center h-9 px-0' : 'px-3 py-1.5 gap-2.5'
            }`}
            title={`Language: ${language}`}
          >
            <Globe className="w-4 h-4 text-[#b4b4b4] shrink-0 stroke-[1.6]" />
            {!isCompact && (
              <div className="relative flex-1 min-w-0">
                <select
                  value={language}
                  onChange={(e) => onChangeLanguage(e.target.value as AppLanguage)}
                  aria-label="App language"
                  className="w-full appearance-none bg-transparent text-[13px] text-white pr-5 focus:outline-none cursor-pointer"
                >
                  {APP_LANGUAGES.map((lang) => (
                    <option key={lang} value={lang} className="bg-[#171717] text-white">
                      {lang}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3.5 h-3.5 text-[#b4b4b4] pointer-events-none absolute right-0 top-1/2 -translate-y-1/2" />
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => handleNavClick('settings')}
            title="Settings"
            className={`w-full flex items-center gap-3 rounded-lg transition-colors cursor-pointer ${
              isCompact ? 'justify-center h-9 px-0' : 'px-3 py-2'
            } ${
              activeSection === 'settings'
                ? 'bg-[#303030] text-white'
                : 'text-[#b4b4b4] hover:text-white hover:bg-[#262626]'
            }`}
          >
            <Settings className="w-[17px] h-[17px] shrink-0 stroke-[1.6]" />
            {!isCompact && <span className="text-[13.5px] font-medium">Settings</span>}
          </button>

          <button
            type="button"
            onClick={() => handleNavClick('settings')}
            title={profile?.name ? profile.name : 'Set up profile'}
            className={`w-full flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-[#262626] transition-colors cursor-pointer ${
              isCompact ? 'justify-center px-0' : ''
            }`}
          >
            <div className="w-7 h-7 rounded-full bg-[#303030] border border-[#383838] flex items-center justify-center shrink-0">
              <User className="w-3.5 h-3.5 text-[#b4b4b4] stroke-[1.7]" />
            </div>
            {!isCompact && (
              <div className="min-w-0 text-left">
                <div className="text-[13px] font-medium text-white truncate">
                  {profile?.name ? profile.name : 'Your Profile'}
                </div>
                <div className="text-[11px] text-[#b4b4b4] truncate">
                  {profile?.name ? profile.currency || 'INR' : 'Add your name'}
                </div>
              </div>
            )}
          </button>
        </div>
      </aside>
    </>
  );
}
