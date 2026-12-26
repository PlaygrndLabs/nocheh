/**
 * The open tasks of the phone's Tasks page where they belong, as on the dashboard's Tasks › Open: each list, the groups
 * of a project in it, and their tasks. The levels down to what the page shows are left out. A task is dragged by its
 * handle among those it stands with, which changes its place in its list (ADR-0525).
 */
import * as React from 'react';
import {Users} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import type {FindChat} from '../lib/chats-model';
import {Details} from '../ui/details';
import {useDragLines} from '../ui/drag';
import {SectionCard} from '../ui/phone';
import {TreeLink} from '../ui/tree';
import {archivedScopes, liveScopes, scopeName, type Scope, type Task, type TaskSettings} from '../pages/tasks/model';
import type {Put} from '../pages/tasks/order';
import {byPlace, tasksIn, type Place} from '../pages/tasks/places';
import {MoveSheet} from './move';
import {placeHref} from './places';

/** A name in a heading takes a thumb over the whole height of that heading. */
const reach = '-my-2 inline-block py-3';

type Shown = {scope: string; group: string | null};

export function ByPlace({
  tasks,
  scopes,
  shown,
  find,
  settings,
  line,
  put,
}: {
  tasks: Task[];
  scopes: Scope[];
  shown: Shown;
  find: FindChat;
  settings: TaskSettings;
  /** The line of a task that stands under one place: it says where the task is only below that. */
  line: (task: Task, shown: Shown, handle: React.ReactNode) => React.ReactNode;
  put: (task: Task, change: Put) => void;
}) {
  const [moving, setMoving] = React.useState<string | null>(null);
  const drag = useDragLines<HTMLDivElement>({
    onDrop: (id, {before, after}) => {
      const task = tasks.find(item => item.id === id);
      if (task) put(task, {before, after});
    },
  });
  /** The tasks of one place, in the order of their list. */
  const lines = (some: Task[], shown: Shown, className?: string) => (
    <ul data-lines={shown.group ?? shown.scope} className={className}>
      {some.map(task =>
        line(task, shown, drag.handle(task.id, {label: `Move “${task.title}”`, onTap: () => setMoving(task.id)})),
      )}
    </ul>
  );
  /** A group's tasks with those of its topics: each line says its topic, so they need not stand topic by topic. */
  const inOrder = (place: Place) => {
    const inside = new Set(tasksIn(place));
    return tasks.filter(task => inside.has(task));
  };
  const page = (cards: React.ReactNode) => (
    <div ref={drag.root} className="space-y-4">
      {cards}
      <MoveSheet
        task={tasks.find(task => task.id === moving)}
        settings={settings}
        put={put}
        step={drag.step}
        onClose={() => setMoving(null)}
      />
    </div>
  );
  const listOf = (id: string) => tasks.filter(task => (task.project_id ?? 'personal') === id);
  /** What is in a list. A personal task is nobody's group's: its line says the group. */
  const inList = (id: string, of: Task[]) => (id === 'personal' ? {whole: of, groups: []} : byPlace(of, find));

  if (shown.group) return page(<SectionCard>{lines(tasks, shown)}</SectionCard>);
  const one = shown.scope !== 'all' ? shown.scope : scopes.length === 1 ? scopes[0]!.id : null;
  if (one) {
    const {whole, groups} = inList(one, tasks);
    return page(
      <>
        {!!whole.length && (
          <SectionCard
            {...(groups.length ? {title: 'Whole project', label: 'Whole project', count: whole.length} : {})}
          >
            {lines(whole, {scope: one, group: null})}
          </SectionCard>
        )}
        {groups.map(place => {
          const inside = inOrder(place);
          return (
            <SectionCard
              key={place.spot.id}
              title={
                <TreeLink className={reach} href={placeHref(one, place.spot.id)}>
                  {place.spot.name}
                </TreeLink>
              }
              label={place.spot.name}
              count={inside.length}
            >
              {lines(inside, {scope: one, group: place.spot.id})}
            </SectionCard>
          );
        })}
      </>,
    );
  }
  const card = (scope: Scope) => {
    const {whole, groups} = inList(scope.id, listOf(scope.id));
    return (
      <SectionCard
        key={scope.id}
        title={
          <TreeLink className={reach} href={placeHref(scope.id)}>
            {scopeName(scope)}
          </TreeLink>
        }
        label={scopeName(scope)}
        count={listOf(scope.id).length}
      >
        {!!whole.length && lines(whole, {scope: scope.id, group: null})}
        {groups.map(place => {
          const inside = inOrder(place);
          return (
            <section key={place.spot.id} aria-label={place.spot.name} className="border-t first:border-t-0">
              <h3 className="flex min-h-10 items-center gap-2 border-b bg-muted/40 px-4 py-1.5 text-sm font-medium">
                <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <TreeLink className={reach} href={placeHref(scope.id, place.spot.id)}>
                  {place.spot.name}
                </TreeLink>
                <Badge variant="secondary" className="tabular-nums">
                  {inside.length}
                </Badge>
              </h3>
              {lines(inside, {scope: scope.id, group: place.spot.id}, 'pl-4')}
            </section>
          );
        })}
      </SectionCard>
    );
  };
  const filled = scopes.filter(scope => listOf(scope.id).length);
  const archived = archivedScopes(filled);
  return page(
    <>
      {liveScopes(filled).map(card)}
      {!!archived.length && (
        <Details className="px-1" summary={`Archived projects (${archived.length})`}>
          <div className="-mx-1 space-y-4">{archived.map(card)}</div>
        </Details>
      )}
    </>,
  );
}
