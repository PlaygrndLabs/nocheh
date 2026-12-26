/**
 * Tasks in the mini app: the same lists and owner API as the dashboard's Tasks page, laid out for a phone. One picker
 * chooses a list or one of its groups, one line says what is due, and one switch shows the open tasks as a list, by where
 * they belong, or as a board, by stage (ADR-0523). Over the list four numbers switch what it shows. Tasks are short lines,
 * a button adds one, and a task opens as its own page. The backlog and the dropped, archived and trashed tasks are
 * reached from More.
 */
import * as React from 'react';
import {useDeferredValue, useRef, useState} from 'react';
import {ListChecks, ListFilter, ListTree, Search, SquareKanban, Tag, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useWholeDirectory} from '../lib/chat-directory';
import {useParam} from '../lib/navigation';
import {pageTabs} from '../lib/page-tabs';
import {refreshResources, useResource} from '../lib/resource';
import {setParams} from '../lib/routes';
import {ChoiceRow, ChoiceTiles, PickerButton} from '../ui/choice';
import {Segmented} from '../ui/form';
import {PhonePage, SectionCard, Sheet} from '../ui/phone';
import {EmptyState, LoadError} from '../ui/states';
import type {Tone} from '../ui/status';
import {SearchField} from '../ui/toolbar';
import {TaskDrawer} from '../pages/tasks/drawer';
import {
  addDays,
  day,
  emptyTasks,
  scopeName,
  taskQueries,
  upcomingDay,
  type Detail,
  type Scope,
  type Task,
  type TaskPage,
  type TaskSettings,
  type TaskStatus,
} from '../pages/tasks/model';
import {useTaskOrder} from '../pages/tasks/order';
import {AddTask} from './add';
import {PhoneBoard} from './board';
import {ByPlace} from './by-place';
import {Line} from './line';
import {ListPicker} from './list-picker';
import {ownName, placeBelow, placeHref, placeName, usePlace, wayUp} from './places';
import {PhoneTask} from './task';
import {TrackTopics} from './track';

/** What the page's switch shows, and what More's "Backlog, archive and trash" shows. */
const mainViews = ['open', 'today', 'upcoming', 'done'] as const;
const keptViews = ['backlog', 'dropped', 'archive', 'trash'] as const;
type View = (typeof mainViews)[number] | 'board' | (typeof keptViews)[number];
const isKept = (view: View): view is (typeof keptViews)[number] => (keptViews as readonly string[]).includes(view);
/** The most the owner API lists at once; a longer list says so and is narrowed by list, tag or search. */
const LIMIT = 200;

type Group = {title: string | null; tone?: Tone; tasks: Task[]};

/** The name of a task that is not in the list shown, as a word in another one's line. */
function TitleOf({id}: {id: string}) {
  const task = useResource<Detail>('/tasks/' + id).data;
  return <>{task ? `“${task.title}”` : 'another task'}</>;
}

export function PhoneTasks() {
  const asked = useParam('view');
  const view: View = ([...mainViews, 'board', ...keptViews] as readonly string[]).includes(asked ?? '')
    ? (asked as View)
    : 'open';
  const place = usePlace();
  const {scope, group} = place;
  const tag = useParam('tag');
  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [sheet, setSheet] = useState<'list' | 'tag' | 'track' | null>(null);
  const query = useDeferredValue(search.trim());
  // The board shows the very tasks of the open list.
  const path =
    `/tasks?${taskQueries[view === 'board' ? 'open' : view]}&scope=${encodeURIComponent(scope)}&limit=${LIMIT}` +
    (group ? `&group=${encodeURIComponent(group)}` : '') +
    (tag ? `&tag=${encodeURIComponent(tag)}` : '') +
    (query ? `&q=${encodeURIComponent(query)}` : '');
  const list = useResource<TaskPage>(path);
  const {tasks, put} = useTaskOrder(path, list.data);
  // The lists, tags and statuses stay on screen while another view of the tasks loads.
  const known = useRef<TaskPage | null>(null);
  if (list.data) known.current = list.data;
  const page = list.data ?? known.current;
  const chats = useWholeDirectory(60000);
  const scopes = page?.scopes ?? [];
  const tags = page?.tags ?? [];
  const choose = (patch: Record<string, string | null>) => setParams(patch, true);
  const show = (next: View) => choose({view: next === 'open' ? null : next});
  const current = scopes.find(row => row.id === scope);
  const shownName = group
    ? ownName(chats.find(group))
    : scope === 'all'
      ? 'All lists'
      : current
        ? scopeName(current)
        : 'Tasks';

  let groups: Group[] = [];
  if (list.data && view === 'today') {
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
  // Only Today and Upcoming list a subtask without the task it is part of.
  const partOf = (task: Task) => {
    if (!task.parent_id || (view !== 'today' && view !== 'upcoming')) return null;
    const parent = tasks.find(other => other.id === task.parent_id);
    return parent ? `“${parent.title}”` : <TitleOf id={task.parent_id} />;
  };

  /** One line, saying where the task is only below `shown`, what the page or the line's heading says already. */
  const line = (
    task: Task,
    shown: {scope: string; group: string | null},
    moves?: {column?: TaskStatus; handle?: React.ReactNode; run?: string},
  ) => (
    <Line
      key={task.id}
      task={task}
      page={list.data!}
      place={[
        placeBelow(task, shown, scopes, chats.find),
        task.tracks_topic && ['tracked', chats.find(task.group_id)?.kind].filter(Boolean).join(' '),
      ]
        .filter(Boolean)
        .join(' · ')}
      part={partOf(task)}
      onOpen={() => setParams({task: task.id})}
      {...moves}
    />
  );
  // What a task belongs to is named by the chat directory, so the open tasks wait until each one's place is known.
  const named = !!chats.directory.data && tasks.every(task => chats.settled(task.group_id));
  const ready = !!list.data && (!(view === 'open' || view === 'board') || named || !!chats.directory.error);

  const counts = page?.counts;
  const due = counts?.today ?? 0;
  const open = counts?.open ?? 0;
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
                  <PickerButton label={`List: ${shownName}. Change list`} onClick={() => setSheet('list')}>
                    {shownName}
                  </PickerButton>
                ),
                path: wayUp(place, scopes, chats.find),
                summary: page ? (
                  <p>
                    {current?.state === 'archived' && 'This project is archived. '}
                    {summary}
                  </p>
                ) : (
                  !list.error && <Skeleton className="h-5 w-56" />
                ),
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
          {!isKept(view) && (
            <Segmented
              full
              label="View"
              value={view === 'board' ? 'board' : 'list'}
              options={[
                {
                  value: 'list',
                  label: (
                    <>
                      <ListTree aria-hidden /> List
                    </>
                  ),
                },
                {
                  value: 'board',
                  label: (
                    <>
                      <SquareKanban aria-hidden /> Board
                    </>
                  ),
                },
              ]}
              onChange={next => show(next === 'board' ? 'board' : 'open')}
            />
          )}
          {view !== 'board' && (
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
          )}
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
          {!list.data || !ready ? (
            !list.error && <Skeleton className="h-60 w-full rounded-xl" />
          ) : !tasks.length ? (
            <SectionCard>
              <EmptyState icon={ListChecks} title={query ? 'No tasks match' : emptyTasks[view]}>
                {(view === 'open' || view === 'board') &&
                  !query &&
                  current?.state !== 'archived' &&
                  'Add a task below, or ask Nocheh in your private chat.'}
                {view === 'trash' && 'Tasks in the trash can be restored, or deleted for good.'}
              </EmptyState>
            </SectionCard>
          ) : view === 'open' ? (
            <ByPlace
              tasks={tasks}
              scopes={scopes}
              shown={place}
              find={chats.find}
              settings={list.data.settings}
              line={(task, shown, handle) => line(task, shown, {handle})}
              put={(task, change) => void put(task, change)}
            />
          ) : view === 'board' ? (
            <PhoneBoard
              tasks={tasks}
              scopes={scopes}
              settings={list.data.settings}
              scope={scope}
              line={(task, {named, ...moves}) =>
                line(task, named ? {scope: task.project_id ?? 'personal', group: null} : place, moves)
              }
              put={(task, change) => void put(task, change)}
            />
          ) : (
            groups.map(group => (
              <SectionCard
                key={group.title ?? 'all'}
                title={group.title}
                label={group.title ?? undefined}
                count={group.tasks.length}
                tone={group.tone}
              >
                <ul>{group.tasks.map(task => line(task, place))}</ul>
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

      {!isKept(view) && page && current?.state !== 'archived' && (
        <AddTask
          scopes={scopes}
          scope={scope}
          group={group ? chats.find(group) : null}
          tags={tags.map(row => row.name)}
          tag={tag}
          settings={page.settings}
          due={view === 'today' ? page.today : view === 'upcoming' ? addDays(page.today, 1) : ''}
          onTrack={() => setSheet('track')}
        />
      )}

      <ListPicker
        open={sheet === 'list'}
        onClose={() => setSheet(null)}
        scopes={scopes}
        shown={place}
        find={chats.find}
      />
      <Sheet open={sheet === 'track'} onOpenChange={() => setSheet(null)} title="Track a topic">
        <TrackTopics scopes={scopes} scope={scope} chats={chats} />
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

      <OpenTask
        scopes={scopes}
        tags={tags.map(row => row.name)}
        settings={page?.settings}
        groupName={space => placeName(chats.find(space))}
      />
    </div>
  );
}

/** The task named in the address, over the page: its phone page, or the form with every field once Edit is asked. */
function OpenTask({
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
      placeHref={placeHref}
      everyField
      onOpen={id => setParams({task: id, edit: null})}
      onClose={() => setParams({edit: null})}
    />
  ) : (
    <PhoneTask
      key={open}
      id={open}
      scopes={scopes}
      settings={settings}
      onOpen={id => setParams({task: id})}
      onEdit={() => setParams({edit: '1'})}
      onClose={() => setParams({task: null})}
    />
  );
}
