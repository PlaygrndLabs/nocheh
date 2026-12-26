/**
 * The side menu: every page, the live projects with their groups under Projects, how Nocheh is doing, and the links that
 * belong to no page. A page's tabs are on the page itself; the menu lists them too once its chevron is pressed.
 */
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
import {useChatDirectory} from '../lib/chat-directory';
import {chatName, type Chat} from '../lib/chats-model';
import {useInboxCount} from '../lib/inbox';
import {useParam} from '../lib/navigation';
import {hiddenPages, pageTitles, tabLinks, type MenuPage} from '../lib/page-tabs';
import {useResource} from '../lib/resource';
import {href, type PageId} from '../lib/routes';
import {useSettings} from '../lib/settings';
import {issues, needLook} from '../lib/system-health';
import {setTheme, themeNames, useTheme} from '../lib/theme';
import {cn} from '../lib/utils';
import type {Project} from '../pages/projects/shared';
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

/** Projects the menu lists; the Projects page has the rest. */
const PROJECTS = 5;
type MenuProject = {id: string; name: string; groups: Chat[]};

/**
 * The live projects with the groups Nocheh is on in, and which of them is open: a project's own page, or the page of a
 * group or of one of its topics.
 */
function useMenuProjects(page: PageId): {projects: MenuProject[]; more: boolean; current: string | null} {
  const {data} = useResource<{projects: Project[]}>('/projects?after=', 60000);
  const chats = useChatDirectory(60000);
  const project = useParam('project');
  const chat = useParam('chat');
  const live = (data?.projects ?? [])
    .filter(item => item.state === 'active')
    .sort((a, b) => a.name.localeCompare(b.name));
  const projects = live.slice(0, PROJECTS).map(item => ({
    id: item.id,
    name: item.name,
    groups: (item.groups ?? [])
      .map(group => chats.find(group))
      .filter((group): group is Chat => !!group)
      .sort((a, b) => chatName(a).localeCompare(chatName(b))),
  }));
  const open = page === 'projects' ? project : page === 'chats' ? chats.groupOf(chat) : null;
  const listed = projects.some(item => item.id === open || item.groups.some(group => group.space_id === open));
  return {projects, more: live.length > PROJECTS, current: listed ? open : null};
}

/** Which pages show their tabs in the menu: none until the owner opens one, kept in this browser. */
function useOpenTabs(): [(id: PageId) => boolean, (id: PageId) => void] {
  const [chosen, setChosen] = React.useState<Partial<Record<PageId, boolean>>>(() => {
    try {
      return JSON.parse(localStorage.getItem('nocheh.menu-tabs.v1') || '{}');
    } catch {
      return {};
    }
  });
  const toggle = (id: PageId) =>
    setChosen(current => {
      const next = {...current, [id]: !current[id]};
      try {
        localStorage.setItem('nocheh.menu-tabs.v1', JSON.stringify(next));
      } catch {}
      return next;
    });
  return [id => !!chosen[id], toggle];
}

/** Whether the owner folded the projects away, kept in this browser. */
function useFolded(): [boolean, () => void] {
  const [folded, setFolded] = React.useState(() => {
    try {
      return localStorage.getItem('nocheh.menu-projects.v1') === 'folded';
    } catch {
      return false;
    }
  });
  const toggle = () => {
    try {
      localStorage.setItem('nocheh.menu-projects.v1', folded ? 'open' : 'folded');
    } catch {}
    setFolded(!folded);
  };
  return [folded, toggle];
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

function PageItem({
  id,
  page,
  active = page === id,
  open,
  onToggle,
  children,
}: {
  id: PageId;
  page: PageId;
  active?: boolean;
  open: boolean;
  onToggle: () => void;
  /** What the page holds, in place of its tabs. */
  children?: React.ReactNode;
}) {
  const {state, isMobile, setOpenMobile} = useSidebar();
  const inbox = useInboxCount();
  // Everything System › Health says needs a look, so a problem is seen without a Telegram notice.
  const problems = issues(useResource<any>('/monitoring', 15000).data).length;
  const view = useParam('view');
  const title = pageTitles[id];
  const Icon = icons[id];
  const close = () => setOpenMobile(false);
  const folded = state === 'collapsed' && !isMobile;
  const tabs = folded || children ? [] : tabLinks(id);
  const activeTab = page === id ? (tabs.find(tab => tab.id === view) ?? tabs[0])?.id : undefined;
  const what = children ? 'the projects' : `${title} tabs`;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={active} tooltip={title}>
        <a href={'#' + id} onClick={close} aria-current={active ? 'page' : undefined}>
          <Icon />
          <span>{title}</span>
          {id === 'inbox' && !!inbox && <Waiting count={inbox} what="waiting" tone="info" />}
          {id === 'system' && !!problems && (
            <Waiting count={problems} what={problems === 1 ? 'thing needs a look' : 'things need a look'} tone="bad" />
          )}
        </a>
      </SidebarMenuButton>
      {!folded && (children || tabs.length > 0) && (
        <SidebarMenuAction
          onClick={onToggle}
          // The page shows the same tabs, so theirs waits for the pointer or the keyboard and the menu stays calm.
          showOnHover={!children && !open}
          aria-expanded={open}
          aria-label={`${open ? 'Hide' : 'Show'} ${what}`}
          className="text-muted-foreground"
        >
          <ChevronRight aria-hidden className={cn('transition-transform', open && 'rotate-90')} />
        </SidebarMenuAction>
      )}
      {!folded && open && children}
      {open && tabs.length > 0 && (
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

/** A project or a group in the menu: its name opens its own page. A long name is cut; pointing at it shows it whole. */
function TreeItem({
  href,
  name,
  icon: Icon,
  active,
  children,
}: {
  href: string;
  name: string;
  icon?: React.ComponentType<{className?: string}>;
  active?: boolean;
  children?: React.ReactNode;
}) {
  const {setOpenMobile} = useSidebar();
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton asChild isActive={active} className="max-lg:h-8 data-[active=true]:font-medium">
        <a href={href} title={name} onClick={() => setOpenMobile(false)} aria-current={active ? 'page' : undefined}>
          {Icon && <Icon aria-hidden className="text-muted-foreground!" />}
          <span dir="auto">{name}</span>
        </a>
      </SidebarMenuSubButton>
      {children}
    </SidebarMenuSubItem>
  );
}

function ProjectTree({projects, more, current}: ReturnType<typeof useMenuProjects>) {
  return (
    <SidebarMenuSub aria-label="Projects and their groups" className="mt-0.5 mr-0 gap-0.5 pr-0">
      {projects.map(project => (
        <TreeItem
          key={project.id}
          href={href('projects', {project: project.id})}
          name={project.name}
          icon={FolderKanban}
          active={current === project.id}
        >
          {project.groups.length > 0 && (
            <SidebarMenuSub aria-label={`Groups of ${project.name}`} className="mt-0.5 mr-0 ml-[15px] gap-0.5 pr-0">
              {project.groups.map(group => (
                <TreeItem
                  key={group.space_id}
                  href={href('chats', {chat: group.space_id})}
                  name={chatName(group)}
                  icon={Users}
                  active={current === group.space_id}
                />
              ))}
            </SidebarMenuSub>
          )}
        </TreeItem>
      ))}
      {more && <TreeItem href={href('projects')} name="All projects" />}
    </SidebarMenuSub>
  );
}

/** How Nocheh is doing, at the foot of the menu: the same count as System's badge, Home and System › Health. */
function HealthLink() {
  const {setOpenMobile} = useSidebar();
  const {data, error} = useResource<any>('/monitoring', 15000);
  const list = issues(data);
  let tone: Tone = 'neutral';
  let text = 'Checking…';
  if (data?.application?.ok === false) [tone, text] = ['bad', 'Nocheh is down'];
  else if (list.length) [tone, text] = [list.some(item => item.tone === 'bad') ? 'bad' : 'warn', needLook(list.length)];
  // The services can't be listed when Docker can't be asked: then nobody can say that everything runs.
  else if (error || (data && !Array.isArray(data.services))) [tone, text] = ['warn', 'Status unavailable'];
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
  // Pages the owner took out of the menu in Settings › General (ADR-0397); the page that is open always shows.
  const hidden = hiddenPages(useSettings().saved('NOCHEH_MENU_HIDDEN'));
  const tree = useMenuProjects(page);
  const [treeFolded, toggleTree] = useFolded();
  const [tabsOpen, toggleTabs] = useOpenTabs();
  const treeShown = !folded && !treeFolded && tree.projects.length > 0;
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
                  {shown.map(id =>
                    id === 'projects' && tree.projects.length > 0 ? (
                      <PageItem
                        key={id}
                        id={id}
                        page={page}
                        // The open project or group is marked itself, not the page it is listed on.
                        active={id === page && !(treeShown && tree.current)}
                        open={!treeFolded}
                        onToggle={toggleTree}
                      >
                        <ProjectTree {...tree} />
                      </PageItem>
                    ) : (
                      <PageItem
                        key={id}
                        id={id}
                        page={page}
                        active={id === page && !(treeShown && tree.current)}
                        open={tabsOpen(id)}
                        onToggle={() => toggleTabs(id)}
                      />
                    ),
                  )}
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
