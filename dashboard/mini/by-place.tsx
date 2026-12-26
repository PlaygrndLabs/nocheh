/**
 * The open tasks of the phone's Tasks page where they belong, as on the dashboard's Tasks › Open: each list, the groups
 * of a project in it, and their tasks. The levels down to what the page shows are left out.
 */
import * as React from 'react';
import {Users} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import type {FindChat} from '../lib/chats-model';
import {Details} from '../ui/details';
import {SectionCard} from '../ui/phone';
import {TreeLink} from '../ui/tree';
import {archivedScopes, liveScopes, scopeName, type Scope, type Task} from '../pages/tasks/model';
import {byPlace, tasksIn} from '../pages/tasks/places';
import {placeHref} from './places';

/** A name in a heading takes a thumb over the whole height of that heading. */
const reach = '-my-2 inline-block py-3';

type Shown = {scope: string; group: string | null};
type Lines = (tasks: Task[], shown: Shown) => React.ReactNode;

export function ByPlace({
  tasks,
  scopes,
  shown,
  find,
  lines,
}: {
  tasks: Task[];
  scopes: Scope[];
  shown: Shown;
  find: FindChat;
  /** The lines of tasks that stand under one place, each saying where it is only below that. */
  lines: Lines;
}) {
  const listOf = (id: string) => tasks.filter(task => (task.project_id ?? 'personal') === id);
  /** What is in a list. A personal task is nobody's group's: its line says the group. */
  const inList = (id: string, of: Task[]) => (id === 'personal' ? {whole: of, groups: []} : byPlace(of, find));

  if (shown.group)
    return (
      <SectionCard>
        <ul>{lines(byPlace(tasks, find).groups.flatMap(tasksIn), shown)}</ul>
      </SectionCard>
    );
  const one = shown.scope !== 'all' ? shown.scope : scopes.length === 1 ? scopes[0]!.id : null;
  if (one) {
    const {whole, groups} = inList(one, tasks);
    return (
      <>
        {!!whole.length && (
          <SectionCard
            {...(groups.length ? {title: 'Whole project', label: 'Whole project', count: whole.length} : {})}
          >
            <ul>{lines(whole, {scope: one, group: null})}</ul>
          </SectionCard>
        )}
        {groups.map(place => {
          const inside = tasksIn(place);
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
              <ul>{lines(inside, {scope: one, group: place.spot.id})}</ul>
            </SectionCard>
          );
        })}
      </>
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
        {!!whole.length && <ul>{lines(whole, {scope: scope.id, group: null})}</ul>}
        {groups.map(place => {
          const inside = tasksIn(place);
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
              <ul className="pl-4">{lines(inside, {scope: scope.id, group: place.spot.id})}</ul>
            </section>
          );
        })}
      </SectionCard>
    );
  };
  const filled = scopes.filter(scope => listOf(scope.id).length);
  const archived = archivedScopes(filled);
  return (
    <>
      {liveScopes(filled).map(card)}
      {!!archived.length && (
        <Details className="px-1" summary={`Archived projects (${archived.length})`}>
          <div className="-mx-1 space-y-4">{archived.map(card)}</div>
        </Details>
      )}
    </>
  );
}
