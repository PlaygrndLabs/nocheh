/**
 * The tabs of each page, in order; the first one opens without `?view=`.
 * Pages and the search both read them, so the two always list the same tabs.
 */
import {href, type PageId} from './routes';

/** Each page's name, as the sidebar and the search show it. */
export const pageTitles: Record<PageId, string> = {
  home: 'Home',
  inbox: 'Inbox',
  tasks: 'Tasks',
  projects: 'Projects',
  schedules: 'Schedules',
  chats: 'Chats',
  messages: 'Messages',
  members: 'Members',
  memory: 'Memory',
  connections: 'Connections',
  keys: 'Keys',
  usage: 'Usage',
  system: 'System',
  settings: 'Settings',
};

/**
 * The pages the owner may take out of the menu in Settings › General (ADR-0397); the same list as MENU_PAGES in
 * tools/operations/installation/configuration.py. Every other page always shows.
 */
export const menuPages = ['schedules', 'messages', 'members', 'memory', 'connections', 'keys', 'usage'] as const;
export type MenuPage = (typeof menuPages)[number];
/** The saved setting NOCHEH_MENU_HIDDEN as the pages it names. */
export const hiddenPages = (value: string): MenuPage[] => menuPages.filter(page => value.split(',').includes(page));

export const pageTabs = {
  inbox: {waiting: 'Waiting', allowed: 'Allowed actions', history: 'History'},
  tasks: {
    open: 'Open',
    today: 'Today',
    upcoming: 'Upcoming',
    backlog: 'Backlog',
    board: 'Board',
    topics: 'Topics',
    updates: 'Updates',
    done: 'Done',
    dropped: 'Dropped',
    archive: 'Archive',
    trash: 'Trash',
  },
  chats: {chats: 'Chats', rules: 'Sharing'},
  messages: {messages: 'Messages', import: 'Import'},
  memory: {
    facts: 'Facts',
    people: 'People',
    notes: 'Assistant notes',
    longterm: 'Long-term memory',
  },
  system: {
    health: 'Health',
    work: 'Background work',
    sends: 'Sent to apps',
    machines: 'Machine log',
    backups: 'Backups',
    databases: 'Databases',
  },
  connections: {connections: 'Connections', github: 'GitHub app'},
  keys: {keys: 'Access keys', secrets: 'Saved secrets'},
  settings: {
    general: 'General',
    telegram: 'Telegram',
    whatsapp: 'WhatsApp',
    models: 'Models',
    privacy: 'Privacy & data',
    assistant: 'Assistant',
    tasks: 'Tasks',
    machines: 'Machines',
    advanced: 'Advanced',
  },
} as const satisfies Partial<Record<PageId, Record<string, string>>>;

/**
 * The Tasks page shows its views as six tabs. A tab with more than one view has them as a switch inside it, and opens on
 * the first; every view keeps its own address.
 */
export const taskTabs = [
  {id: 'open', label: 'Open', views: ['open', 'backlog']},
  {id: 'due', label: 'Due', views: ['today', 'upcoming']},
  {id: 'board', label: 'Board', views: ['board']},
  {id: 'topics', label: 'Topics', views: ['topics']},
  {id: 'updates', label: 'Updates', views: ['updates']},
  {id: 'finished', label: 'Finished', views: ['done', 'dropped', 'archive', 'trash']},
] as const satisfies {id: string; label: string; views: (keyof typeof pageTabs.tasks)[]}[];

type TabPage = keyof typeof pageTabs;
export type TabId<P extends TabPage> = keyof (typeof pageTabs)[P] & string;

export function tabIds<P extends TabPage>(page: P): TabId<P>[] {
  return Object.keys(pageTabs[page]) as TabId<P>[];
}

export function tabLabel<P extends TabPage>(page: P, id: TabId<P>): string {
  return (pageTabs[page] as Record<string, string>)[id]!;
}

/** The tabs of a page as links, or none for a page without tabs. */
export function tabLinks(page: PageId): {id: string; label: string; href: string}[] {
  if (!(page in pageTabs)) return [];
  const ids = tabIds(page as TabPage);
  return ids.map((id, index) => ({
    id,
    label: tabLabel(page as TabPage, id as never),
    href: href(page, {view: index ? id : null}),
  }));
}
