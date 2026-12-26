/**
 * Open tasks where they belong: each list, the groups of a project, their topics, and the tasks under them, with each
 * task's subtasks a step further in. A task that tracks a topic (ADR-0393) is that topic's own line, so nothing stands
 * twice. Tasks of archived projects wait in a fold at the end. A task is dragged among those it stands with, which changes
 * its place in its list (ADR-0525).
 */
import * as React from 'react';
import {Archive, FolderKanban, Hash, User, Users} from 'lucide-react';
import type {FindChat} from '../../lib/chats-model';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {lineProps, useDragLines} from '../../ui/drag';
import {many, Tree, TreeLink, TreeNote, TreeRow} from '../../ui/tree';
import {chatHref} from '../chats/shared';
import {archivedScopes, liveScopes, scopeName, type Scope, type Task, type TaskPage, type TaskSettings} from './model';
import type {Put} from './order';
import {byPlace, PlacePath, tasksIn, type Place, type Spot} from './places';
import {DueCell, PartOf, PriorityCell, RowActions, StageCell, TaskCheck, TaskWords, useTaskActions} from './row';

/** With more tasks than this, topics start folded: the page then opens on what there is, not on a long scroll. */
const MANY_TASKS = 25;

type Shared = {
  settings: TaskSettings;
  today: string;
  find: FindChat;
  /** Tasks found by a search under the task they are part of; null when nothing is searched for. */
  found: Map<string, Task[]> | null;
  topicsOpen: boolean;
  /** What a task is dragged by. */
  handle: (task: Task) => React.ReactNode;
  onOpen: (task: string) => void;
};
const SharedContext = React.createContext<Shared | null>(null);
const useShared = () => React.useContext(SharedContext)!;

const columns: [string, ...string[]] = ['Task', 'Status', 'Priority', 'Due'];

export function TaskTree({
  tasks,
  scopes,
  scope,
  group,
  searching,
  put,
  ...shared
}: Omit<Shared, 'found' | 'topicsOpen' | 'handle'> & {
  tasks: Task[];
  scopes: Scope[];
  /** The list shown: 'all', or one of them, which is then not a level of its own. */
  scope: string;
  /** The one group or topic shown, or null. */
  group: string | null;
  searching: boolean;
  put: (task: Task, change: Put) => void;
}) {
  const drag = useDragLines<HTMLDivElement>({
    onDrop: (id, {before, after}) => {
      const task = tasks.find(item => item.id === id);
      if (task) put(task, {before, after});
    },
  });
  const handle = (task: Task) =>
    drag.handle(task.id, {
      label: `Move “${task.title}”`,
      hint: 'Drag to change the order',
      className: 'size-8',
    });
  // A search finds subtasks too: one stands under its task when that was found as well.
  const found = searching ? new Map<string, Task[]>(tasks.map(task => [task.id, []])) : null;
  const tops = tasks.filter(task => {
    const over = task.parent_id && found?.get(task.parent_id);
    if (over) over.push(task);
    return !over;
  });
  const listOf = (id: string) => tops.filter(task => (task.project_id ?? 'personal') === id);
  const filled = scopes.filter(item => listOf(item.id).length);
  const archived = archivedScopes(filled);
  const one = scope !== 'all' ? scope : scopes.length === 1 ? scopes[0]!.id : null;
  const places = group ? byPlace(tops, shared.find).groups : [];
  const chosen = places.flatMap(place => [place, ...place.topics]).find(place => place.spot.id === group);
  let rows: React.ReactNode;
  // The levels down to the chosen list, group or topic are the same for every task, so they are left out.
  if (chosen) rows = <PlaceTasks place={chosen} />;
  else if (one) rows = <ListTasks personal={one === 'personal'} tasks={tops} />;
  else
    rows = (
      <>
        {liveScopes(filled).map(item => (
          <ListRow key={item.id} scope={item} tasks={listOf(item.id)} />
        ))}
        {archived.length > 0 && (
          <TreeRow
            id="tasks:archived"
            name="the tasks of archived projects"
            icon={Archive}
            open={false}
            quiet
            title={<span className="font-medium">Archived projects</span>}
            holds={<Holds tasks={archived.flatMap(item => listOf(item.id))} />}
            cells={[null, null, null]}
          >
            {archived.map(item => (
              <ListRow key={item.id} scope={item} tasks={listOf(item.id)} />
            ))}
          </TreeRow>
        )}
      </>
    );
  return (
    <SharedContext.Provider value={{...shared, handle, found, topicsOpen: tasks.length <= MANY_TASKS}}>
      <div ref={drag.root}>
        <Tree label="Tasks" columns={columns} openAll={searching} wide lines="tasks">
          {rows}
        </Tree>
      </div>
    </SharedContext.Provider>
  );
}

/** "3 tasks · 1 overdue". As on the tabs, a subtask counts with its task, unless a search found it. */
function Holds({tasks}: {tasks: Task[]}) {
  const {today, found} = useShared();
  const overdue = tasks.filter(task => task.due_on && task.due_on < today).length;
  const count = tasks.reduce((sum, task) => sum + 1 + (found?.get(task.id)?.length ?? 0), 0);
  return (
    <>
      {many(count, 'task')}
      {overdue > 0 && <span className="text-destructive"> · {overdue} overdue</span>}
    </>
  );
}

/** One list: your own, or a project's. */
function ListRow({scope, tasks}: {scope: Scope; tasks: Task[]}) {
  const personal = scope.id === 'personal';
  return (
    <TreeRow
      id={scope.id}
      name={scopeName(scope)}
      icon={personal ? User : scope.state === 'archived' ? Archive : FolderKanban}
      quiet={scope.state === 'archived'}
      title={
        <TreeLink strong href={personal ? href('tasks', {list: 'personal'}) : href('projects', {project: scope.id})}>
          {scopeName(scope)}
        </TreeLink>
      }
      holds={<Holds tasks={tasks} />}
      cells={[null, null, null]}
    >
      <ListTasks personal={personal} tasks={tasks} />
    </TreeRow>
  );
}

/** What is in a list. A personal task is nobody's group's: a group on it is only said after its name. */
function ListTasks({personal, tasks}: {personal: boolean; tasks: Task[]}) {
  const {find} = useShared();
  if (personal) return <Lines tasks={tasks} run="personal" placed />;
  const {whole, groups} = byPlace(tasks, find);
  return (
    <>
      <Lines tasks={whole} run={whole[0]?.project_id ?? ''} />
      {groups.map(place => (
        <PlaceRow key={place.spot.id} place={place} icon={Users} />
      ))}
    </>
  );
}

/** A group or a topic: its name leads to its page in Chats, and what is in it is under it. */
function PlaceRow({place, icon}: {place: Place; icon: typeof Hash}) {
  const {topicsOpen} = useShared();
  const {spot, tracked, tasks, topics} = place;
  const open = icon === Users || topicsOpen;
  const inside = tasks.length + topics.length > 0 && <PlaceTasks place={{...place, tracked: null}} />;
  const rest = [...tasks, ...topics.flatMap(tasksIn)];
  if (tracked)
    return (
      <TaskLine task={tracked} spot={spot} icon={icon} open={open} rest={rest}>
        {inside}
      </TaskLine>
    );
  return (
    <TreeRow
      id={spot.id}
      name={spot.name}
      icon={icon}
      open={open}
      title={<TreeLink href={chatHref(spot.id)}>{spot.name}</TreeLink>}
      holds={<Holds tasks={rest} />}
      cells={[null, null, null]}
    >
      {inside}
    </TreeRow>
  );
}

function PlaceTasks({place: {spot, tracked, tasks, topics}}: {place: Place}) {
  return (
    <>
      {tracked && <TaskLine task={tracked} />}
      <Lines tasks={tasks} run={`${tasks[0]?.project_id}:${spot.id}`} />
      {topics.map(topic => (
        <PlaceRow key={topic.spot.id} place={topic} icon={Hash} />
      ))}
    </>
  );
}

/** The tasks that stand together in one place, `run`, dragged among each other. A search shows no order to change. */
function Lines({tasks, run, placed}: {tasks: Task[]; run: string; placed?: boolean}) {
  const {found} = useShared();
  const some = tasks.length > 1 && !found;
  return tasks.map(task => <TaskLine key={task.id} task={task} placed={placed} run={some ? run : undefined} />);
}

/**
 * One task. With `spot` it is the line of the group or topic it tracks, which the sign before its name opens, and the
 * other tasks there are its `children`.
 */
function TaskLine({
  task,
  spot,
  icon: Icon,
  open,
  rest = [],
  placed,
  run,
  children,
}: {
  task: Task;
  spot?: Spot;
  icon?: typeof Hash;
  open?: boolean;
  rest?: Task[];
  /** Its group is said after its name, where no level above says it. */
  placed?: boolean;
  /** The tasks it can be dragged among. */
  run?: string;
  children?: React.ReactNode;
}) {
  const {settings, today, find, found, handle, onOpen} = useShared();
  const actions = useTaskActions(task);
  const parts = found?.get(task.id);
  // A subtask that a search found without its task.
  const alone = found && task.parent_id && !found.has(task.parent_id) ? task.parent_id : null;
  const aside = (spot || alone || (placed && task.group_id)) && (
    <>
      {spot && spot.name !== task.title && (
        <TreeLink href={chatHref(spot.id)} className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">
          {spot.name}
        </TreeLink>
      )}
      {rest.length > 0 && (
        <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
          <Holds tasks={rest} />
        </span>
      )}
      {alone && <PartOf parent={alone} onOpen={onOpen} />}
      {placed && task.group_id && (
        <PlacePath scope={null} space={task.group_id} find={find} className="min-w-0 truncate" />
      )}
    </>
  );
  return (
    <TreeRow
      id={spot?.id ?? task.id}
      name={`“${task.title}”`}
      open={!!open}
      below
      lead={
        <>
          <TaskCheck task={task} actions={actions} />
          {spot && Icon && (
            <a
              href={chatHref(spot.id)}
              aria-label={`Open the chat ${spot.name}`}
              title={spot.name}
              className="shrink-0 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <Icon aria-hidden className="size-4" />
            </a>
          )}
        </>
      }
      title={
        <div className="w-full min-w-0">
          <TaskWords task={task} error={actions.command.error} onOpen={() => onOpen(task.id)} aside={aside} />
        </div>
      }
      cells={[
        <StageCell key="stage" task={task} settings={settings} actions={actions} />,
        <PriorityCell key="priority" task={task} settings={settings} />,
        <DueCell key="due" task={task} today={today} />,
      ]}
      actions={
        <>
          <RowActions task={task} actions={actions} onOpen={() => onOpen(task.id)} />
          {run !== undefined ? handle(task) : !found && <span className="w-8" />}
        </>
      }
      line={run === undefined ? undefined : lineProps(task.id, run)}
    >
      {found
        ? parts?.map(part => <TaskLine key={part.id} task={part} />)
        : task.subtasks.open > 0 && <Subtasks parent={task.id} />}
      {children}
    </TreeRow>
  );
}

/** A task's open subtasks, asked for when they are first unfolded; the finished ones are in its panel. */
function Subtasks({parent}: {parent: string}) {
  const list = useResource<TaskPage>(`/tasks?state=open&parent=${parent}&limit=100&sort=manual`);
  if (!list.data)
    return <TreeNote columns={columns.length}>{list.error ? 'Couldn’t load the subtasks.' : 'Loading…'}</TreeNote>;
  return list.data.tasks.map(task => <TaskLine key={task.id} task={task} />);
}
