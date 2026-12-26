/**
 * The same open tasks as the list, as a board (ADR-0523): a card for each stage, in the order of the stages, so what is
 * under way stands together whatever list it is in. A task is dragged by its handle, up or down or into another stage's
 * card (ADR-0525), so an empty stage has a card too. Tasks of several lists stand list by list in a stage, as each list
 * has its own order. The stages are those of the dashboard's Tasks › Board.
 */
import * as React from 'react';
import {Details} from '../ui/details';
import {useDragLines} from '../ui/drag';
import {SectionCard} from '../ui/phone';
import {TreeLink} from '../ui/tree';
import {
  boardColumns,
  listByList,
  scopeName,
  type Scope,
  type Task,
  type TaskSettings,
  type TaskStatus,
} from '../pages/tasks/model';
import type {Put} from '../pages/tasks/order';
import {MoveSheet} from './move';
import {placeHref} from './places';

export function PhoneBoard({
  tasks: all,
  scopes,
  settings,
  scope,
  line,
  put,
}: {
  tasks: Task[];
  scopes: Scope[];
  settings: TaskSettings;
  /** The list the page shows, or 'all': a project may have stages of its own (ADR-0392). */
  scope: string;
  /** The line of a task, which says its list unless `named`: then that stands over it. */
  line: (
    task: Task,
    at: {column?: TaskStatus; handle?: React.ReactNode; run?: string; named?: boolean},
  ) => React.ReactNode;
  put: (task: Task, change: Put) => void;
}) {
  const [moving, setMoving] = React.useState<string | null>(null);
  const {columns, columnOf, stageIn} = boardColumns(settings, scope);
  // With every list shown, the tasks of archived projects are folded away at the end.
  const archived = (task: Task) =>
    scope === 'all' && scopes.find(row => row.id === task.project_id)?.state === 'archived';
  const tasks = listByList(
    all.filter(task => !archived(task)),
    scopes,
  );
  const kept = all.filter(archived);
  const listOf = (task: Task) => task.project_id ?? 'personal';
  const named = scope === 'all' && new Set(tasks.map(listOf)).size > 1;
  // A stage that is gone from the settings has no card of its own; its tasks stand in the first.
  const standsIn = (task: Task) => columnOf(task) ?? columns[0]!.id;
  const drag = useDragLines<HTMLDivElement>({
    into: (id, list) => {
      const task = tasks.find(item => item.id === id);
      return !!task && !!stageIn(task, list);
    },
    runs: scopes.map(row => row.id),
    onDrop: (id, {list, before, after}) => {
      const task = tasks.find(item => item.id === id);
      if (!task) return;
      const finished = columns.find(column => column.id === list)?.category === 'done';
      put(task, {
        status: standsIn(task) === list ? task.status : (stageIn(task, list) ?? task.status),
        // A finished task has no place among the open ones.
        ...(finished ? {} : {before, after}),
      });
    },
  });
  return (
    <div ref={drag.root} className="space-y-4">
      {columns.map(column => {
        const inside = tasks.filter(task => standsIn(task) === column.id);
        return (
          <SectionCard
            key={column.id}
            title={column.name}
            label={column.name}
            tone={column.color}
            count={inside.length || undefined}
            className="data-over:border-primary"
            action={!inside.length && <span className="text-xs text-muted-foreground">Drag a task here</span>}
          >
            <ul data-lines={column.id}>
              {inside.map((task, index) => (
                <React.Fragment key={task.id}>
                  {named && (!index || listOf(inside[index - 1]!) !== listOf(task)) && (
                    <li className="border-b bg-muted/40 px-4 text-xs text-muted-foreground">
                      <TreeLink className="inline-block py-1.5" href={placeHref(listOf(task))}>
                        {scopeName(scopes.find(row => row.id === listOf(task)))}
                      </TreeLink>
                    </li>
                  )}
                  {line(task, {
                    column,
                    named,
                    run: listOf(task),
                    handle: drag.handle(task.id, {label: `Move “${task.title}”`, onTap: () => setMoving(task.id)}),
                  })}
                </React.Fragment>
              ))}
            </ul>
          </SectionCard>
        );
      })}
      {!!kept.length && (
        <Details className="px-1" summary={`Tasks of archived projects (${kept.length})`}>
          <SectionCard className="-mx-1">
            <ul>{kept.map(task => line(task, {}))}</ul>
          </SectionCard>
        </Details>
      )}
      <MoveSheet
        task={tasks.find(task => task.id === moving)}
        settings={settings}
        put={put}
        step={drag.step}
        onClose={() => setMoving(null)}
      />
    </div>
  );
}
