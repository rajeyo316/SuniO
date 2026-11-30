import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  ChevronsUpDown,
  HandCoins,
  Home,
  Inbox,
  Lightbulb,
  LogIn,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Receipt,
  Search,
  Settings,
  ShoppingBasket,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import { api } from '../lib/api';
import type { Conversation, UserProfile, WorkspaceSection } from '../types';
import { useFirebaseAuth } from './FirebaseProvider';
import { SunioLogo } from './SunioMotion';

export interface AppSidebarProps {
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  onNewConversation: () => void;
  conversations: Conversation[];
  activeConversationId: number | null;
  onSelectConversation: (id: number) => void;
  onDeleteConversation: (id: number) => void;
  profile: UserProfile | null;
  inboxUnreadCount?: number;
}

const WORKSPACE_NAV_ITEMS: Array<{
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

function getProfileInitials(name?: string | null): string {
  const clean = (name || '').trim();
  if (!clean) return '';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

export function AppSidebar({
  activeSection,
  onSelectSection,
  onNewConversation,
  conversations,
  activeConversationId,
  onSelectConversation,
  onDeleteConversation,
  profile,
  inboxUnreadCount = 0,
}: AppSidebarProps) {
  const { user, signIn, signOut } = useFirebaseAuth();
  const { state, isMobile, setOpen, setOpenMobile } = useSidebar();
  const isCollapsed = state === 'collapsed' && !isMobile;

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [remoteSearchResults, setRemoteSearchResults] = useState<Conversation[] | null>(null);
  const [isSearchingRemote, setIsSearchingRemote] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isCollapsed && isSearchOpen) {
      setIsSearchOpen(false);
      setSearchQuery('');
      setRemoteSearchResults(null);
    }
  }, [isCollapsed, isSearchOpen]);

  useEffect(() => {
    if (!isSearchOpen || isCollapsed) return;
    const raf = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isSearchOpen, isCollapsed]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        if (isMobile) {
          setOpenMobile(true);
          setIsSearchOpen(true);
          return;
        }
        if (isCollapsed) {
          setOpen(true);
        }
        setIsSearchOpen(true);
        window.requestAnimationFrame(() => {
          searchInputRef.current?.focus();
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCollapsed, isMobile, setOpen, setOpenMobile]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!isSearchOpen || !trimmed) {
      setRemoteSearchResults(null);
      setIsSearchingRemote(false);
      return;
    }

    let cancelled = false;
    setIsSearchingRemote(true);
    const timer = window.setTimeout(() => {
      void api
        .searchConversations(trimmed)
        .then((rows) => {
          if (!cancelled) {
            setRemoteSearchResults(rows);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setRemoteSearchResults(null);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setIsSearchingRemote(false);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isSearchOpen, searchQuery]);

  const localFilteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((conv) => conv.title.toLowerCase().includes(q));
  }, [conversations, searchQuery]);

  const displayedSearchResults = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return [];
    if (remoteSearchResults) {
      const seen = new Set(remoteSearchResults.map((c) => c.id));
      const extras = localFilteredConversations.filter((c) => !seen.has(c.id));
      return [...remoteSearchResults, ...extras];
    }
    return localFilteredConversations;
  }, [searchQuery, remoteSearchResults, localFilteredConversations]);

  const handleToggleSearch = () => {
    if (isSearchOpen) {
      setIsSearchOpen(false);
      setSearchQuery('');
      setRemoteSearchResults(null);
    } else {
      setIsSearchOpen(true);
    }
  };

  const handleSelectSearchResult = (id: number) => {
    onSelectConversation(id);
    setIsSearchOpen(false);
    setSearchQuery('');
    setRemoteSearchResults(null);
    if (isMobile) setOpenMobile(false);
  };

  const handleNavClick = (section: WorkspaceSection) => {
    onSelectSection(section);
    if (isMobile) setOpenMobile(false);
  };

  const handleNewChat = () => {
    onNewConversation();
    if (isMobile) setOpenMobile(false);
  };

  const displayName = profile?.name?.trim() || user?.displayName?.trim() || 'Your Profile';
  const initials = getProfileInitials(profile?.name || user?.displayName);

  return (
    <Sidebar collapsible="icon">
      {/* Header: Sunio Primary Logo + Search & Sidebar Toggle (collapsed shows symbol only, hover smoothly reveals white toggle) */}
      <SidebarHeader
        className={`!flex-row items-center border-b border-[#121215] h-14 min-h-14 !py-0 ${
          isCollapsed ? 'justify-center !px-2' : 'justify-between gap-2 !pl-[9px] !pr-2.5'
        }`}
      >
        {isCollapsed ? (
          <div className="group/symbol relative flex h-10 w-12 items-center justify-center rounded-xl">
            <button
              type="button"
              onClick={handleNewChat}
              tabIndex={-1}
              className="flex h-full w-full items-center justify-center cursor-pointer focus:outline-none transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] opacity-100 scale-100 group-hover/symbol:opacity-0 group-hover/symbol:scale-75 group-focus-within/symbol:opacity-0 group-focus-within/symbol:scale-75"
              aria-label="Sunio New Conversation"
            >
              <SunioLogo compact />
            </button>
            <SidebarTrigger className="absolute inset-0 m-auto h-9 w-9 rounded-xl opacity-0 scale-75 pointer-events-none transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover/symbol:opacity-100 group-hover/symbol:scale-100 group-hover/symbol:pointer-events-auto group-focus-within/symbol:opacity-100 group-focus-within/symbol:scale-100 group-focus-within/symbol:pointer-events-auto focus-visible:opacity-100 focus-visible:scale-100 focus-visible:pointer-events-auto bg-[#070709] border-white/[0.14] hover:bg-white/[0.12] hover:border-white/[0.24]" />
          </div>
        ) : (
          <>
            <button
              type="button"
              onClick={handleNewChat}
              className="cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2F6BFF]/60 rounded-md h-9 flex items-center justify-start min-w-0 transition-opacity duration-150 hover:opacity-85"
              aria-label="Sunio New Conversation"
            >
              <SunioLogo compact={false} />
            </button>
            <div className="flex items-center gap-1 shrink-0 mr-8 md:mr-0">
              <button
                type="button"
                onClick={handleToggleSearch}
                aria-label="Search chats"
                aria-expanded={isSearchOpen}
                title="Search chats (⌘K)"
                className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2F6BFF]/60 ${
                  isSearchOpen
                    ? 'bg-white/[0.12] text-white border-white/[0.22]'
                    : 'text-[#a1a5b0] hover:text-white hover:bg-white/[0.1] border-transparent hover:border-white/[0.16]'
                }`}
              >
                <Search className="w-[15.5px] h-[15.5px] stroke-[1.85]" />
              </button>
              <SidebarTrigger className="hidden md:inline-flex shrink-0" />
            </div>
          </>
        )}
      </SidebarHeader>

      {isSearchOpen && !isCollapsed && (
        <div className="border-b border-[#121215] bg-[#020203] px-2.5 py-2 shrink-0">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 w-3.5 h-3.5 text-[#686c76]" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  if (searchQuery) {
                    setSearchQuery('');
                    setRemoteSearchResults(null);
                  } else {
                    setIsSearchOpen(false);
                  }
                }
              }}
              placeholder="Search chats..."
              aria-label="Search chats"
              className="h-8 w-full rounded-lg border border-[#1a1a20] bg-[#060608] pl-8 pr-7 text-[12.5px] text-white placeholder:text-[#686c76] focus:border-[#2F6BFF]/70 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                if (searchQuery) {
                  setSearchQuery('');
                  setRemoteSearchResults(null);
                  searchInputRef.current?.focus();
                } else {
                  setIsSearchOpen(false);
                }
              }}
              aria-label={searchQuery ? 'Clear search' : 'Close search'}
              className="absolute right-1.5 flex h-5 w-5 items-center justify-center rounded text-[#686c76] hover:text-white hover:bg-white/[0.08] cursor-pointer"
            >
              <X className="w-3 h-3 stroke-[1.9]" />
            </button>
          </div>

          {searchQuery.trim().length > 0 && (
            <div className="mt-2 max-h-56 overflow-y-auto scrollbar-none space-y-0.5">
              {displayedSearchResults.length === 0 ? (
                <p className="px-2 py-2 text-[12px] text-[#686c76]">
                  {isSearchingRemote ? 'Searching chats...' : `No chats found for "${searchQuery.trim()}"`}
                </p>
              ) : (
                displayedSearchResults.map((conv) => {
                  const isSelected =
                    activeSection === 'conversation' && activeConversationId === conv.id;
                  return (
                    <button
                      key={`search-${conv.id}`}
                      type="button"
                      onClick={() => handleSelectSearchResult(conv.id)}
                      className={`w-full flex flex-col items-start gap-0.5 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer border ${
                        isSelected
                          ? 'bg-[#08080c] text-white border-[#1f222c]'
                          : 'text-[#c2c6d0] hover:bg-[#070709] hover:text-white border-transparent'
                      }`}
                    >
                      <div className="flex w-full items-center gap-2 min-w-0">
                        <MessageSquare className="w-3.5 h-3.5 shrink-0 text-[#686c76]" />
                        <span className="truncate text-[12.5px] font-medium">{conv.title}</span>
                      </div>
                      {conv.matched_snippet && (
                        <span className="pl-[22px] w-full truncate text-[11px] text-[#686c76]">
                          {conv.matched_snippet}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      <SidebarContent>
        {/* Top Actions Group: New Conversation & Home */}
        <SidebarGroup className="pt-1 pb-2">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                {(() => {
                  const isNewChatActive =
                    activeSection === 'conversation' && activeConversationId === null;
                  return (
                    <SidebarMenuButton
                      tooltip="New Conversation"
                      isActive={isNewChatActive}
                      onClick={handleNewChat}
                      className={`rounded-xl border ${
                        isNewChatActive
                          ? 'border-[#18181c] bg-[#070709] text-white'
                          : 'border-[#121215] bg-[#030304] hover:border-[#1e1e24] hover:bg-[#060608] text-white'
                      }`}
                    >
                      <MessageSquarePlus
                        className={`w-[17px] h-[17px] shrink-0 stroke-[1.65] transition-colors ${
                          isNewChatActive ? 'text-[#2F6BFF]' : 'text-[#8c919e]'
                        }`}
                      />
                      {!isCollapsed && (
                        <span className="flex-1 truncate font-medium text-white">
                          New Conversation
                        </span>
                      )}
                      {isNewChatActive && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-2 bottom-2 w-[2px] rounded-full bg-[#2F6BFF]"
                        />
                      )}
                    </SidebarMenuButton>
                  );
                })()}
              </SidebarMenuItem>

              <SidebarMenuItem>
                {(() => {
                  const isHomeActive = activeSection === 'home';
                  return (
                    <SidebarMenuButton
                      tooltip="Home"
                      isActive={isHomeActive}
                      onClick={() => handleNavClick('home')}
                      className="border border-transparent"
                    >
                      <Home
                        className={`w-[17px] h-[17px] shrink-0 stroke-[1.65] transition-colors ${
                          isHomeActive ? 'text-[#2F6BFF]' : 'text-current'
                        }`}
                      />
                      {!isCollapsed && <span className="flex-1 truncate">Home</span>}
                      {isHomeActive && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-2 bottom-2 w-[2px] rounded-full bg-[#2F6BFF]"
                        />
                      )}
                    </SidebarMenuButton>
                  );
                })()}
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarSeparator className="mx-1" />

        {/* Workspace Sections Group */}
        <SidebarGroup className="py-2">
          <SidebarGroupContent>
            <SidebarMenu>
              {WORKSPACE_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeSection === item.id;
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      tooltip={item.label}
                      isActive={isActive}
                      onClick={() => handleNavClick(item.id)}
                      className="border border-transparent"
                    >
                      <Icon
                        className={`w-[17px] h-[17px] shrink-0 stroke-[1.65] transition-colors ${
                          isActive ? 'text-[#2F6BFF]' : 'text-current'
                        }`}
                      />
                      {!isCollapsed && <span className="flex-1 truncate">{item.label}</span>}
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-2 bottom-2 w-[2px] rounded-full bg-[#2F6BFF]"
                        />
                      )}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* Recent Conversations Group */}
        <SidebarGroup className="py-1">
          {!isCollapsed ? (
            <div className="rounded-xl border border-[#121215] bg-[#040405] p-2">
              <SidebarGroupLabel className="px-1.5 pb-2 border-b border-[#121215] h-auto">
                <span>Recent Conversations</span>
              </SidebarGroupLabel>

              <SidebarGroupContent className="mt-1.5">
                {conversations.length === 0 ? (
                  <p className="px-2 py-2.5 text-[12px] text-[#686c76] leading-relaxed">
                    Start a new conversation to save your chat history here.
                  </p>
                ) : (
                  <SidebarMenu className="gap-0.5">
                    {conversations.map((conv) => {
                      const isSelected =
                        activeSection === 'conversation' && activeConversationId === conv.id;
                      return (
                        <SidebarMenuItem key={conv.id}>
                          <SidebarMenuButton
                            size="sm"
                            isActive={isSelected}
                            onClick={() => {
                              onSelectConversation(conv.id);
                              if (isMobile) setOpenMobile(false);
                            }}
                            className={`pr-8 text-[12.5px] border ${
                              isSelected
                                ? 'bg-[#070709] text-white border-[#18181c]'
                                : 'text-[#8c919e] hover:text-white hover:bg-[#060608] border-transparent'
                            }`}
                          >
                            <MessageSquare className="w-3.5 h-3.5 shrink-0 text-[#686c76]" />
                            <span className="truncate">{conv.title}</span>
                          </SidebarMenuButton>

                          <SidebarMenuAction
                            showOnHover
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteConversation(conv.id);
                            }}
                            aria-label={`Delete conversation ${conv.title}`}
                            title="Delete conversation"
                          >
                            <Trash2 className="w-3 h-3 stroke-[1.6]" />
                          </SidebarMenuAction>
                        </SidebarMenuItem>
                      );
                    })}
                  </SidebarMenu>
                )}
              </SidebarGroupContent>
            </div>
          ) : (
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="Expand to view recent conversations"
                  onClick={() => setOpen(true)}
                >
                  <MessageSquare className="w-[17px] h-[17px] shrink-0 stroke-[1.6]" />
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          )}
        </SidebarGroup>
      </SidebarContent>

      {/* Footer: Shadcn-style Profile & Settings Menu */}
      <SidebarFooter className={isCollapsed ? 'items-center px-2 py-2.5' : ''}>
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu className="w-full">
              <DropdownMenuTrigger
                render={
                  <SidebarMenuButton
                    size="lg"
                    tooltip={`${displayName} · Settings`}
                    isActive={activeSection === 'settings'}
                    className={
                      isCollapsed
                        ? 'mx-auto'
                        : 'w-full rounded-xl border border-transparent hover:border-[#121215] hover:bg-[#060608]'
                    }
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#08080b] border border-[#18181c] text-[12px] font-semibold text-white">
                      {initials ? (
                        <span>{initials}</span>
                      ) : (
                        <User className="w-4 h-4 text-[#8c919e] stroke-[1.7]" />
                      )}
                    </div>
                    {!isCollapsed && (
                      <>
                        <div className="grid flex-1 min-w-0 text-left leading-tight">
                          <span className="truncate text-[13px] font-medium text-white">
                            {displayName}
                          </span>
                        </div>
                        <ChevronsUpDown className="ml-auto w-4 h-4 shrink-0 text-[#686c76]" />
                      </>
                    )}
                  </SidebarMenuButton>
                }
              />

              <DropdownMenuContent
                align="start"
                className={isCollapsed ? 'w-56 left-0' : 'w-full min-w-[228px]'}
              >
                <div className="flex items-center gap-2.5 px-2 py-2">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#08080b] border border-[#18181c] text-[12px] font-semibold text-white">
                    {initials ? (
                      <span>{initials}</span>
                    ) : (
                      <User className="w-4 h-4 text-[#8c919e]" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-white">{displayName}</div>
                    {user?.email && (
                      <div className="truncate text-[11px] text-[#686c76]">{user.email}</div>
                    )}
                  </div>
                </div>

                <DropdownMenuSeparator />

                <DropdownMenuGroup>
                  <DropdownMenuLabel>Account</DropdownMenuLabel>
                  <DropdownMenuItem onClick={() => handleNavClick('settings')}>
                    <User className="w-4 h-4 text-[#8c919e]" />
                    <span>Profile &amp; Preferences</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => handleNavClick('inbox')}>
                    <Inbox className="w-4 h-4 text-[#8c919e]" />
                    <span className="flex-1">Notifications &amp; Inbox</span>
                    {inboxUnreadCount > 0 && (
                      <span className="text-[11px] tabular-nums text-[#2F6BFF]">
                        {inboxUnreadCount}
                      </span>
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => handleNavClick('settings')}>
                    <Settings className="w-4 h-4 text-[#8c919e]" />
                    <span>Settings</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {user ? (
                    <DropdownMenuItem onClick={() => void signOut()}>
                      <LogOut className="w-4 h-4 text-[#8c919e]" />
                      <span>Sign Out</span>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem onClick={() => void signIn()}>
                      <LogIn className="w-4 h-4 text-[#2F6BFF]" />
                      <span>Sign in with Google</span>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      {/* Edge Rail Toggle Handle */}
      <SidebarRail />
    </Sidebar>
  );
}
