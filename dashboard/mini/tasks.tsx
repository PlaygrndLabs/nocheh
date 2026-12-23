/**
 * Tasks in the mini app: the same lists and owner API as the dashboard's Tasks page, laid out for a phone. One list
 * picker, one line that says what is due, four numbers that switch what shows, tasks as short lines in a card for each
 * status, a button that adds one, and a task that opens as its own page. The backlog and the dropped, archived and
 * trashed tasks are reached from More.
 */
import {useDeferredValue, useRef, useState} from 'react';
import {CalendarClock, Flag, Folder, ListChecks, ListFilter, Search, Tag, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {chatName} from '../lib/chats-model';
import {useChatDirectory} from '../lib/chat-directory';
import {useParam} from '../lib/navigation';
import {pageTabs} from '../lib/page-tabs';
import {refreshResources, useResource} from '../lib/resource';
import {setParams} from '../lib/routes';
import {cn} from '../lib/utils';
import {ChoiceRow, ChoiceTiles, PickerButton} from '../ui/choice';
import {PhonePage, SectionCard, Sheet, TaskLine} from '../ui/phone';
import {EmptyState, LoadError} from '../ui/states';
import {StatusBadge, toneText, type Tone} from '../ui/status';
import {SearchField} from '../ui/toolbar';
import {when} from '../pages/memory/shared';
import {TaskDrawer} from '../pages/tasks/drawer';
import {
  addDays,
  day,
  emptyTasks,
  priorityOf,
  scopeName,
  statusesOf,
  taskQueries,
  upcomingDay,
  type Scope,
  type Task,
  type TaskPage,
  type TaskSettings,
} from '../pages/tasks/model';
import {RowActions, useTaskActions} from '../pages/tasks/row';
import {AddTask} from './add';
import {PhoneTask} from './task';

/** What the page's switch shows, and what More's "Backlog, archive and trash" shows. */
const mainViews = ['open', 'today', 'upcoming', 'done'] as const;
const keptViews = ['backlog', 'dropped', 'archive', 'trash'] as const;
type View = (typeof mainViews)[number] | (typeof keptViews)[number];
const isKept = (view: View): view is (typeof keptViews)[number] => (keptViews as readonly string[]).includes(view);
/** The most the owner API lists at once; a longer list says so and is narrowed by list, tag or search. */
const LIMIT = 200;

type Group = {title: string | null; tone?: Tone; tasks: Task[]};

/** One task's line: what is set on it in a few words, its priority and due day, and a tick to finish it. */
function Line({
  task,
  page,
  list,
  onOpen,
}: {
  task: Task;
  page: TaskPage;
  /** The list's name, shown when the page lists every list. */
  list: string | null;
  onOpen: () => void;
}) {
  const actions = useTaskActions(task);
  const open = task.state === 'open';
  const kept = !!task.deleted_at || !!task.archived_at || task.state === 'dropped';
  const today = page.today;
  const waiting = task.blocked_by.filter(item => item.state === 'open');
  const priority = priorityOf(page.settings, task.priority);
  const details = [
    list,
    task.assignees.map(person => person.name).join(', '),
    // The priority in words too, not only as a flag's color.
    !!task.priority && priority?.name,
    waiting.length &&
      open &&
      `waits on ${waiting[0]!.title}${waiting.length > 1 ? ` and ${waiting.length - 1} more` : ''}`,
    task.subtasks.total && `${task.subtasks.total - task.subtasks.open}/${task.subtasks.total} done`,
    task.comments && (task.comments === 1 ? '1 comment' : `${task.comments} comments`),
    task.repeat && 'repeats',
    ...task.tags,
    !open && task.done_at && `${task.state === 'done' ? 'Done' : 'Dropped'} ${when(task.done_at)}`,
  ].filter(Boolean);
  const overdue = open && !!task.due_on && task.due_on < today;
  return (
    <TaskLine
      title={task.title}
      meta={
        <>
          {details.join(' · ')}
          {actions.command.error && <span className="text-destructive"> {actions.command.error}</span>}
        </>
      }
      done={task.state === 'done'}
      faded={!open}
      {...(kept
        ? {}
        : {
            tick: {
              label: open ? `Mark “${task.title}” done` : `Reopen “${task.title}”`,
              busy: actions.command.busy,
              onTick: () =>
                void actions.change(
                  {state: open ? 'done' : 'open'},
                  open ? (task.repeat ? 'Task done. The next one is on your list.' : 'Task done.') : 'Task reopened.',
                ),
            },
          })}
      aside={
        open && (
          <>
            {!!task.priority && priority && (
              <Flag className={cn('size-4 shrink-0', toneText[priority.color])} aria-label={priority.name} />
            )}
            {!!waiting.length && !task.due_on && <StatusBadge tone="warn">Waiting</StatusBadge>}
            {task.due_on && (
              <StatusBadge tone={overdue ? 'bad' : task.due_on === today ? 'warn' : 'neutral'} className="shrink-0">
                <CalendarClock className="size-3" aria-hidden />
                {overdue ? 'Overdue · ' : ''}
                {task.due_on === today ? 'Today' : day(task.due_on)}
              </StatusBadge>
            )}
          </>
        )
      }
      actions={kept && <RowActions task={task} actions={actions} onOpen={onOpen} />}
      onOpen={onOpen}
    />
  );
}

export function PhoneTasks() {
  const asked = useParam('view');
  const view: View = ([...mainViews, ...keptViews] as readonly string[]).includes(asked ?? '')
    ? (asked as View)
    : 'open';
  const scope = useParam('list') || 'all';
  const tag = useParam('tag');
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [sheet, setSheet] = useState<'list' | 'tag' | null>(null);
  const query = useDeferredValue(search.trim());
  const list = useResource<TaskPage>(
    `/tasks?${taskQueries[view]}&scope=${encodeURIComponent(scope)}&limit=${LIMIT}` +
      (tag ? `&tag=${encodeURIComponent(tag)}` : '') +
      (query ? `&q=${encodeURIComponent(query)}` : ''),
  );
  // The lists, tags and statuses stay on screen while another view of the tasks loads.
  const known = useRef<TaskPage | null>(null);
  if (list.data) known.current = list.data;
  const page = list.data ?? known.current;
  const chats = useChatDirectory(60000);
  const scopes = page?.scopes ?? [];
  const tags = page?.tags ?? [];
  const groupName = (space: string) => {
    // What a chat is comes from the chat directory, never from its id (ADR-0252).
    const chat = chats.find(space);
    if (!chat) return 'A group';
    return chat.kind === 'topic' && chat.parent_name ? `${chatName(chat)} · ${chat.parent_name}` : chatName(chat);
  };
  const choose = (patch: Record<string, string | null>) => setParams(patch, true);
  const show = (next: View) => choose({view: next === 'open' ? null : next});
  const current = scopes.find(row => row.id === scope);
  const listName = scope === 'all' ? 'All lists' : scopeName(current);
  const openCount = scope === 'all' ? page?.counts.open : current?.open;

  let groups: Group[] = [];
  const tasks = list.data?.tasks ?? [];
  if (list.data && view === 'open') {
    // One list shows its own stages (ADR-0392); every list together shows yours, then each project's own.
    const settings = list.data.settings;
    const statuses = statusesOf(settings, scope);
    groups = statuses.map(status => ({
      title: status.name,
      tone: status.color,
      tasks: tasks.filter(task => task.status === status.id),
    }));
    const rest = tasks.filter(task => !statuses.some(status => status.id === task.status));
    for (const [project, stages] of Object.entries(scope === 'all' ? (settings.project_statuses ?? {}) : {}))
      for (const stage of stages)
        groups.push({
          title: `${stage.name} · ${scopeName(scopes.find(row => row.id === project))}`,
          tone: stage.color,
          tasks: rest.filter(task => task.project_id === project && task.status === stage.id),
        });
    const other = rest.filter(task => !groups.some(group => group.tasks.includes(task)));
    if (other.length) groups.push({title: 'Other', tasks: other});
  } else if (list.data && view === 'today') {
    const today = list.data.today;
    groups = [
      {title: 'Overdue', tone: 'bad', tasks: tasks.filter(task => (task.due_on ?? today) < today)},
      {title: 'Today · ' + day(today), tone: 'warn', tasks: tasks.filter(task => (task.due_on ?? today) >= today)},
    ];
  } else if (list.data && view === 'upcoming') {
    const today = list.data.today;
    groups = [...new Set(tasks.map(task => upcomingDay(task, today)))].sort().map(date => ({
      title: date === addDays(today, 1) ? 'Tomorrow · ' + day(date) : day(date),
      tasks: tasks.filter(task => upcomingDay(task, today) === date),
    }));
  } else groups = [{title: null, tasks}];
  groups = groups.filter(group => group.tasks.length);

  const counts = page?.counts;
  const due = counts?.today ?? 0;
  const open = openCount ?? 0;
  // The counts are of what the search and the tag leave, so then the line says only how many that is.
  const summary =
    query || tag
      ? `${open || 'No'} open ${open === 1 ? 'task' : 'tasks'} ${query ? 'match your search' : 'with this tag'}.`
      : (due ? `${due} ${due === 1 ? 'task' : 'tasks'} for today.` : 'Nothing for today.') +
        (open ? ` ${open} ${open === 1 ? 'is' : 'are'} open.` : ' No task is open.');
  return (
    <div className="relative h-full">
      <div className="h-full overflow-y-auto">
        <PhonePage
          className={isKept(view) ? undefined : 'pb-24'}
          title={isKept(view) ? 'Backlog, archive and trash' : 'Tasks'}
          {...(isKept(view)
            ? {back: {href: '#more', label: 'Back to More'}}
            : {
                heading: (
                  <PickerButton label={`List: ${listName}. Change list`} onClick={() => setSheet('list')}>
                    {listName}
                  </PickerButton>
                ),
                summary: page ? <p>{summary}</p> : !list.error && <Skeleton className="h-5 w-56" />,
              })}
          actions={
            <>
              <Button
                variant="ghost"
                size="icon-lg"
                aria-label="Search tasks"
                aria-expanded={searching}
                onClick={() => {
                  setSearching(!searching);
                  setSearch('');
                }}
              >
                <Search aria-hidden />
              </Button>
              {!!tags.length && (
                <Button
                  variant={tag ? 'secondary' : 'ghost'}
                  size="icon-lg"
                  aria-label="Filter by tag"
                  onClick={() => setSheet('tag')}
                >
                  <ListFilter aria-hidden />
                </Button>
              )}
            </>
          }
        >
          {searching && (
            <SearchField
              label="Search"
              placeholder="Search tasks"
              autoFocus
              value={search}
              onChange={event => setSearch(event.target.value)}
              onClear={() => setSearch('')}
            />
          )}
          <ChoiceTiles<View>
            label="Show"
            value={view}
            loading={!counts}
            onChange={show}
            tiles={(isKept(view) ? keptViews : mainViews).map(id => ({
              value: id,
              label: pageTabs.tasks[id],
              count: counts?.[id],
            }))}
          />
          {tag && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => choose({tag: null})}
              className="max-w-full rounded-full"
              aria-label={`Tag: ${tag}. Show every tag`}
            >
              <Tag aria-hidden />
              <span className="truncate" dir="auto">
                {tag}
              </span>
              <X aria-hidden />
            </Button>
          )}
          {list.error && <LoadError what="tasks" onRetry={() => void refreshResources()} />}
          {!list.data ? (
            !list.error && <Skeleton className="h-60 w-full rounded-xl" />
          ) : !groups.length ? (
            <SectionCard>
              <EmptyState icon={ListChecks} title={query ? 'No tasks match' : emptyTasks[view]}>
                {view === 'open' && !query && 'Add a task below, or ask Nocheh in your private chat.'}
                {view === 'trash' && 'Tasks in the trash can be restored, or deleted for good.'}
              </EmptyState>
            </SectionCard>
          ) : (
            groups.map(group => (
              <SectionCard
                key={group.title ?? 'all'}
                title={group.title}
                label={group.title ?? undefined}
                count={group.tasks.length}
                tone={group.tone}
              >
                <ul>
                  {group.tasks.map(task => (
                    <Line
                      key={task.id}
                      task={task}
                      page={list.data!}
                      list={
                        scope === 'all'
                          ? scopeName(scopes.find(row => row.id === (task.project_id ?? 'personal')))
                          : null
                      }
                      onOpen={() => setParams({task: task.id})}
                    />
                  ))}
                </ul>
              </SectionCard>
            ))
          )}
          {list.data?.next && (
            <p className="px-1 text-sm text-muted-foreground">
              These are the first {LIMIT}. Pick a list or a tag, or search, to see the rest.
            </p>
          )}
        </PhonePage>
      </div>

      {!isKept(view) && page && (
        <AddTask
          scopes={scopes}
          scope={scope}
          tags={tags.map(row => row.name)}
          tag={tag}
          settings={page.settings}
          due={view === 'today' ? page.today : view === 'upcoming' ? addDays(page.today, 1) : ''}
        />
      )}

      <Sheet open={sheet === 'list'} onOpenChange={() => setSheet(null)} title="Show tasks from">
        <div role="radiogroup" aria-label="List" className="space-y-0.5">
          <ChoiceRow
            chosen={scope === 'all'}
            note={page?.counts.open}
            onChoose={() => {
              choose({list: null, tag: null});
              setSheet(null);
            }}
          >
            All lists
          </ChoiceRow>
          {scopes.map(row => (
            <ChoiceRow
              key={row.id}
              chosen={scope === row.id}
              icon={row.id === 'personal' ? undefined : Folder}
              note={row.open}
              onChoose={() => {
                choose({list: row.id, tag: null});
                setSheet(null);
              }}
            >
              {scopeName(row)}
            </ChoiceRow>
          ))}
        </div>
      </Sheet>
      <Sheet open={sheet === 'tag'} onOpenChange={() => setSheet(null)} title="Filter by tag">
        <div role="radiogroup" aria-label="Tag" className="space-y-0.5">
          <ChoiceRow
            chosen={!tag}
            onChoose={() => {
              choose({tag: null});
              setSheet(null);
            }}
          >
            Every tag
          </ChoiceRow>
          {tags.map(row => (
            <ChoiceRow
              key={row.name}
              chosen={tag === row.name}
              icon={Tag}
              note={row.open}
              onChoose={() => {
                choose({tag: row.name});
                setSheet(null);
              }}
            >
              {row.name}
            </ChoiceRow>
          ))}
        </div>
      </Sheet>

      <OpenTask scopes={scopes} tags={tags.map(row => row.name)} settings={page?.settings} groupName={groupName} />
    </div>
  );
}

/** The task named in the address, over the page: its phone page, or the form with every field once Edit is asked. */
export function OpenTask({
  scopes,
  tags,
  settings,
  groupName,
}: {
  scopes: Scope[];
  tags: string[];
  settings: TaskSettings | undefined;
  groupName: (space: string) => string;
}) {
  const open = useParam('task');
  const editing = useParam('edit') === '1';
  if (!open || !/^[a-f0-9]{64}$/.test(open)) return null;
  return editing ? (
    <TaskDrawer
      key={open}
      id={open}
      scopes={scopes}
      tags={tags}
      settings={settings}
      groupName={groupName}
      onOpen={id => setParams({task: id, edit: null})}
      onClose={() => setParams({edit: null})}
    />
  ) : (
    <PhoneTask
      key={open}
      id={open}
      scopes={scopes}
      settings={settings}
      groupName={groupName}
      onOpen={id => setParams({task: id})}
      onEdit={() => setParams({edit: '1'})}
      onClose={() => setParams({task: null})}
    />
  );
}
