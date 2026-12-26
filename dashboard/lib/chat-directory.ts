/**
 * The chat directory as the dashboard reads it (ADR-0252): every chat with what it is (private chat, group or topic,
 * its group, its app ids, whether it is the owner's), from /conversations. Nothing here works anything out from a
 * chat's id. The first 100 chats are loaded; a chat past them is looked up by itself, once, so it is still named. A
 * lookup that fails is asked again a little later: until one answers, the chat is not settled, which is not the same
 * as unknown. A page that shows chats inside each other reads every page of the list (`useWholeDirectory`), or a group's
 * topics would be missing from it.
 */
import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {apiGet} from './api';
import {useResource, type Snapshot} from './resource';
import {appIds, groupOf, parentOf, type Chat, type Directory} from './chats-model';

const lookups = new Map<string, Chat | null>();
const asked = new Set<string>();
const retryAfter = 10000;
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version++;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** Whether an app id is this chat's own: a topic carries its chat's ids too, and is never what they name. */
const byLabel = (chat: Chat, external: string) => chat.kind !== 'topic' && appIds(chat).includes(external);
const named = (chat: Chat, key: string) => chat.space_id === key || byLabel(chat, key);
async function lookUp(key: string) {
  if (asked.has(key)) return;
  asked.add(key);
  try {
    const page = await apiGet<Directory>('/conversations?limit=100&q=' + encodeURIComponent(key));
    lookups.set(key, page?.items?.find(item => named(item, key)) ?? null);
  } catch {
    // Not an answer: the chat stays unsettled and is asked again, never taken as unknown.
    setTimeout(() => {
      asked.delete(key);
      notify();
    }, retryAfter);
    return;
  }
  notify();
}
// Names looked up one by one are fetched again after any change, as the loaded list is.
if (typeof window !== 'undefined')
  window.addEventListener('nocheh:refresh', () => {
    lookups.clear();
    asked.clear();
    notify();
  });

export type ChatDirectoryView = ReturnType<typeof useChatDirectory>;

const directoryPath = '/conversations?limit=100';

/** The directory with every chat in it, for a page that shows groups with their topics. */
export const useWholeDirectory = (interval = 30000) => useChatDirectory(interval, true);

export function useChatDirectory(interval = 30000, whole = false) {
  const [directory, all] = useWholeList(directoryPath, interval, whole);
  useSyncExternalStore(subscribe, () => version);
  const misses = useRef(new Set<string>());
  // While the further pages are read again the last whole list stays, so nothing jumps.
  const kept = useRef<Chat[] | null>(null);
  if (whole && all.complete) kept.current = all.items;
  const items = whole ? (all.loading && kept.current) || all.items : (directory.data?.items ?? []);
  // Chats may be missing from `items`; those a page still being read may bring are not looked up one by one.
  const partial = !!directory.data?.next_cursor && !(whole && all.complete);
  const more = partial && !(whole && all.loading);
  const looked = (key: string, match: (chat: Chat) => boolean): Chat | null => {
    const found = lookups.get(key);
    if (found && match(found)) return found;
    if (!lookups.has(key) && more && key.length <= 200) misses.current.add(key);
    return null;
  };
  /** A chat by its Nocheh id. */
  const find = (space: string | null | undefined): Chat | null => {
    if (!space) return null;
    return items.find(item => item.space_id === space) ?? looked(space, chat => chat.space_id === space);
  };
  /** The chat an app id names, current or old: how an archive original's raw scope is named. */
  const byAppId = (external: string | null | undefined): Chat | null => {
    if (!external) return null;
    return items.find(item => byLabel(item, external)) ?? looked(external, chat => byLabel(chat, external));
  };
  useEffect(() => {
    for (const key of misses.current) void lookUp(key);
    misses.current.clear();
  });
  /**
   * Whether the directory has answered what a chat is: the list is loaded and has it, or has every chat and not it, or
   * a lookup of it answered; for a topic, its chat too. A chat that isn't settled may still be a group, so it is never
   * dropped as private.
   */
  const settled = (space: string | null | undefined): boolean => {
    if (!space) return true;
    if (!directory.data) return false;
    const chat = find(space);
    if (chat) return chat.kind !== 'topic' || !chat.parent_space || settled(chat.parent_space);
    return !partial || lookups.has(space);
  };
  return {
    directory,
    items,
    more,
    find,
    byAppId,
    /** A group, or one of its topics. An unknown chat is no group. */
    isGroup: (space: string | null | undefined) => groupOf(find(space), find) !== null,
    settled,
    /** A chat the directory has answered is no group: a private chat, one of its topics, or one it doesn't know. */
    notGroup: (space: string | null | undefined) => settled(space) && groupOf(find(space), find) === null,
    /** The group of a group or of one of its topics. */
    groupOf: (space: string | null | undefined) => groupOf(find(space), find),
    /** A topic's chat. */
    parentOf: (space: string | null | undefined) => parentOf(find(space)),
  };
}

/** The groups Nocheh is on in (ADR-0253): the server filters before paging, so its pages hold only them. */
const servedPath = '/conversations?kind=group&state=active&limit=100';
/** Pages read after the first: enough for any owner's chats, and never an endless loop. */
const furtherPages = 20;

/** Reads up to `pages` pages of a /conversations list after `cursor`; complete when its last page said so. */
export async function readPages(
  get: (path: string) => Promise<Directory | null>,
  path: string,
  cursor: string,
  pages: number,
): Promise<{items: Chat[]; complete: boolean}> {
  const items: Chat[] = [];
  let after: string | null = cursor;
  for (let page = 0; after && page < pages; page++) {
    const next: Directory | null = await get(path + '&after=' + encodeURIComponent(after));
    items.push(...(next?.items ?? []));
    after = next?.next_cursor ?? null;
  }
  return {items, complete: !after};
}

/** The pages read after the first page's cursor: a read that failed holds none and says why. */
export type ServedRest = {cursor: string; items: Chat[]; complete: boolean; error: string};

/**
 * The list now: the first page, then the pages read after its cursor. Pages read after another cursor are never
 * used, since a chat that moved between the two would be in neither. `complete` says every chat of the list is in
 * `items`; `loading` that the list is still being read, so an incomplete list is not yet a problem. A read that failed
 * keeps the pages read before, so nothing flickers away, but the list is not complete: a group turned on or off since
 * may be missing or still listed.
 */
export function servedList(first: Snapshot<Directory>, rest: ServedRest | null) {
  if (!first.data) return {items: [] as Chat[], complete: false, loading: !first.error, error: first.error};
  const page = first.data.items ?? [],
    cursor = first.data.next_cursor ?? null;
  if (!cursor) return {items: page, complete: !first.error, loading: false, error: first.error};
  const after = rest?.cursor === cursor ? rest : null;
  const seen = new Set(page.map(chat => chat.space_id));
  return {
    items: after ? [...page, ...after.items.filter(chat => !seen.has(chat.space_id))] : page,
    complete: !first.error && !!after?.complete && !after.error,
    loading: !after,
    error: first.error || (after?.error ?? ''),
  };
}

/** The newest read of each list's further pages, so whatever shows the list on one screen reads them once. */
const further = new Map<string, {key: string; read: ReturnType<typeof readPages>; rest: ServedRest | null}>();
function readFurther(path: string, cursor: string, receivedAt: number | null) {
  const key = cursor + ' ' + receivedAt;
  const now = further.get(path);
  if (now?.key === key) return now;
  const next = {
    key,
    read: readPages(page => apiGet<Directory>(page), path, cursor, furtherPages),
    rest: null as ServedRest | null,
  };
  further.set(path, next);
  next.read.then(
    read => (next.rest = {cursor, ...read, error: ''}),
    () => {},
  );
  return next;
}

/**
 * A /conversations list with every page of it, and its first page on its own. The first page is a shared resource; the
 * pages after it, rare, are read again each time it is, and only when the `whole` list is wanted.
 */
function useWholeList(path: string, interval: number, whole = true) {
  const first = useResource<Directory>(path, interval);
  const cursor = (whole && first.data?.next_cursor) || null;
  const [rest, setRest] = useState<ServedRest | null>(() => further.get(path)?.rest ?? null);
  useEffect(() => {
    if (!cursor) return;
    let live = true;
    readFurther(path, cursor, first.receivedAt).read.then(
      read => live && setRest({cursor, ...read, error: ''}),
      (error: unknown) => {
        if (!live) return;
        const why = error instanceof Error ? error.message : 'Request unavailable';
        // A failed read again after the same cursor keeps what was read before, which may be out of date, so the list
        // says it is not complete; after a new cursor it has nothing.
        setRest(current =>
          current?.cursor === cursor ? {...current, error: why} : {cursor, items: [], complete: false, error: why},
        );
      },
    );
    return () => {
      live = false;
    };
  }, [path, cursor, first.receivedAt]);
  return [first, servedList(first, rest)] as const;
}

/**
 * Every group Nocheh is on in, whatever page of the whole directory each falls on: the groups the import page offers
 * and the name refresh asks Telegram about.
 */
export const useServedGroups = (interval = 60000) => useWholeList(servedPath, interval)[1];
