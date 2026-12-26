/** The places the phone's Tasks page can show: a list, or one group or topic of a project's list. */
import {chatName, chatPath, switchable, type Chat, type FindChat} from '../lib/chats-model';
import {useParam} from '../lib/navigation';
import {currentParams} from '../lib/routes';
import type {Step} from '../ui/item-header';
import type {Scope, Task} from '../pages/tasks/model';
import {listName, placeOf} from '../pages/tasks/path';

/** The place in the address, named as the dashboard names it: `list` a project, `group` a group or topic in it. */
export function usePlace(): {scope: string; group: string | null} {
  const scope = useParam('list') || 'all';
  const group = useParam('group');
  return {scope, group: scope === 'all' || scope === 'personal' ? null : group};
}

/** Tasks showing one place: as the board where that is open, else as the list, with the tag that is chosen. */
export const placeHref = (list: string, group?: string | null): string => {
  const now = currentParams();
  const tag = now.get('tag');
  return (
    '#tasks?' +
    new URLSearchParams({
      ...(now.get('view') === 'board' ? {view: 'board'} : {}),
      list,
      ...(group ? {group} : {}),
      ...(tag ? {tag} : {}),
    })
  );
};

/** A project's groups by name, those Nocheh is no longer in last. */
export const groupsOf = (scope: Scope, find: FindChat): Chat[] =>
  (scope.chats ?? [])
    .map(find)
    .filter((chat): chat is Chat => chat?.kind === 'group')
    .sort((a, b) => Number(switchable(b)) - Number(switchable(a)) || chatName(a).localeCompare(chatName(b)));

/** A chat as a place, "Group › Topic"; what it is comes from the chat directory, never from its id (ADR-0252). */
export const placeName = (chat: Chat | null): string => (chat ? chatPath(chat) : 'A group');
/** Its own name, for where the page already says what holds it. */
export const ownName = (chat: Chat | null): string => (chat ? chatName(chat) : 'A group');

/** The steps above the group or topic a page shows, each showing that place instead; none above a whole list. */
export function wayUp(shown: {scope: string; group: string | null}, scopes: Scope[], find: FindChat): Step[] {
  if (!shown.group) return [];
  const list = scopes.find(row => row.id === shown.scope);
  const chat = find(shown.group);
  return [
    ...(list ? [{label: listName(list), href: placeHref(list.id)}] : []),
    ...(chat?.kind === 'topic' && chat.parent_space
      ? [{label: chat.parent_name?.trim() || 'Group', href: placeHref(shown.scope, chat.parent_space)}]
      : []),
  ];
}

/**
 * Where a task is, as far as the page does not say it already: "Group › Topic", only the topic in a group's own list, and
 * the list's name for a task that names no group of it.
 */
export function placeBelow(
  task: Task,
  shown: {scope: string; group: string | null},
  scopes: Scope[],
  find: FindChat,
): string {
  const {list, group, topic, inside} = placeOf(task, scopes, find);
  // The task that tracks a topic is named after it.
  const own = topic && chatName(topic) !== task.title ? topic : null;
  if (shown.group) return own && own.space_id !== shown.group ? chatName(own) : '';
  const about = [group, own]
    .filter(chat => !!chat)
    .map(chatName)
    .join(' › ');
  return shown.scope !== 'all' || inside ? about : [listName(list), about].filter(Boolean).join(' · ');
}
