/**
 * Tasks: the owner's to-do lists, kept in Nocheh. Personal tasks are one list
 * and each project has its own. Tasks have statuses, priority, dates, repeats,
 * reminders, subtasks, links, the owner's own columns and comments, and show as
 * a table, cards, a board, or what is due today and coming up. Tasks can be added
 * here or by telling Nocheh in chat; both edit the same lists.
 */
import * as React from 'react';
import {useDeferredValue, useState} from 'react';
import {Archive, Folder, LayoutGrid, ListChecks, Plus, Search, Table2, Tag} from 'lucide-react';
import {chatName} from '../lib/chats-model';
import {useChatDirectory} from '../lib/chat-directory';
import {useParam, useView} from '../lib/navigation';
import {setParams} from '../lib/routes';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {refreshResources, useResource} from '../lib/resource';
import {
  Button,
  Card,
  Empty,
  Field,
  Input,
  LoadError,
  LoadingRows,
  Notice,
  Pager,
  Segmented,
  Select,
  Table,
  Th,
} from '../ui/core';
import {useFeedback} from '../ui/overlay';
import {Page, Tabs} from '../ui/page';
import {useCommand} from './memory/shared';
import {Board} from './tasks/board';
import {TaskDrawer} from './tasks/drawer';
import {Topics} from './tasks/topics';
import {Updates, type UpdatePage, type UpdateShow} from './tasks/updates';
import {Chips, ListField, TagsField, withPending} from './tasks/fields';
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
  // The Updates tab counts the changes that wait for the owner, while auto update is on (ADR-0395).
  const [updateShow, setUpdateShow] = useState<UpdateShow>('needs');
  const updates = useResource<UpdatePage>(
    settings?.auto_update ? `/tasks/updates?show=needs&scope=${encodeURIComponent(scope)}` : null,
    60000,
  );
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
    <Card>
      <Table aria-label="Tasks" className="sm:table-fixed max-sm:block [&>tbody]:max-sm:block">
        <thead className="max-sm:sr-only">
          <tr>
            <Th scope="col" className="w-9 pr-0">
              <span className="sr-only">Done</span>
            </Th>
            {taskColumns.map(column => (
              <Th key={column.name} scope="col" className={column.width}>
                {column.name}
              </Th>
            ))}
            <Th scope="col" className={wideActions ? 'w-40' : 'w-[5.5rem]'}>
              <span className="sr-only">Actions</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {groups.map(({title, tasks}) => (
            <React.Fragment key={title ?? 'all'}>
              {title && (
                <tr className="max-sm:block">
                  <th
                    scope="colgroup"
                    colSpan={taskColumns.length + 2}
                    className="border-b border-line px-4 pt-2.5 pb-1 text-left text-xs font-semibold text-muted max-sm:block"
                  >
                    {title}
                  </th>
                </tr>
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
        </tbody>
      </Table>
      {pager}
    </Card>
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
            <h2 className="text-[13px] font-semibold text-muted">{title}</h2>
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
      <Card>
        <div className="p-5">
          <LoadingRows rows={4} />
        </div>
      </Card>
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
      <Card>
        <Empty icon={ListChecks} title={empty.board}>
          Add a task above; drag cards between columns to change their status.
        </Empty>
      </Card>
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
      <Card>
        <Empty icon={ListChecks} title={query ? 'No tasks match' : empty[view]}>
          {view === 'open' &&
            !query &&
            'Add a task above, or ask Nocheh in your private chat to remember something for you.'}
          {view === 'backlog' &&
            !query &&
            'Open tasks of a project that nobody touched for a while wait here. One comes back to Open by itself when something happens to it.'}
          {view === 'trash' && 'Tasks in the trash can be restored, or deleted for good.'}
        </Empty>
      </Card>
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
      actions={(view === 'done' || view === 'dropped') && !!listed.length && <ArchiveFinished scope={scope} />}
      tabs={
        <Tabs
          label="Tasks"
          value={view}
          onChange={changeView}
          tabs={views.map(id => ({
            id,
            label: pageTabs.tasks[id],
            count:
              id === 'board' || id === 'topics'
                ? null
                : id === 'updates'
                  ? updates.data?.needs || null
                  : (counts?.[id] ?? null),
          }))}
        />
      }
    >
      {/* Filters first; on a phone the layout switch goes below them, not between them. */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-2">
          <Chips
            label="List"
            value={scope}
            onChange={value => choose({list: value === 'all' ? null : value, tag: null})}
            options={[
              {value: 'all', label: 'All'},
              ...scopes.map(row => ({
                value: row.id,
                label: (
                  <>
                    {row.id === 'personal' ? null : <Folder className="size-3.5" aria-hidden />}
                    {scopeName(row)}
                    {!!row.open && <span className="text-xs text-muted">{row.open}</span>}
                  </>
                ),
              })),
            ]}
          />
          {!!tags.length && (
            <Chips
              label="Tag"
              value={tag ?? '*'}
              onChange={value => choose({tag: value === '*' ? null : value})}
              options={[
                {value: '*', label: 'All'},
                ...tags.map(row => ({
                  value: row.name,
                  label: (
                    <>
                      <Tag className="size-3.5" aria-hidden />
                      {row.name}
                    </>
                  ),
                })),
              ]}
            />
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {view !== 'updates' && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted" aria-hidden />
              <Input
                type="search"
                aria-label="Search tasks"
                placeholder="Search"
                value={search}
                className="h-8 w-44 pl-8 text-[13px]"
                onChange={event => {
                  setPage(0);
                  setSearch(event.target.value);
                }}
              />
            </div>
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
      </div>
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
    <Button
      size="sm"
      busy={command.busy}
      onClick={async () => {
        const result = await command.run<{archived: number}>('/tasks/archive-finished', {scope});
        if (result) feedback.toast(result.archived === 1 ? '1 task archived.' : `${result.archived} tasks archived.`);
      }}
    >
      <Archive aria-hidden /> Archive finished
    </Button>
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
      <Field label="New task" htmlFor="task-title" className="min-w-0 flex-1 basis-64">
        <Input
          id="task-title"
          value={title}
          maxLength={300}
          placeholder="What needs doing?"
          onChange={event => setTitle(event.target.value)}
          dir="auto"
        />
      </Field>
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
        <Field label="Priority" htmlFor="task-priority" className="w-36">
          <Select
            id="task-priority"
            value={String(priority)}
            onChange={event => setPriority(Number(event.target.value))}
          >
            {settings.priorities.map(item => (
              <option key={item.level} value={item.level}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Due" htmlFor="task-due" className="w-40">
        <Input id="task-due" type="date" value={due} onChange={event => setDue(event.target.value)} />
      </Field>
      <Button type="submit" variant="primary" busy={command.busy} disabled={!title.trim()}>
        <Plus aria-hidden /> Add
      </Button>
      {command.error && (
        <Notice tone="bad" className="w-full">
          {command.error}
        </Notice>
      )}
    </form>
  );
}
