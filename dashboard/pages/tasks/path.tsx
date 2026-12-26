/** Where a task is: its list, then the group and the topic it is about, then the task it is part of. */
import {chatName, unknownChat, type Chat, type FindChat} from '../../lib/chats-model';
import {currentParams, href} from '../../lib/routes';
import {PathLine, type Step} from '../../ui/item-header';
import {chatHref} from '../chats/shared';
import {scopeName, type Detail, type Scope, type Task} from './model';

export type Place = {
  list: Scope | undefined;
  group: Chat | null;
  topic: Chat | null;
  /** The group is one of the list's own. A task may also just be about a group elsewhere, and then it is not inside it. */
  inside: boolean;
};
export function placeOf(task: Pick<Task, 'project_id' | 'group_id'>, scopes: Scope[], find: FindChat): Place {
  const list = scopes.find(row => row.id === (task.project_id ?? 'personal'));
  const chat = find(task.group_id);
  const topic = chat?.kind === 'topic' ? chat : null;
  const parent = topic?.parent_space;
  const group = parent ? (find(parent) ?? unknownChat(parent, topic!.parent_name ?? 'Group')) : topic ? null : chat;
  return {list, group, topic, inside: !!group && !!list?.chats?.includes(group.space_id)};
}

/** A list's name where a task or a page says which one it is; an archived project says that it is. */
export const listName = (list: Scope | undefined) =>
  scopeName(list) + (list?.state === 'archived' ? ' (archived)' : '');

/** This page with another task open. */
const taskHref = (id: string) => {
  const params = currentParams();
  params.set('task', id);
  params.delete('edit');
  return location.hash.split('?')[0] + '?' + params;
};
/** On the dashboard a project and a chat have pages of their own; the personal list is the Tasks page. */
const pageHref = (list: string, space?: string) =>
  space ? chatHref(space) : list === 'personal' ? href('tasks', {list}) : href('projects', {project: list});

/** The way up from a task, each step a link. */
export function TaskPath({
  task,
  scopes,
  find,
  placeHref = pageHref,
}: {
  task: Detail;
  scopes: Scope[];
  find: FindChat;
  /** Where a list, or a group or topic in it, leads; the phone app has only its own lists. */
  placeHref?: (list: string, space?: string) => string;
}) {
  const {list, group, topic, inside} = placeOf(task, scopes, find);
  // The lists come with the page behind the task, and may still be on their way.
  if (!list) return null;
  const path: Step[] = [{label: listName(list), href: placeHref(list.id)}];
  if (inside)
    for (const chat of [group, topic])
      if (chat) path.push({label: chatName(chat), href: placeHref(list.id, chat.space_id)});
  if (task.parent) path.push({label: task.parent.title, href: taskHref(task.parent.id)});
  return <PathLine path={path} />;
}
