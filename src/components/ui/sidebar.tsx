import * as React from 'react';
import { PanelLeft, X } from 'lucide-react';

const SIDEBAR_DEFAULT_WIDTH = 260;
const SIDEBAR_MIN_WIDTH = 210;
const SIDEBAR_MAX_WIDTH = 380;
const SIDEBAR_WIDTH_MOBILE = '17.5rem';
const SIDEBAR_WIDTH_ICON = '4.25rem';
const SIDEBAR_KEYBOARD_SHORTCUT = 'b';
const MOBILE_BREAKPOINT = 768;

type SidebarContextProps = {
  state: 'expanded' | 'collapsed';
  open: boolean;
  setOpen: (open: boolean | ((value: boolean) => boolean)) => void;
  openMobile: boolean;
  setOpenMobile: (open: boolean | ((value: boolean) => boolean)) => void;
  isMobile: boolean;
  toggleSidebar: () => void;
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  isResizing: boolean;
  setIsResizing: (resizing: boolean) => void;
};

const SidebarContext = React.createContext<SidebarContextProps | null>(null);

export function useSidebar(): SidebarContextProps {
  const context = React.useContext(SidebarContext);
  if (!context) {
    throw new Error('useSidebar must be used within a SidebarProvider.');
  }
  return context;
}

export function SidebarProvider({
  defaultOpen = true,
  open: openProp,
  onOpenChange: setOpenProp,
  className = '',
  style,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [isMobile, setIsMobile] = React.useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < MOBILE_BREAKPOINT : false
  );
  const [openMobile, setOpenMobile] = React.useState(false);
  const [_open, _setOpen] = React.useState(defaultOpen);
  const [sidebarWidth, setSidebarWidthState] = React.useState<number>(SIDEBAR_DEFAULT_WIDTH);
  const [isResizing, setIsResizing] = React.useState(false);

  const setSidebarWidth = React.useCallback((width: number) => {
    const clamped = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
    setSidebarWidthState(clamped);
  }, []);

  const open = openProp ?? _open;
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      const openState = typeof value === 'function' ? value(open) : value;
      if (setOpenProp) {
        setOpenProp(openState);
      } else {
        _setOpen(openState);
      }
    },
    [setOpenProp, open]
  );

  React.useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = () => {
      const mobile = window.innerWidth < MOBILE_BREAKPOINT;
      setIsMobile(mobile);
      if (!mobile) {
        setOpenMobile(false);
      }
    };
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const toggleSidebar = React.useCallback(() => {
    return isMobile ? setOpenMobile((prev) => !prev) : setOpen((prev) => !prev);
  }, [isMobile, setOpen]);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [toggleSidebar]);

  const state: 'expanded' | 'collapsed' = open ? 'expanded' : 'collapsed';

  const contextValue = React.useMemo<SidebarContextProps>(
    () => ({
      state,
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
      sidebarWidth,
      setSidebarWidth,
      isResizing,
      setIsResizing,
    }),
    [state, open, setOpen, isMobile, openMobile, toggleSidebar, sidebarWidth, setSidebarWidth, isResizing]
  );

  return (
    <SidebarContext.Provider value={contextValue}>
      <div
        data-slot="sidebar-wrapper"
        data-state={state}
        style={
          {
            '--sidebar-width': `${sidebarWidth}px`,
            '--sidebar-width-icon': SIDEBAR_WIDTH_ICON,
            '--sidebar-width-mobile': SIDEBAR_WIDTH_MOBILE,
            ...style,
          } as React.CSSProperties
        }
        className={`group/sidebar-wrapper flex min-h-[100dvh] w-full bg-[#000000] text-white ${
          isResizing ? 'select-none cursor-col-resize' : ''
        } ${className}`}
        {...props}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  );
}

export function Sidebar({
  side = 'left',
  variant = 'sidebar',
  collapsible = 'icon',
  className = '',
  children,
  ...props
}: React.ComponentProps<'div'> & {
  side?: 'left' | 'right';
  variant?: 'sidebar' | 'floating' | 'inset';
  collapsible?: 'offcanvas' | 'icon' | 'none';
}) {
  const { isMobile, state, openMobile, setOpenMobile, isResizing } = useSidebar();

  if (collapsible === 'none') {
    return (
      <div
        data-slot="sidebar"
        className={`flex h-[100dvh] w-[var(--sidebar-width)] flex-col bg-[#000000] text-white border-r border-[#121215] ${className}`}
        {...props}
      >
        {children}
      </div>
    );
  }

  if (isMobile) {
    return (
      <>
        {openMobile && (
          <div
            className="fixed inset-0 z-[90] bg-black/70 backdrop-blur-xs transition-opacity duration-200 md:hidden"
            onClick={() => setOpenMobile(false)}
            aria-hidden="true"
          />
        )}
        <aside
          data-slot="sidebar"
          data-mobile="true"
          aria-hidden={!openMobile}
          style={{ width: SIDEBAR_WIDTH_MOBILE }}
          className={`fixed inset-y-0 left-0 z-[100] flex h-[100dvh] flex-col bg-[#000000] text-white border-r border-[#121215] shadow-[0_20px_60px_rgba(0,0,0,0.85)] transition-transform duration-200 ease-out md:hidden ${
            openMobile ? 'translate-x-0' : '-translate-x-full pointer-events-none'
          } ${className}`}
        >
          <button
            type="button"
            onClick={() => setOpenMobile(false)}
            aria-label="Close sidebar"
            className="absolute right-2.5 top-2.5 z-20 w-10 h-10 rounded-lg flex items-center justify-center text-[#8c919e] hover:text-white hover:bg-[#060608] cursor-pointer"
          >
            <X className="w-4 h-4 stroke-[1.75]" />
          </button>
          <div className="flex h-full w-full flex-col">{children}</div>
        </aside>
      </>
    );
  }

  const isCollapsed = state === 'collapsed';
  const widthTransitionClass = isResizing
    ? 'transition-none'
    : 'transition-[left,right,width] duration-200 ease-linear';

  return (
    <div
      className="peer hidden md:block text-white select-none"
      data-state={state}
      data-collapsible={isCollapsed ? collapsible : ''}
      data-variant={variant}
      data-side={side}
      data-slot="sidebar"
    >
      {/* Smooth width spacer pushing SidebarInset seamlessly */}
      <div
        data-slot="sidebar-gap"
        className={`relative bg-transparent ${
          isResizing ? 'transition-none' : 'transition-[width] duration-200 ease-linear'
        } ${
          isCollapsed
            ? collapsible === 'offcanvas'
              ? 'w-0'
              : 'w-[var(--sidebar-width-icon)]'
            : 'w-[var(--sidebar-width)]'
        }`}
      />

      {/* Fixed desktop sidebar */}
      <div
        data-slot="sidebar-container"
        className={`fixed inset-y-0 z-[60] hidden h-[100dvh] md:flex ${widthTransitionClass} ${
          side === 'left' ? 'left-0 border-r border-[#121215]' : 'right-0 border-l border-[#121215]'
        } ${
          isCollapsed
            ? collapsible === 'offcanvas'
              ? 'w-[var(--sidebar-width)] -left-[var(--sidebar-width)]'
              : 'w-[var(--sidebar-width-icon)]'
            : 'w-[var(--sidebar-width)]'
        } ${variant === 'floating' ? 'p-2' : ''} ${className}`}
        {...props}
      >
        <div
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
          className={`flex h-full w-full flex-col bg-[#000000] overflow-visible ${
            variant === 'floating' ? 'rounded-xl border border-[#121215] shadow-2xl' : ''
          }`}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function SidebarTrigger({
  className = '',
  onClick,
  ...props
}: React.ComponentProps<'button'>) {
  const { toggleSidebar, open, isMobile, openMobile } = useSidebar();
  const isExpanded = isMobile ? openMobile : open;

  return (
    <button
      type="button"
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      aria-label="Toggle Sidebar"
      aria-expanded={isExpanded}
      title="Toggle Sidebar (⌘B)"
      onClick={(event) => {
        onClick?.(event);
        toggleSidebar();
      }}
      className={`inline-flex items-center justify-center w-10 h-10 md:w-8 md:h-8 rounded-lg text-white hover:text-white hover:bg-white/[0.1] border border-transparent hover:border-white/[0.16] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2F6BFF]/60 ${className}`}
      {...props}
    >
      <PanelLeft className="w-[17px] h-[17px] stroke-[1.85] text-white" />
      <span className="sr-only">Toggle Sidebar</span>
    </button>
  );
}

export function SidebarRail({ className = '', ...props }: React.ComponentProps<'button'>) {
  const {
    toggleSidebar,
    state,
    open,
    setOpen,
    sidebarWidth,
    setSidebarWidth,
    isResizing,
    setIsResizing,
  } = useSidebar();

  const didDragRef = React.useRef(false);

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = open ? sidebarWidth : 68;
    let moved = false;
    didDragRef.current = false;

    setIsResizing(true);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 3) {
        moved = true;
        didDragRef.current = true;
      }
      if (!moved) return;

      const rawNext = startWidth + dx;
      if (!open && rawNext >= 120) {
        setOpen(true);
        setSidebarWidth(Math.max(SIDEBAR_MIN_WIDTH, rawNext));
      } else if (open && rawNext < 125) {
        setOpen(false);
      } else if (open) {
        setSidebarWidth(rawNext);
      }
    };

    const onUp = () => {
      setIsResizing(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  return (
    <button
      type="button"
      data-sidebar="rail"
      data-slot="sidebar-rail"
      aria-label="Resize or toggle sidebar"
      tabIndex={-1}
      onPointerDown={handlePointerDown}
      onClick={(e) => {
        if (didDragRef.current) {
          e.preventDefault();
          didDragRef.current = false;
          return;
        }
        toggleSidebar();
      }}
      onDoubleClick={() => {
        if (!open) setOpen(true);
        setSidebarWidth(SIDEBAR_DEFAULT_WIDTH);
      }}
      title={
        state === 'expanded'
          ? 'Drag to resize · Double-click to reset · Click to collapse'
          : 'Drag right or click to expand'
      }
      className={`group/rail hidden sm:flex items-center justify-center absolute inset-y-0 -right-1.5 z-30 w-3 transition-colors after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:-translate-x-1/2 after:w-px ${
        isResizing
          ? 'after:bg-white/30'
          : 'after:bg-transparent hover:after:bg-white/20'
      } ${state === 'expanded' ? 'cursor-col-resize' : 'cursor-e-resize'} ${className}`}
      {...props}
    >
      <span
        aria-hidden="true"
        className={`relative z-10 h-9 w-[3px] rounded-full transition-all duration-150 ${
          isResizing
            ? 'bg-white/60 scale-y-110'
            : 'bg-transparent group-hover/rail:bg-white/45'
        }`}
      />
    </button>
  );
}

export function SidebarInset({
  className = '',
  children,
  ...props
}: React.ComponentProps<'main'>) {
  return (
    <main
      data-slot="sidebar-inset"
      className={`relative flex flex-1 flex-col min-w-0 h-[100dvh] bg-transparent overflow-hidden ${className}`}
      {...props}
    >
      {children}
    </main>
  );
}

export function SidebarHeader({
  className = '',
  children,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-header"
      data-sidebar="header"
      className={`flex flex-col gap-2 p-3 shrink-0 ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function SidebarFooter({
  className = '',
  children,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-footer"
      data-sidebar="footer"
      className={`flex flex-col gap-2 p-2.5 shrink-0 border-t border-[#121215] mt-auto ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function SidebarSeparator({ className = '', ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      role="separator"
      data-slot="sidebar-separator"
      data-sidebar="separator"
      className={`mx-3 h-px bg-[#121215] shrink-0 ${className}`}
      {...props}
    />
  );
}

export function SidebarContent({
  className = '',
  children,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-content"
      data-sidebar="content"
      className={`flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden scroll-fade scrollbar-none px-2.5 py-2 ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function SidebarGroup({
  className = '',
  children,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-group"
      data-sidebar="group"
      className={`relative flex w-full min-w-0 flex-col py-1 ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function SidebarGroupLabel({
  className = '',
  children,
  ...props
}: React.ComponentProps<'div'>) {
  const { state, isMobile } = useSidebar();
  if (state === 'collapsed' && !isMobile) return null;

  return (
    <div
      data-slot="sidebar-group-label"
      data-sidebar="group-label"
      className={`flex h-7 shrink-0 items-center justify-between px-2 text-[11px] font-medium uppercase tracking-[0.12em] text-[#686c76] transition-opacity duration-200 ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function SidebarGroupContent({
  className = '',
  children,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-group-content"
      data-sidebar="group-content"
      className={`w-full text-sm ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function SidebarMenu({
  className = '',
  children,
  ...props
}: React.ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="sidebar-menu"
      data-sidebar="menu"
      className={`flex w-full min-w-0 flex-col gap-1 ${className}`}
      {...props}
    >
      {children}
    </ul>
  );
}

export function SidebarMenuItem({
  className = '',
  children,
  ...props
}: React.ComponentProps<'li'>) {
  return (
    <li
      data-slot="sidebar-menu-item"
      data-sidebar="menu-item"
      className={`group/menu-item relative ${className}`}
      {...props}
    >
      {children}
    </li>
  );
}

export function SidebarMenuButton({
  isActive = false,
  size = 'default',
  tooltip,
  className = '',
  children,
  ...props
}: React.ComponentProps<'button'> & {
  isActive?: boolean;
  size?: 'default' | 'sm' | 'lg';
  tooltip?: string;
}) {
  const { state, isMobile } = useSidebar();
  const isCollapsed = state === 'collapsed' && !isMobile;

  const sizeClass =
    size === 'lg'
      ? isCollapsed
        ? 'h-10 w-10 p-0 justify-center'
        : 'min-h-[48px] md:min-h-0 md:h-12 px-2.5 py-2'
      : size === 'sm'
        ? isCollapsed
          ? 'h-8 w-8 p-0 justify-center'
          : 'min-h-[40px] md:min-h-0 md:h-8 px-2.5 py-1.5'
        : isCollapsed
          ? 'h-10 w-10 p-0 justify-center mx-auto'
          : 'min-h-[44px] md:min-h-0 md:h-9 px-3 py-2';

  return (
    <button
      type="button"
      data-slot="sidebar-menu-button"
      data-sidebar="menu-button"
      data-size={size}
      data-active={isActive ? 'true' : 'false'}
      title={isCollapsed && tooltip ? tooltip : props.title}
      className={`peer/menu-button relative flex w-full items-center gap-3 rounded-lg text-left text-[13.5px] transition-all duration-150 outline-none cursor-pointer focus-visible:ring-2 focus-visible:ring-[#2F6BFF]/60 ${sizeClass} ${
        isActive ? 'bg-[#070709] text-white font-medium' : 'text-[#8c919e] hover:bg-[#060608] hover:text-white'
      } ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function SidebarMenuAction({
  showOnHover = false,
  className = '',
  children,
  ...props
}: React.ComponentProps<'button'> & {
  showOnHover?: boolean;
}) {
  return (
    <button
      type="button"
      data-slot="sidebar-menu-action"
      data-sidebar="menu-action"
      className={`absolute right-1 top-1/2 -translate-y-1/2 flex h-8 w-8 md:h-6 md:w-6 items-center justify-center rounded-md text-[#686c76] hover:text-white hover:bg-[#101014] transition-opacity cursor-pointer ${
        showOnHover
          ? 'opacity-75 md:opacity-0 md:group-hover/menu-item:opacity-100 focus-visible:opacity-100'
          : 'opacity-100'
      } ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
