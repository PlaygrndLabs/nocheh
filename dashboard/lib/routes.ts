/**
 * Addresses are `#page?view=tab&...`. Links Nocheh already sent (Telegram
 * messages, bookmarks) use older page names; they open the page and tab that
 * now hold that content, keeping their other details.
 */
export const pageIds = [
  'home',
  'inbox',
  'tasks',
  'projects',
  'schedules',
  'chats',
  'messages',
  'members',
  'memory',
  'connections',
  'keys',
  'usage',
  'system',
  'settings',
] as const;
export type PageId = (typeof pageIds)[number];

const aliases: Record<string, {page: PageId; view?: string}> = {
  overview: {page: 'home'},
  activity: {page: 'inbox'},
  access: {page: 'chats'},
  sharing: {page: 'chats', view: 'rules'},
  spaces: {page: 'chats', view: 'rules'},
  archive: {page: 'messages'},
  imports: {page: 'messages', view: 'import'},
  graph: {page: 'memory', view: 'people'},
  entities: {page: 'memory', view: 'people'},
  memoryMap: {page: 'memory', view: 'people'},
  learned: {page: 'memory', view: 'facts'},
  honcho: {page: 'memory', view: 'longterm'},
  monitoring: {page: 'system'},
  integrations: {page: 'system'},
  databases: {page: 'system', view: 'databases'},
  operations: {page: 'system', view: 'backups'},
  maintenance: {page: 'system', view: 'backups'},
};

/** Tabs whose names changed; the old name in `?view=` still opens the right tab. */
const viewAliases: Partial<Record<PageId, Record<string, string>>> = {
  chats: {chats: '', requests: 'rules', shared: 'rules', defaults: 'rules'},
  messages: {messages: '', imports: 'import'},
  memory: {working: 'notes', learned: 'facts', relations: 'people', graph: 'people', honcho: 'longterm'},
  system: {health: '', connections: '', maintenance: 'backups'},
  settings: {features: '', speed: 'advanced'},
  connections: {connections: '', yours: '', projects: ''},
};
/** The same for a page's sub-tabs, in `?tab=`. */
const tabAliases: Partial<Record<PageId, Record<string, string>>> = {
  usage: {days: '', replies: 'speed'},
};

/**
 * The page a location hash shows. `hash` is the corrected address when the
 * given one used an old name, so the address bar can be rewritten in place.
 */
export function resolveRoute(hash: string): {page: PageId; hash: string | null} {
  const [key = '', search = ''] = hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(search);
  let page: PageId;
  let changed = false;
  if ((pageIds as readonly string[]).includes(key)) page = key as PageId;
  else if (aliases[key]) {
    const alias = aliases[key]!;
    // A memory-access request link opens that exact request in the Inbox.
    const request = params.get('request');
    if (request && (key === 'memoryMap' || key === 'entities'))
      return {page: 'inbox', hash: '#inbox?' + new URLSearchParams({kind: 'memory_access', decision: request})};
    page = alias.page;
    if (alias.view && !params.has('view')) params.set('view', alias.view);
    changed = true;
  } else return {page: 'home', hash: key ? '#home' : null};
  const view = params.get('view');
  // Usage was a System tab; it is its own page now.
  if (page === 'system' && view === 'usage') return {page: 'usage', hash: '#usage'};
  // Connections was a Settings tab, with Notion and GitHub sub-tabs; it is its own page now (ADR-0271).
  if (page === 'settings' && view === 'connections')
    return {page: 'connections', hash: params.get('tab') === 'github' ? '#connections?view=github' : '#connections'};
  // Runs were an Inbox tab; a schedule's runs are on the Schedules page.
  if (page === 'inbox' && (view === 'runs' || params.get('tab') === 'runs' || params.has('run')))
    return {page: 'schedules', hash: '#schedules'};
  // Projects was a Memory tab; it is its own page now (ADR-0466).
  if (page === 'memory' && view === 'projects') {
    params.delete('view');
    const query = params.toString();
    return {page: 'projects', hash: '#projects' + (query ? '?' + query : '')};
  }
  const renamed = view !== null ? viewAliases[page]?.[view] : undefined;
  if (renamed !== undefined) {
    if (renamed) params.set('view', renamed);
    else params.delete('view');
    changed = true;
  }
  // What long-term memory learned and its hidden facts were sub-tabs of it; they are Memory › Facts now. One chat's or
  // one person's facts were linked without naming the sub-tab.
  if (page === 'memory' && params.get('view') === 'longterm') {
    const tab = params.get('tab');
    if (tab === 'facts' || tab === 'cleanup' || (!tab && (params.has('chat') || params.has('about')))) {
      params.set('view', 'facts');
      params.delete('tab');
      if (tab === 'cleanup') params.set('list', 'hidden');
      changed = true;
    }
  }
  const renamedTab = tabAliases[page]?.[params.get('tab') ?? ''];
  if (renamedTab !== undefined) {
    if (renamedTab) params.set('tab', renamedTab);
    else params.delete('tab');
    changed = true;
  }
  if (!changed) return {page, hash: null};
  const query = params.toString();
  return {page, hash: '#' + page + (query ? '?' + query : '')};
}

/** The one thing a page opens in place of its list. */
const openItem: Partial<Record<PageId, string>> = {projects: 'project', chats: 'chat', members: 'member'};
/**
 * What the page shows, for starting at its top: the page, its tab, and the open project, chat or member. A side panel, a
 * filter and the next page of a table are the same place.
 */
export function placeOf(hash: string): string {
  const {page} = resolveRoute(hash);
  const params = new URLSearchParams(hash.split('?')[1] ?? '');
  return [page, ...['view', 'tab', openItem[page]].map(name => (name && params.get(name)) || '')].join('|');
}

/**
 * Where a page keeps the same forms on the screen: its sub-tabs stay mounted, Settings keeps a tab that has unsaved edits,
 * and Members keeps its list behind an open member. Another page, tab, project or chat drops them.
 */
export function formsOf(hash: string): string {
  const [page, view, , item] = placeOf(hash).split('|');
  return page === 'settings' || page === 'members' ? page : [page, view, item].join('|');
}

export function currentParams(): URLSearchParams {
  return new URLSearchParams(location.hash.split('?')[1] ?? '');
}

/** A link to a page, optionally with a tab and other details. */
export function href(page: PageId, params: Record<string, string | null | undefined> = {}): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const text = query.toString();
  return '#' + page + (text ? '?' + text : '');
}

/** Changes details of the current address without adding a history entry for each keystroke. */
export function setParams(patch: Record<string, string | null | undefined>, replace = false) {
  const [page = 'home'] = location.hash.replace(/^#/, '').split('?');
  const params = currentParams();
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined || value === '') params.delete(key);
    else params.set(key, value);
  }
  const query = params.toString();
  const next = '#' + page + (query ? '?' + query : '');
  if (next === location.hash) return;
  if (replace) {
    history.replaceState(null, '', next);
    dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = next;
}
