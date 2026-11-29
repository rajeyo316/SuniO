import React from 'react';
import {
  Bell,
  ChevronsUpDown,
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
  useSidebar,
} from '@/components/ui/sidebar';
import type { Conversation, UserProfile, WorkspaceSection } from '../types';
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
  const { state, isMobile, setOpen, setOpenMobile } = useSidebar();
  const isCollapsed = state === 'collapsed' && !isMobile;

  const handleNavClick = (section: WorkspaceSection) => {
    onSelectSection(section);
    if (isMobile) setOpenMobile(false);
  };

  const handleNewChat = () => {
    onNewConversation();
    if (isMobile) setOpenMobile(false);
  };

  const initials = getProfileInitials(profile?.name);
  const displayName = profile?.name?.trim() || 'Your Profile';
  const profileSubtitle = `${profile?.language || 'English'} · ${profile?.currency || 'INR'}`;

  return (
    <Sidebar collapsible="icon">
      {/* Header: Sunio Logo (tap to start new conversation) */}
      <SidebarHeader
        className={`border-b border-[#121215] min-h-12 justify-center ${
          isCollapsed ? 'items-center px-2 py-3' : 'px-3.5 py-3'
        }`}
      >
        <button
          type="button"
          onClick={handleNewChat}
          className="cursor-pointer focus:outline-none flex items-center"
          aria-label="Sunio New Conversation"
        >
          <SunioLogo compact={isCollapsed} />
        </button>
      </SidebarHeader>

      <SidebarContent>
        {/* Top Actions Group: New Conversation & Home */}
        <SidebarGroup className="pt-1 pb-2">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="New Conversation"
                  isActive={activeSection === 'conversation' && activeConversationId === null}
                  onClick={handleNewChat}
                  className={`rounded-xl border ${
                    activeSection === 'conversation' && activeConversationId === null
                      ? 'border-[#18181c] bg-[#070709] text-white'
                      : 'border-[#121215] bg-[#030304] hover:border-[#1e1e24] hover:bg-[#060608] text-white'
                  }`}
                >
                  <MessageSquarePlus
                    className={`w-4 h-4 shrink-0 stroke-[1.75] ${
                      activeSection === 'conversation' && activeConversationId === null
                        ? 'text-white'
                        : 'text-[#8c919e]'
                    }`}
                  />
                  {!isCollapsed && (
                    <span className="flex-1 truncate font-medium text-white">
                      New Conversation
                    </span>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>

              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="Home"
                  isActive={activeSection === 'home'}
                  onClick={() => handleNavClick('home')}
                  className={
                    activeSection === 'home'
                      ? 'bg-[#070709] text-white border border-[#121215]'
                      : 'border border-transparent'
                  }
                >
                  <Home
                    className={`w-[17px] h-[17px] shrink-0 stroke-[1.65] ${
                      activeSection === 'home' ? 'text-white' : 'text-current'
                    }`}
                  />
                  {!isCollapsed && <span className="flex-1 truncate">Home</span>}
                </SidebarMenuButton>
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
                <span className="tabular-nums text-[#686c76]">{conversations.length}</span>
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
                          <span className="truncate text-[11px] text-[#686c76]">
                            {profileSubtitle}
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
                    <div className="truncate text-[11px] text-[#686c76]">{profileSubtitle}</div>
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
