/**
 * Tasks: the owner's to-do lists, kept in Nocheh. Personal tasks are one list
 * and each project has its own. Tasks have statuses, priority, dates, repeats,
 * reminders, subtasks, links, the owner's own columns and comments, and show as
 * a table, cards, a board, or what is due today and coming up. Tasks can be added
 * here or by telling Nocheh in chat; both edit the same lists.
 */
import * as React from 'react';
import {useDeferredValue, useState} from 'react';
import {Archive, Folder, LayoutGrid, ListChecks, Plus, Table2, Tag} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {chatName} from '../lib/chats-model';
import {useChatDirectory} from '../lib/chat-directory';
import {useParam, useView} from '../lib/navigation';
import {setParams} from '../lib/routes';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {refreshResources, useResource} from '../lib/resource';
import {cn} from '../lib/utils';
import {SearchField, Toolbar} from '../ui/toolbar';
import {ChoiceChips} from '../ui/choice';
import {Action} from '../ui/action';
import {FormField, Segmented} from '../ui/form';
import {Pager} from '../ui/pager';
import {Section} from '../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../ui/states';
import {useFeedback} from '../ui/overlay';
import {Page, Tabs} from '../ui/page';
import {useCommand} from './memory/shared';
import {Board} from './tasks/board';
import {CloseOld} from './tasks/close-old';
import {TaskDrawer} from './tasks/drawer';
import {Topics} from './tasks/topics';
import {Updates, type UpdateShow} from './tasks/updates';
import {ListField, TagsField, withPending} from './tasks/fields';
import {
  addDays,
  day,
  emptyTasks,
  scopeName,
  taskQueries,
  upcomingDay,
  type Scope,
  type Task,
  type TaskPage,
  type TaskSettings,
} from './tasks/model';
import {taskColumns, TaskRow, TaskTableRow} from './tasks/row';

export {day, type Task};

const views = tabIds('tasks');
type View = (typeof views)[number];
/** Tasks on one page of the table or the cards: what fits one screen. A tab that groups by day shows fewer, as each
 * day takes a line. */
const PAGE = 10;
const GROUPED_PAGE = 8;

const queries: Record<View, string> = taskQueries;
const empty: Record<View, string> = emptyTasks;

type Layout = 'table' | 'cards';
const LAYOUT_KEY = 'nocheh.tasks-layout';
/** Table or cards, remembered on this device. */
function useLayout(): [Layout, (layout: Layout) => void] {
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      return localStorage.getItem(LAYOUT_KEY) === 'cards' ? 'cards' : 'table';
    } catch {
      return 'table';
    }
  });
  return [
    layout,
    next => {
      setLayout(next);
      try {
        localStorage.setItem(LAYOUT_KEY, next);
      } catch {}
    },
  ];
}

export default function Tasks() {
  const [view, setView] = useView(views);
  const [page, setPage] = useState(0);
  const scope = useParam('list') || 'all';
  const tag = useParam('tag');
  const open = useParam('task');
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim());
  const size = view === 'today' || view === 'upcoming' ? GROUPED_PAGE : PAGE;
  const path =
    `/tasks?${queries[view]}&scope=${encodeURIComponent(scope)}&limit=${view === 'board' || view === 'topics' ? 200 : view === 'updates' ? 1 : size}` +
    (tag ? `&tag=${encodeURIComponent(tag)}` : '') +
    (query ? `&q=${encodeURIComponent(query)}` : '') +
    (page ? `&after=${page * size}` : '');
  const list = useResource<TaskPage>(path);
  const chats = useChatDirectory(60000);
  const counts = list.data?.counts;
  const scopes = list.data?.scopes ?? [];
  const tags = list.data?.tags ?? [];
  const settings = list.data?.settings;
  const today = list.data?.today;
  // Auto update asks nobody (ADR-0433): the Updates tab shows every change first, and counts none.
  const [updateShow, setUpdateShow] = useState<UpdateShow>('all');
  const groupName = (space: string) => {
    // What a chat is comes from the chat directory, never from its id (ADR-0252).
    const chat = chats.find(space);
    if (!chat) return 'A group';
    return chat.kind === 'topic' && chat.parent_name ? `${chatName(chat)} · ${chat.parent_name}` : chatName(chat);
  };
  const [layout, setLayout] = useLayout();
  const changeView = (next: View) => {
    setPage(0);
    setView(next);
  };
  const choose = (patch: Record<string, string | null>) => {
    setPage(0);
    setParams(patch, true);
  };
  const describe = (task: Task) => ({
    list: scope === 'all' ? scopeName(scopes.find(row => row.id === (task.project_id ?? 'personal'))) : null,
    group: task.group_id ? groupName(task.group_id) : null,
  });
  const openTask = (id: string | null) => setParams({task: id});
  const listed = view === 'board' || view === 'topics' || view === 'updates' ? [] : (list.data?.tasks ?? []);
  // Restore and Unarchive are worded buttons, wider than the two icons an open task has.
  const wideActions = view === 'dropped' || view === 'archive' || view === 'trash';
  const pager = <Pager page={page} hasNext={!!list.data?.next} onPage={setPage} />;
  /** The table: every task of the page with the same columns, under a line for its day where the tab groups by day. */
  const table = (groups: {title: string | null; tasks: Task[]}[]) => (
    <Section>
      <Table stack="wide" aria-label="Tasks" className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-9 pr-0">
              <span className="sr-only">Done</span>
            </TableHead>
            {taskColumns.map(column => (
              <TableHead key={column.name} scope="col" className={column.width}>
                {column.name}
              </TableHead>
            ))}
            <TableHead scope="col" className={wideActions ? 'w-40' : 'w-[5.5rem]'}>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map(({title, tasks}) => (
            <React.Fragment key={title ?? 'all'}>
              {title && (
                <TableRow>
                  <TableHead
                    scope="colgroup"
                    colSpan={taskColumns.length + 2}
                    className="border-b px-4 pt-2.5 pb-1 text-left text-xs font-semibold text-muted-foreground"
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
                  {...describe(task)}
                  onOpen={() => openTask(task.id)}
                />
              ))}
            </React.Fragment>
          ))}
        </TableBody>
      </Table>
      {pager}
    </Section>
  );
  const cards = (tasks: Task[]) => (
    <ul aria-label="Tasks" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {tasks.map(task => (
        <TaskRow
          key={task.id}
          task={task}
          card
          settings={settings}
          {...describe(task)}
          onOpen={() => openTask(task.id)}
        />
      ))}
    </ul>
  );
  /** A tab that groups by day: one table with a line for each day, or each day's cards under its heading. */
  const grouped = (groups: {title: string; tasks: Task[]}[]) => {
    const filled = groups.filter(item => item.tasks.length);
    return layout === 'cards' ? (
      <>
        {filled.map(({title, tasks}) => (
          <section key={title} className="space-y-2" aria-label={title}>
            <h2 className="text-sm font-semibold text-muted-foreground">{title}</h2>
            {cards(tasks)}
          </section>
        ))}
        {pager}
      </>
    ) : (
      table(filled)
    );
  };
  let body: React.ReactNode;
  if (!list.data)
    body = !list.error && (
      <Section>
        <div className="p-4">
          <LoadingRows rows={4} />
        </div>
      </Section>
    );
  else if (view === 'board')
    body = list.data.tasks.some(task => task.state !== 'dropped') ? (
      <Board
        tasks={list.data.tasks.filter(task => task.state !== 'dropped')}
        settings={list.data.settings}
        scope={scope}
        describe={describe}
        onOpen={task => openTask(task.id)}
      />
    ) : (
      <Section>
        <EmptyState icon={ListChecks} title={empty.board}>
          Add a task above; drag cards between columns to change their status.
        </EmptyState>
      </Section>
    );
  else if (view === 'topics')
    body = (
      <Topics
        tasks={list.data.tasks}
        settings={list.data.settings}
        scopes={scopes}
        scope={scope}
        find={chats.find}
        onOpen={task => openTask(task.id)}
      />
    );
  else if (view === 'updates')
    body = (
      <Updates
        on={list.data.settings.auto_update === true}
        scope={scope}
        scopes={scopes}
        settings={list.data.settings}
        show={updateShow}
        onShow={setUpdateShow}
        placeName={groupName}
        onOpen={openTask}
      />
    );
  else if (!listed.length)
    body = (
      <Section>
        <EmptyState icon={ListChecks} title={query ? 'No tasks match' : empty[view]}>
          {view === 'open' &&
            !query &&
            'Add a task above, or ask Nocheh in your private chat to remember something for you.'}
          {view === 'backlog' &&
            !query &&
            'Open tasks of a project that nobody touched for a while wait here. One comes back to Open by itself when something happens to it.'}
          {view === 'trash' && 'Tasks in the trash can be restored, or deleted for good.'}
        </EmptyState>
      </Section>
    );
  else if (view === 'today' && today)
    body = grouped([
      {title: 'Overdue', tasks: listed.filter(task => (task.due_on ?? today) < today)},
      {title: 'Today · ' + day(today), tasks: listed.filter(task => (task.due_on ?? today) >= today)},
    ]);
  else if (view === 'upcoming' && today) {
    const days = [...new Set(listed.map(task => upcomingDay(task, today)))].sort();
    body = grouped(
      days.map(date => ({
        title: date === addDays(today, 1) ? 'Tomorrow · ' + day(date) : day(date),
        tasks: listed.filter(task => upcomingDay(task, today) === date),
      })),
    );
  } else
    body =
      layout === 'cards' ? (
        <div>
          {cards(listed)}
          {pager}
        </div>
      ) : (
        table([{title: null, tasks: listed}])
      );
  return (
    <Page
      title="Tasks"
      description="Your personal tasks and each project's own list. Add tasks here, or just tell Nocheh in chat."
      actions={
        view === 'backlog'
          ? scope !== 'personal' && <CloseOld scope={scope} />
          : (view === 'done' || view === 'dropped') && !!listed.length && <ArchiveFinished scope={scope} />
      }
      tabs={
        <Tabs
          label="Tasks"
          value={view}
          onChange={changeView}
          tabs={views.map(id => ({
            id,
            label: pageTabs.tasks[id],
            count: id === 'board' || id === 'topics' || id === 'updates' ? null : (counts?.[id] ?? null),
          }))}
        />
      }
    >
      {/* Filters first; on a phone the layout switch goes below them, not between them. */}
      <Toolbar className="sm:flex-nowrap sm:items-start">
        <div className="min-w-0 space-y-2">
          <ChoiceChips
            size="sm"
            label="List"
            value={scope}
            onChange={value => choose({list: value === 'all' ? null : value, tag: null})}
            options={[
              {value: 'all', label: 'All'},
              ...scopes.map(row => ({
                value: row.id,
                label: scopeName(row),
                icon: row.id === 'personal' ? undefined : Folder,
                count: row.open || null,
              })),
            ]}
          />
          {!!tags.length && (
            <ChoiceChips
              size="sm"
              label="Tag"
              value={tag ?? '*'}
              onChange={value => choose({tag: value === '*' ? null : value})}
              options={[
                {value: '*', label: 'All'},
                ...tags.map(row => ({
                  value: row.name,
                  label: row.name,
                  icon: Tag,
                })),
              ]}
            />
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {view !== 'updates' && (
            <SearchField
              label="Search tasks"
              size="sm"
              className="w-44"
              placeholder="Search"
              value={search}
              onChange={event => {
                setPage(0);
                setSearch(event.target.value);
              }}
            />
          )}
          {view !== 'board' && view !== 'topics' && view !== 'updates' && (
            <Segmented
              label="Show tasks as"
              size="sm"
              value={layout}
              onChange={setLayout}
              options={[
                {
                  value: 'table',
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <Table2 className="size-3.5" aria-hidden /> Table
                    </span>
                  ),
                },
                {
                  value: 'cards',
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <LayoutGrid className="size-3.5" aria-hidden /> Cards
                    </span>
                  ),
                },
              ]}
            />
          )}
        </div>
      </Toolbar>
      {['open', 'today', 'upcoming', 'board'].includes(view) && (
        <AddTask
          key={scope + view}
          scopes={scopes}
          scope={scope === 'all' ? 'personal' : scope}
          tags={tags.map(row => row.name)}
          tag={tag}
          settings={settings}
          due={view === 'today' && today ? today : view === 'upcoming' && today ? addDays(today, 1) : ''}
        />
      )}
      {list.error && <LoadError what="tasks" onRetry={() => void refreshResources()} />}
      {body}
      {open && /^[a-f0-9]{64}$/.test(open) && (
        <TaskDrawer
          key={open}
          id={open}
          scopes={scopes}
          tags={tags.map(row => row.name)}
          settings={settings}
          groupName={groupName}
          onOpen={id => setParams({task: id})}
          onClose={() => setParams({task: null})}
        />
      )}
    </Page>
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

function AddTask({
  scopes,
  scope: initialScope,
  tags: known,
  tag,
  settings,
  due: initialDue,
}: {
  scopes: Scope[];
  scope: string;
  tags: string[];
  tag: string | null;
  settings: TaskSettings | undefined;
  due: string;
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(initialDue);
  const [priority, setPriority] = useState(0);
  const [scope, setScope] = useState(initialScope);
  const [tags, setTags] = useState<string[]>(tag ? [tag] : []);
  const [pending, setPending] = useState('');
  const add = async () => {
    if (!title.trim()) return;
    const chosen = withPending(tags, pending);
    const created = await command.run('/tasks', {
      title,
      scope,
      ...(chosen.length ? {tags: chosen} : {}),
      ...(due ? {due_on: due} : {}),
      ...(priority ? {priority} : {}),
    });
    if (created) {
      // The table shows a page at a time, and the new task may be on another one.
      feedback.toast('Task added.');
      setTitle('');
      setDue(initialDue);
      setPriority(0);
      setPending('');
      setTags(tag ? [tag] : []);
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
      <FormField label="New task" htmlFor="task-title" className="min-w-0 flex-1 basis-64">
        <Input
          id="task-title"
          value={title}
          maxLength={300}
          placeholder="What needs doing?"
          onChange={event => setTitle(event.target.value)}
          dir="auto"
        />
      </FormField>
      {/* On a phone these wait until there is a task to set them on, so the list stays on the screen. */}
      <div className={cn('contents', !title.trim() && 'max-sm:hidden')}>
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
      </div>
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
