/**
 * Tasks: the owner's to-do lists, kept in Nocheh. Personal tasks are one list and each project has its own. Open tasks
 * show as a tree: list, group, topic, task. What is due and what is finished are tables, and the board has a column for
 * each stage. Tasks can be added here or by telling Nocheh in chat; both edit the same lists.
 */
import * as React from 'react';
import {useDeferredValue, useRef, useState} from 'react';
import {Archive, ArrowUpRight, ChevronDown, FolderKanban, ListChecks, Plus, User} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useWholeDirectory} from '../lib/chat-directory';
import {useParam, useView} from '../lib/navigation';
import {pageTabs, tabIds, taskTabs} from '../lib/page-tabs';
import {refreshResources, useResource} from '../lib/resource';
import {href, setParams} from '../lib/routes';
import {Action, LinkButton} from '../ui/action';
import {Chip} from '../ui/chip';
import {ChoiceChips} from '../ui/choice';
import {FormField, Segmented} from '../ui/form';
import {useFeedback} from '../ui/overlay';
import {Page, Tabs} from '../ui/page';
import {Pager} from '../ui/pager';
import {Section} from '../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../ui/states';
import {SearchField} from '../ui/toolbar';
import {many} from '../ui/tree';
import {chatName as placeName, useCommand} from './memory/shared';
import {Board} from './tasks/board';
import {CloseOld} from './tasks/close-old';
import {TaskDrawer} from './tasks/drawer';
import {ListField, TagsField, withPending} from './tasks/fields';
import {
  addDays,
  archivedScopes,
  day,
  emptyTasks,
  listByList,
  liveScopes,
  scopeName,
  taskQueries,
  upcomingDay,
  type Scope,
  type Task,
  type TaskPage,
  type TaskSettings,
} from './tasks/model';
import {useTaskOrder} from './tasks/order';
import {PlacePath} from './tasks/places';
import {TaskTableRow} from './tasks/row';
import {Topics} from './tasks/topics';
import {TaskTree} from './tasks/tree';
import {Updates} from './tasks/updates';

export {day, type Task};

const views = tabIds('tasks');
type View = (typeof views)[number];
/** The most the owner API lists at once: what the tree, the board and the topics show. */
const LIMIT = 200;
/** Tasks on one page of a table: what fits one screen. A tab that groups by day shows fewer, as each day takes a line. */
const PAGE = 10;
const GROUPED_PAGE = 8;
const isTree = (view: View) => view === 'open' || view === 'backlog';
const paged = (view: View) =>
  isTree(view) || view === 'board' ? LIMIT : view === 'today' || view === 'upcoming' ? GROUPED_PAGE : PAGE;
const inTab = (id: string) => taskTabs.find(tab => tab.id === id)!.views as readonly View[];
/** A list a topic or a change of a group can be in now. */
const isProject = (scope: Scope) => scope.id !== 'personal' && scope.state !== 'archived';
const isFinished = (view: View) => inTab('finished').includes(view);

export default function Tasks() {
  const [view] = useView(views);
  const asked = useParam('list') || 'all';
  // A topic and a change read from a group are always a project's, so your own list says nothing there.
  const projectsOnly = view === 'topics' || view === 'updates';
  const scope = projectsOnly && asked === 'personal' ? 'all' : asked;
  const group = useParam('group');
  const tag = useParam('tag');
  const open = useParam('task');
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim());
  // A page number belongs to what is listed: another tab, list, group, tag or search starts at its first page, also when
  // a link or the browser's Back changed it.
  const shown = JSON.stringify([view, scope, group, tag, query]);
  const [turned, setTurned] = useState({shown, page: 0});
  const page = turned.shown === shown ? turned.page : 0;
  const setPage = (next: number) => setTurned({shown, page: next});
  const within = `scope=${encodeURIComponent(scope)}` + (group ? `&group=${encodeURIComponent(group)}` : '');
  const path =
    view === 'topics'
      ? // Every tracked topic, whatever is searched for: the others are those left to track.
        `/tasks?${taskQueries.topics}&scope=${encodeURIComponent(scope)}&limit=${LIMIT}`
      : view === 'updates'
        ? null
        : `/tasks?${query ? taskQueries[view].replace('&parent=top', '') : taskQueries[view]}&${within}` +
          `&limit=${paged(view)}` +
          (tag ? `&tag=${encodeURIComponent(tag)}` : '') +
          (query ? `&q=${encodeURIComponent(query)}` : '') +
          (page ? `&after=${page * paged(view)}` : '');
  const list = useResource<TaskPage>(path);
  const {tasks: listed, put} = useTaskOrder(path ?? '', list.data);
  // Topics lists only the tasks that track one, and Updates none, so their counts are asked for on their own.
  const counted = useResource<TaskPage>(projectsOnly ? `/tasks?${taskQueries.open}&${within}&limit=1` : null);
  const latest = projectsOnly ? counted.data : list.data;
  // The lists, the tags and the counts stay on the screen while another tab loads.
  const known = useRef<TaskPage | null>(null);
  if (latest) known.current = latest;
  const about = latest ?? known.current;
  const {counts, settings, today, scopes = [], tags = []} = about ?? {};
  const chats = useWholeDirectory(60000);
  const groupName = (space: string) => {
    // What a chat is comes from the chat directory, never from its id (ADR-0252).
    const chat = chats.find(space);
    return chat ? placeName(chat) : 'A group';
  };
  const error = list.error || counted.error;
  const tab = taskTabs.find(item => (item.views as readonly View[]).includes(view))!;
  // The list, the group and the tag stay as they are: another tab shows the same tasks another way.
  const changeView = (next: View) => setParams({view: next === views[0] ? null : next, task: null});
  const choose = (patch: Record<string, string | null>) => setParams(patch, true);
  const openTask = (id: string | null) => setParams({task: id});
  const scopeOf = (task: Task) => scopes.find(row => row.id === (task.project_id ?? 'personal'));
  /** The table: every task of the page with the same columns, under a line for its day where the tab groups by day. */
  const table = (groups: {title: string | null; tasks: Task[]}[]) => {
    const finished = isFinished(view);
    const columns = [
      {name: 'Task', width: ''},
      {name: 'Status', width: finished ? 'w-52 pl-2' : 'w-36 pl-2 2xl:w-40'},
      ...(finished
        ? []
        : [
            {name: 'Priority', width: 'w-[6.5rem] 2xl:w-28'},
            {name: 'Due', width: 'w-36 2xl:w-52'},
          ]),
      {name: 'List', width: 'w-44 2xl:w-60'},
    ];
    return (
      <Section>
        <Table stack="wide" aria-label="Tasks" className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-9 pr-0">
                <span className="sr-only">Done</span>
              </TableHead>
              {columns.map(column => (
                <TableHead key={column.name} scope="col" className={column.width}>
                  {column.name}
                </TableHead>
              ))}
              {/* Restore and Unarchive are worded buttons, wider than the two icons an open task has. */}
              <TableHead scope="col" className={finished ? 'w-40' : 'w-[5.5rem]'}>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups
              .filter(item => item.tasks.length)
              .map(({title, tasks}) => (
                <React.Fragment key={title ?? 'all'}>
                  {title && (
                    <TableRow>
                      <TableHead
                        scope="colgroup"
                        colSpan={columns.length + 2}
                        className="border-b px-4 pt-2.5 pb-1 text-left stacked:border-0 text-xs font-semibold text-muted-foreground"
                      >
                        {title}
                      </TableHead>
                    </TableRow>
                  )}
                  {tasks.map(task => (
                    <TaskTableRow
                      key={task.id}
                      task={task}
                      settings={settings}
                      today={today!}
                      finished={finished}
                      place={
                        (scope === 'all' || task.group_id) && (
                          <PlacePath
                            scope={scope === 'all' ? (scopeOf(task) ?? null) : null}
                            space={task.group_id}
                            find={chats.find}
                          />
                        )
                      }
                      onOpen={openTask}
                    />
                  ))}
                </React.Fragment>
              ))}
          </TableBody>
        </Table>
        <Pager page={page} hasNext={!!list.data?.next} onPage={setPage} />
      </Section>
    );
  };
  const loading = (
    <Section>
      <LoadingRows rows={4} />
    </Section>
  );
  // What a task belongs to is named by the chat directory, so a tree waits for it.
  const named = !!chats.directory.data || !!chats.directory.error;
  let body: React.ReactNode;
  if (view === 'updates')
    body = settings && (
      <Updates
        on={settings.auto_update === true}
        scope={scope}
        group={group}
        scopes={scopes}
        settings={settings}
        find={chats.find}
        onOpen={openTask}
      />
    );
  else if (!list.data) body = !list.error && loading;
  else if (view === 'topics')
    body =
      named && about ? (
        <Topics
          tasks={listed}
          settings={settings}
          scopes={scopes}
          scope={scope}
          group={group}
          query={query}
          chats={chats}
          onOpen={task => openTask(task.id)}
        />
      ) : (
        loading
      );
  else if (view === 'board')
    body = listed.some(task => task.state !== 'dropped') ? (
      <Board
        tasks={listByList(
          listed.filter(task => task.state !== 'dropped'),
          scopes,
        )}
        settings={list.data.settings}
        scope={scope}
        listName={task => (scope === 'all' ? scopeName(scopeOf(task)) : null)}
        put={(task, change) => void put(task, change)}
        onOpen={task => openTask(task.id)}
      />
    ) : (
      <Section>
        <EmptyState icon={ListChecks} title={query ? 'No tasks match' : emptyTasks.board}>
          {!query && 'Add a task above; drag cards between columns to change their status.'}
        </EmptyState>
      </Section>
    );
  else if (!listed.length)
    body = (
      <Section>
        <EmptyState icon={ListChecks} title={query ? 'No tasks match' : emptyTasks[view]}>
          {!query &&
            view === 'open' &&
            'Add a task above, or ask Nocheh in your private chat to remember something for you.'}
          {!query &&
            view === 'backlog' &&
            'Open tasks of a project that nobody touched for a while wait here. One comes back to Open by itself when something happens to it.'}
          {!query && view === 'trash' && 'Tasks in the trash can be restored, or deleted for good.'}
        </EmptyState>
        {/* The last task of a page may have been finished on it. */}
        {page > 0 && <Pager page={page} hasNext={false} onPage={setPage} />}
      </Section>
    );
  else if (isTree(view))
    body = named ? (
      <Section>
        <TaskTree
          tasks={listed}
          scopes={scopes}
          scope={scope}
          group={group}
          searching={!!query}
          settings={list.data.settings}
          today={list.data.today}
          find={chats.find}
          put={(task, change) => void put(task, change)}
          onOpen={openTask}
        />
        <Pager
          page={page}
          hasNext={!!list.data.next}
          onPage={setPage}
          summary={
            (page > 0 || list.data.next) && `Tasks ${page * LIMIT + 1} to ${page * LIMIT + list.data.tasks.length}`
          }
        />
      </Section>
    ) : (
      loading
    );
  else if (view === 'today') {
    const now = list.data.today;
    body = table([
      {title: 'Overdue', tasks: listed.filter(task => (task.due_on ?? now) < now)},
      {title: 'Today · ' + day(now), tasks: listed.filter(task => (task.due_on ?? now) >= now)},
    ]);
  } else if (view === 'upcoming') {
    const now = list.data.today;
    const days = [...new Set(listed.map(task => upcomingDay(task, now)))].sort();
    body = table(
      days.map(date => ({
        title: date === addDays(now, 1) ? 'Tomorrow · ' + day(date) : day(date),
        tasks: listed.filter(task => upcomingDay(task, now) === date),
      })),
    );
  } else body = table([{title: null, tasks: listed}]);
  return (
    <Page
      title="Tasks"
      description={
        query && view !== 'updates'
          ? `What matches “${query}”.`
          : counts
            ? counts.open || counts.today
              ? `${many(counts.open, 'open task')}, ${counts.today || 'none'} for today or overdue.`
              : 'No open tasks.'
            : 'Your own tasks and each project’s.'
      }
      actions={
        view === 'backlog'
          ? scope !== 'personal' && <CloseOld scope={scope} />
          : (view === 'done' || view === 'dropped') && !!listed.length && <ArchiveFinished scope={scope} />
      }
      tabs={
        <Tabs
          label="Tasks"
          value={tab.id}
          onChange={id => changeView(inTab(id)[0]!)}
          tabs={taskTabs.map(({id, label}) => ({
            id,
            label,
            count: id === 'open' ? counts?.open : id === 'due' ? counts?.today : null,
          }))}
        />
      }
    >
      <Filters
        scopes={projectsOnly ? scopes.filter(item => item.id === scope || isProject(item)) : scopes}
        scope={scope}
        onScope={next => choose({list: next === 'all' ? null : next, group: null, tag: null})}
        group={group && groupName(group)}
        onGroup={() => choose({group: null})}
        views={
          tab.views.length > 1 && (
            <Segmented
              label={`Show ${tab.label.toLowerCase()} tasks`}
              size="sm"
              value={view}
              onChange={changeView}
              options={(tab.views as readonly (keyof TaskPage['counts'] & View)[]).map(id => ({
                value: id,
                label: (
                  <>
                    {id === 'open' ? 'Current' : pageTabs.tasks[id]}
                    {!!counts?.[id] && <span className="tabular-nums opacity-70">{counts[id]}</span>}
                  </>
                ),
              }))}
            />
          )
        }
      >
        {!projectsOnly && (tags.length > 0 || tag) && (
          <NativeSelect
            size="sm"
            aria-label="Tag"
            className="w-28 shrink-0"
            value={tag ?? ''}
            onChange={event => choose({tag: event.target.value || null})}
          >
            <NativeSelectOption value="">Every tag</NativeSelectOption>
            {[...new Set([...tags.map(row => row.name), ...(tag ? [tag] : [])])].map(name => (
              <NativeSelectOption key={name} value={name}>
                {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        {view !== 'updates' && (
          <SearchField
            label="Search tasks"
            size="sm"
            className="w-40 max-sm:flex-1"
            placeholder="Search"
            value={search}
            onChange={event => setSearch(event.target.value)}
          />
        )}
      </Filters>
      {['open', 'today', 'upcoming', 'board'].includes(view) &&
        scopes.find(item => item.id === scope)?.state !== 'archived' && (
          <AddTask
            key={scope}
            scopes={scopes}
            scope={scope === 'all' ? 'personal' : scope}
            group={group}
            tags={tags.map(row => row.name)}
            tag={tag}
            settings={settings}
            due={view === 'today' && today ? today : view === 'upcoming' && today ? addDays(today, 1) : ''}
          />
        )}
      {error && <LoadError what="tasks" onRetry={() => void refreshResources()} />}
      {body}
      {open && /^[a-f0-9]{64}$/.test(open) && (
        <TaskDrawer
          key={open}
          id={open}
          scopes={scopes}
          tags={tags.map(row => row.name)}
          settings={settings}
          groupName={groupName}
          onOpen={openTask}
          onClose={() => openTask(null)}
        />
      )}
    </Page>
  );
}

/**
 * What the page shows: one list or all, the tab's own switch before them, and a tag and a search (`children`) at the end.
 * Lists of archived projects wait in a small menu, and only while one of their tasks is still open.
 */
function Filters({
  scopes,
  scope,
  onScope,
  group,
  onGroup,
  views,
  children,
}: {
  scopes: Scope[];
  scope: string;
  onScope: (scope: string) => void;
  /** The name of the one group or topic shown, which an address asked for. */
  group: string | null;
  onGroup: () => void;
  views: React.ReactNode;
  children: React.ReactNode;
}) {
  const live = liveScopes(scopes);
  const archived = archivedScopes(scopes).filter(item => item.open > 0 || item.id === scope);
  const old = archived.find(item => item.id === scope);
  const project = scopes.find(item => item.id === scope && item.id !== 'personal');
  return (
    <div className="flex flex-wrap items-center gap-2 empty:hidden">
      {views}
      {live.length + archived.length > 1 && (
        <ChoiceChips
          size="sm"
          label="List"
          value={old ? null : scope}
          onChange={onScope}
          options={[
            {value: 'all', label: 'All'},
            ...live.map(item => ({
              value: item.id,
              label: scopeName(item),
              icon: item.id === 'personal' ? User : FolderKanban,
            })),
          ]}
        />
      )}
      {archived.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant={old ? 'default' : 'ghost'}
              size="xs"
              className="h-7 rounded-full px-3 text-sm font-normal"
              title="Lists of archived projects"
            >
              <Archive aria-hidden />
              {old ? scopeName(old) : `Archived (${archived.length})`}
              <ChevronDown aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={scope} onValueChange={onScope}>
              {archived.map(item => (
                <DropdownMenuRadioItem key={item.id} value={item.id}>
                  <span dir="auto">{scopeName(item)}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {group && (
        <Chip remove="Show every group" onRemove={onGroup}>
          {group}
        </Chip>
      )}
      {project && (
        <LinkButton variant="ghost" size="xs" href={href('projects', {project: project.id})}>
          Open project <ArrowUpRight aria-hidden />
        </LinkButton>
      )}
      {React.Children.toArray(children).length > 0 && (
        <div className="flex items-center gap-2 max-sm:w-full sm:ml-auto">{children}</div>
      )}
    </div>
  );
}

function ArchiveFinished({scope}: {scope: string}) {
  const command = useCommand();
  const feedback = useFeedback();
  return (
    <Action
      variant="outline"
      size="sm"
      busy={command.busy}
      onClick={async () => {
        const result = await command.run<{archived: number}>('/tasks/archive-finished', {scope});
        if (result) feedback.toast(result.archived === 1 ? '1 task archived.' : `${result.archived} tasks archived.`);
      }}
    >
      <Archive aria-hidden /> Archive finished
    </Action>
  );
}

/** One line until a task is typed; then what can be set on it shows too, so the tasks stay on the screen. */
function AddTask({
  scopes,
  scope: initialScope,
  group,
  tags: known,
  tag,
  settings,
  due: initialDue,
}: {
  scopes: Scope[];
  scope: string;
  /** The group or topic the page shows alone: a new task is about it, so it shows there. */
  group: string | null;
  tags: string[];
  tag: string | null;
  settings: TaskSettings | undefined;
  due: string;
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const [title, setTitle] = useState('');
  // Until one is chosen here, the day and the tag are the ones the page shows.
  const [day, setDue] = useState<string | null>(null);
  const [chosenTags, setTags] = useState<string[] | null>(null);
  const [priority, setPriority] = useState(0);
  const [scope, setScope] = useState(initialScope);
  const [pending, setPending] = useState('');
  const due = day ?? initialDue;
  const tags = chosenTags ?? (tag ? [tag] : []);
  const add = async () => {
    if (!title.trim()) return;
    const chosen = withPending(tags, pending);
    const created = await command.run('/tasks', {
      title,
      scope,
      ...(group && scope === initialScope ? {group} : {}),
      ...(chosen.length ? {tags: chosen} : {}),
      ...(due ? {due_on: due} : {}),
      ...(priority ? {priority} : {}),
    });
    if (created) {
      // It may be in a fold or on another page.
      feedback.toast('Task added.');
      setTitle('');
      setDue(null);
      setPriority(0);
      setPending('');
      setTags(null);
    }
  };
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={event => {
        event.preventDefault();
        void add();
      }}
    >
      <Input
        id="task-title"
        aria-label="New task"
        value={title}
        maxLength={300}
        placeholder="Add a task"
        className="min-w-0 flex-1 basis-48"
        onChange={event => setTitle(event.target.value)}
        dir="auto"
      />
      {title.trim() && (
        <>
          <ListField id="task" scopes={scopes} scope={scope} onScope={setScope} />
          <TagsField
            id="task"
            tags={tags}
            onTags={setTags}
            pending={pending}
            onPending={setPending}
            known={known}
            className="w-48"
          />
          {settings && (
            <FormField label="Priority" htmlFor="task-priority" className="w-36">
              <NativeSelect
                id="task-priority"
                value={String(priority)}
                onChange={event => setPriority(Number(event.target.value))}
              >
                {settings.priorities.map(item => (
                  <NativeSelectOption key={item.level} value={item.level}>
                    {item.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </FormField>
          )}
          <FormField label="Due" htmlFor="task-due" className="w-40">
            <Input id="task-due" type="date" value={due} onChange={event => setDue(event.target.value)} />
          </FormField>
        </>
      )}
      <Action type="submit" busy={command.busy} disabled={!title.trim()}>
        <Plus aria-hidden /> Add
      </Action>
      {command.error && (
        <Notice tone="bad" className="w-full">
          {command.error}
        </Notice>
      )}
    </form>
  );
}
