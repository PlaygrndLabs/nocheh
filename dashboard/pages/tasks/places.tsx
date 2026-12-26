/** Where a task belongs, from the outside in: its list, the group it is about, and the topic of that group. */
import * as React from 'react';
import {byTopicKey, chatName, type Chat, type FindChat} from '../../lib/chats-model';
import {href} from '../../lib/routes';
import {cn} from '../../lib/utils';
import {chatHref} from '../chats/shared';
import {scopeName, type Scope, type Task} from './model';

/** A group or a topic, by the name the chat directory holds. */
export type Spot = {id: string; name: string; chat: Chat | null};

/**
 * The group a chat is, or the group and the topic. What a chat is comes from the chat directory, never from its id
 * (ADR-0252): one it doesn't know stands as a group of its own.
 */
export function spotOf(find: FindChat, space: string): {group: Spot; topic: Spot | null} {
  const chat = find(space);
  if (chat?.kind === 'topic' && chat.parent_space) {
    const parent = find(chat.parent_space);
    return {
      group: {
        id: chat.parent_space,
        name: parent ? chatName(parent) : chat.parent_name?.trim() || 'A group',
        chat: parent,
      },
      topic: {id: space, name: chatName(chat), chat},
    };
  }
  return {group: {id: space, name: chat ? chatName(chat) : 'A group', chat}, topic: null};
}

/** Groups by name; topics as their app numbers them. */
export const bySpot = (a: Spot, b: Spot) =>
  a.chat?.kind === 'topic' && b.chat?.kind === 'topic' ? byTopicKey(a.chat, b.chat) : a.name.localeCompare(b.name);

/** A group or a topic with the tasks in it. `tracked` is the task that tracks it, which stands as its line. */
export type Place = {spot: Spot; tracked: Task | null; tasks: Task[]; topics: Place[]};
export const tasksIn = (place: Place): Task[] => [
  ...(place.tracked ? [place.tracked] : []),
  ...place.tasks,
  ...place.topics.flatMap(tasksIn),
];

const placeOf = (places: Place[], spot: Spot): Place => {
  let place = places.find(item => item.spot.id === spot.id);
  if (!place) places.push((place = {spot, tracked: null, tasks: [], topics: []}));
  return place;
};

/** The tasks of one list by what they are about: those of the whole project first, then its groups with their topics. */
export function byPlace(tasks: Task[], find: FindChat): {whole: Task[]; groups: Place[]} {
  const whole: Task[] = [],
    groups: Place[] = [];
  for (const task of tasks) {
    if (!task.group_id) {
      whole.push(task);
      continue;
    }
    const {group, topic} = spotOf(find, task.group_id);
    let place = placeOf(groups, group);
    if (topic) place = placeOf(place.topics, topic);
    if (task.tracks_topic && !place.tracked) place.tracked = task;
    else place.tasks.push(task);
  }
  const sort = (places: Place[]) => places.sort((a, b) => bySpot(a.spot, b.spot));
  for (const group of sort(groups)) sort(group.topics);
  return {whole, groups};
}

/** "Aurora field guide › Aurora planning › Iceland", each name a link to that very thing. `scope` null leaves the list out. */
export function PlacePath({
  scope,
  space,
  find,
  className,
}: {
  scope: Scope | null;
  space: string | null;
  find: FindChat;
  className?: string;
}) {
  const spot = space ? spotOf(find, space) : null;
  const steps = [
    scope && {
      name: scopeName(scope),
      href: scope.id === 'personal' ? href('tasks', {list: 'personal'}) : href('projects', {project: scope.id}),
    },
    spot && {name: spot.group.name, href: chatHref(spot.group.id)},
    spot?.topic && {name: spot.topic.name, href: chatHref(spot.topic.id)},
  ].filter((step): step is {name: string; href: string} => !!step);
  return (
    <span className={cn('text-xs break-words text-muted-foreground', className)}>
      {steps.map((step, index) => (
        <React.Fragment key={index}>
          {index > 0 && ' › '}
          <a
            href={step.href}
            dir="auto"
            className="rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {step.name}
          </a>
        </React.Fragment>
      ))}
    </span>
  );
}
