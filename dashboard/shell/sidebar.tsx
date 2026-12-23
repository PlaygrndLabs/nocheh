/** The side menu: every page with its tabs, how Nocheh is doing, and the links that belong to no page. */
import * as React from 'react';
import {
  Activity,
  ArrowUpRight,
  BrainCircuit,
  CalendarClock,
  ChevronRight,
  Contact,
  FolderKanban,
  Gauge,
  Home,
  Inbox,
  KeyRound,
  ListChecks,
  LogOut,
  MessagesSquare,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Server,
  Settings,
  Sun,
  Users,
  X,
} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from '@/components/ui/sidebar';
import {Spinner} from '@/components/ui/spinner';
import {apiPost} from '../lib/api';
import {useInboxCount} from '../lib/inbox';
import {useParam} from '../lib/navigation';
import {hiddenPages, pageTitles, tabLinks, type MenuPage} from '../lib/page-tabs';
import {useResource} from '../lib/resource';
import type {PageId} from '../lib/routes';
import {useSettings} from '../lib/settings';
import {issues} from '../lib/system-health';
import {setTheme, themeNames, useTheme} from '../lib/theme';
import {cn} from '../lib/utils';
import {SearchButton} from '../ui/command-search';
import {LogoMark, Wordmark} from '../ui/logo';
import {Dot, type Tone} from '../ui/status';

const icons: Record<PageId, React.ComponentType<{className?: string}>> = {
  home: Home,
  inbox: Inbox,
  tasks: ListChecks,
  projects: FolderKanban,
  schedules: CalendarClock,
  chats: Users,
  members: Contact,
  keys: KeyRound,
  messages: MessagesSquare,
  memory: BrainCircuit,
  usage: Gauge,
  system: Server,
  connections: Plug,
  settings: Settings,
};
/** The menu's parts, in order. The first needs no name. */
const groups: {label?: string; pages: PageId[]}[] = [
  {pages: ['home', 'inbox', 'tasks', 'projects', 'schedules']},
  {label: 'Chats and memory', pages: ['chats', 'messages', 'members', 'memory']},
  {label: 'Setup and health', pages: ['connections', 'keys', 'usage', 'system', 'settings']},
];

/** Which pages show their tabs in the menu; the open page does unless the owner folded it. */
function useOpenGroups(page: PageId): [(id: PageId) => boolean, (id: PageId) => void] {
  const [chosen, setChosen] = React.useState<Partial<Record<PageId, boolean>>>(() => {
    try {
      return JSON.parse(localStorage.getItem('nocheh.sidebar-groups.v1') || '{}');
    } catch {
      return {};
    }
  });
  const isOpen = (id: PageId) => chosen[id] ?? id === page;
  const toggle = (id: PageId) =>
    setChosen(current => {
      const next = {...current, [id]: !(current[id] ?? id === page)};
      try {
        localStorage.setItem('nocheh.sidebar-groups.v1', JSON.stringify(next));
      } catch {}
      return next;
    });
  return [isOpen, toggle];
}

/** How many things wait behind a page: a number beside its name, or a dot on its icon while the menu is folded. */
function Waiting({count, what, tone}: {count: number; what: string; tone: 'info' | 'bad'}) {
  const {state, isMobile} = useSidebar();
  const fill = tone === 'bad' ? 'bg-destructive text-white dark:text-background' : 'bg-primary text-primary-foreground';
  if (state === 'collapsed' && !isMobile)
    return (
      <span className={cn('absolute top-1 right-1 size-2 rounded-full', fill)}>
        <span className="sr-only">
          , {count} {what}
        </span>
      </span>
    );
  return (
    <span
      title={`${count} ${what}`}
      className={cn('ml-auto rounded-full px-1.5 text-xs leading-5 font-medium tabular-nums', fill)}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

function PageItem({page, id, open, onToggle}: {page: PageId; id: PageId; open: boolean; onToggle: () => void}) {
  const {state, isMobile, setOpenMobile} = useSidebar();
  const inbox = useInboxCount();
  // Everything System › Health says needs a look, so a problem is seen without a Telegram notice.
  const problems = issues(useResource<any>('/monitoring', 15000).data).length;
  const view = useParam('view');
  const title = pageTitles[id];
  const Icon = icons[id];
  const close = () => setOpenMobile(false);
  const tabs = state === 'collapsed' && !isMobile ? [] : tabLinks(id);
  const activeTab = page === id ? (tabs.find(tab => tab.id === view) ?? tabs[0])?.id : undefined;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={page === id} tooltip={title}>
        <a href={'#' + id} onClick={close} aria-current={page === id ? 'page' : undefined}>
          <Icon />
          <span>{title}</span>
          {id === 'inbox' && !!inbox && <Waiting count={inbox} what="waiting" tone="info" />}
          {id === 'system' && !!problems && (
            <Waiting count={problems} what={problems === 1 ? 'needs a look' : 'need a look'} tone="bad" />
          )}
        </a>
      </SidebarMenuButton>
      {tabs.length > 0 && (
        <SidebarMenuAction
          onClick={onToggle}
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : 'Show'} ${title} tabs`}
          className="text-muted-foreground"
        >
          <ChevronRight aria-hidden className={cn('transition-transform', open && 'rotate-90')} />
        </SidebarMenuAction>
      )}
      {tabs.length > 0 && open && (
        <SidebarMenuSub aria-label={`${title} tabs`} className="mt-1 mr-0 gap-0.5 pr-0">
          {tabs.map(tab => (
            <SidebarMenuSubItem key={tab.id}>
              <SidebarMenuSubButton asChild isActive={activeTab === tab.id}>
                <a href={tab.href} onClick={close} aria-current={activeTab === tab.id ? 'true' : undefined}>
                  <span>{tab.label}</span>
                </a>
              </SidebarMenuSubButton>
            </SidebarMenuSubItem>
          ))}
        </SidebarMenuSub>
      )}
    </SidebarMenuItem>
  );
}

/** Whether Nocheh's services answer, shown at the foot of the menu. */
function HealthLink() {
  const {setOpenMobile} = useSidebar();
  const {data, error} = useResource<any>('/monitoring', 15000);
  // The container list reads {unavailable: true} when Docker cannot be asked; never let that break every page.
  const listed = data?.containers ?? data?.services;
  const services: any[] = Array.isArray(listed) ? listed : [];
  const unhealthy = services.filter(
    row => row.expected_state === 'running' && !['running', 'healthy'].includes(String(row.state)),
  ).length;
  let tone: Tone = 'neutral';
  let text = 'Checking…';
  if (error || (listed && !Array.isArray(listed))) [tone, text] = ['warn', 'Status unavailable'];
  else if (data?.application?.ok === false) [tone, text] = ['bad', 'Nocheh is down'];
  else if (unhealthy)
    [tone, text] = ['warn', unhealthy === 1 ? '1 service needs a look' : `${unhealthy} services need a look`];
  else if (data) [tone, text] = ['good', 'Everything is running'];
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild tooltip={text} className="text-muted-foreground">
        <a href="#system" onClick={() => setOpenMobile(false)}>
          <span className="grid size-4 shrink-0 place-items-center">
            {data || error ? <Dot tone={tone} /> : <Spinner className="size-3" aria-hidden />}
          </span>
          <span>{text}</span>
        </a>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function AppSidebar({page, onSearch}: {page: PageId; onSearch: () => void}) {
  const {state, isMobile, setOpenMobile, toggleSidebar} = useSidebar();
  const folded = state === 'collapsed' && !isMobile;
  // Pages the owner took out of the menu in Settings › Features (ADR-0397); the page that is open always shows.
  const hidden = hiddenPages(useSettings().saved('NOCHEH_MENU_HIDDEN'));
  const [isOpen, toggleGroup] = useOpenGroups(page);
  const theme = useTheme();
  const cycleTheme = () => setTheme(theme === 'system' ? 'light' : theme === 'light' ? 'dark' : 'system');
  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
  const themeName = 'Theme: ' + themeNames[theme];
  const toggleName = isMobile ? 'Close navigation' : folded ? 'Expand navigation' : 'Collapse navigation';
  return (
    <Sidebar variant="inset" collapsible="icon">
      <SidebarHeader>
        <div className="flex items-center justify-between gap-2 group-data-[collapsible=icon]:flex-col">
          <a href="#home" onClick={() => setOpenMobile(false)} className="flex h-8 items-center gap-2 rounded-md px-1">
            <LogoMark className="w-7 shrink-0" />
            {!folded && <Wordmark className="w-[84px]" />}
            <span className="sr-only">Nocheh</span>
          </a>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={toggleSidebar}
            aria-label={toggleName}
            title={toggleName}
            className="text-muted-foreground"
          >
            {isMobile ? <X aria-hidden /> : folded ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
          </Button>
        </div>
        <SearchButton
          onClick={() => {
            // On a phone the menu lies over the page, and a search leads to the page.
            setOpenMobile(false);
            onSearch();
          }}
          compact={folded}
        />
      </SidebarHeader>
      <SidebarContent className="gap-0">
        <nav aria-label="Main">
          {groups.map(({label, pages}, index) => {
            const shown = pages.filter(id => id === page || !hidden.includes(id as MenuPage));
            if (!shown.length) return null;
            return (
              <SidebarGroup key={index} className="py-1">
                {label && <SidebarGroupLabel className="h-7">{label}</SidebarGroupLabel>}
                <SidebarMenu className="gap-0.5">
                  {shown.map(id => (
                    <PageItem key={id} id={id} page={page} open={isOpen(id)} onToggle={() => toggleGroup(id)} />
                  ))}
                </SidebarMenu>
              </SidebarGroup>
            );
          })}
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu className="gap-0.5">
          <HealthLink />
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip="Assistant console" className="text-muted-foreground">
              <a href="/hermes/nocheh">
                <Activity />
                <span>Assistant console</span>
                {!folded && <ArrowUpRight aria-hidden className="ml-auto" />}
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip={themeName}
              aria-label={`${themeName}. Change theme`}
              onClick={cycleTheme}
              className="text-muted-foreground"
            >
              <ThemeIcon />
              <span>{themeName}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Sign out"
              onClick={() => void apiPost('/logout', {}).finally(() => location.reload())}
              className="text-muted-foreground"
            >
              <LogOut />
              <span>Sign out</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}
