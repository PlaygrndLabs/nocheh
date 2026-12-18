/**
 * The Tasks tab, made for a phone like the owner's: one project's board at a time (a picker when the member has more
 * than one, the last one remembered on this phone), one Open / Done / Trash switch, Mine, the group and tag filters
 * behind one button, short rows grouped by status with a tick, and New task at the bottom with write access. Statuses
 * and shared columns go by the names the page gives them; assignees show by their Telegram name, or counted
 * (ADR-0265 Q4).
 */
import * as React from 'react';
import {Bell, CalendarClock, ChevronDown, ListFilter, ListTree, MessageSquare, Plus, X} from 'lucide-react';
import type {MemberMe, MemberTask, MemberTaskPage, MemberTaskQuery} from '../../src/member-app-wire';
import {cn} from '../lib/utils';
import {Badge, Button, Field, Input, Segmented, Select, Skeleton, Textarea} from '../ui/core';
import {ChoiceRow, LineGroup, PickerButton, TaskLine} from '../ui/phone';
import {memberApi, operationId} from './api';
import {readUi, writeUi} from './launch';
import {MemberTaskDrawer} from './drawer';
import {ColumnFields, columnPatch, draftsOf, StatusField} from './columns';
import {
  assigneeText,
  AudienceLine,
  boardGroups,
  dueText,
  emptyBoard,
  groupTitle,
  problem,
  Sheet,
  statusName,
  tagList,
  useToast,
  useWords,
  type Board,
} from './shared';

/** Where the Groups tab sends the member: a project, filtered to one group. `at` makes each tap count. */
export type TasksFocus = {project?: string; group?: string; at?: number};
type View = 'open' | 'backlog' | 'done' | 'trash';

const pickProject = (me: MemberMe, wanted: string | undefined) =>
  me.projects.some(project => project.id === wanted) ? wanted! : (me.projects[0]?.id ?? null);

export function MemberTasks({me, focus, onMe}: {me: MemberMe; focus: TasksFocus; onMe: () => void}) {
  const words = useWords();
  const {t} = words;
  const [project, setProject] = React.useState<string | null>(() => pickProject(me, focus.project ?? readUi().project));
  const [view, setView] = React.useState<View>('open');
  const [mine, setMine] = React.useState(false);
  const [group, setGroup] = React.useState(focus.group ?? '');
  const [tag, setTag] = React.useState('');
  const [page, setPage] = React.useState<MemberTaskPage | null>(null);
  // The names of statuses and shared columns, from the last page read; the drawer and the forms use them too.
  const [board, setBoard] = React.useState<Board>(emptyBoard);
  const [failed, setFailed] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [sheet, setSheet] = React.useState<'project' | 'filters' | null>(null);
  const [version, setVersion] = React.useState(0);
  const write = me.mode === 'write';

  React.useEffect(() => {
    if (!focus.at) return;
    setProject(pickProject(me, focus.project));
    setGroup(focus.group ?? '');
    setView('open');
    setTag('');
    setMine(false);
  }, [focus.at]);
  // A project that is no longer one of the member's boards falls back to the first.
  React.useEffect(() => {
    if (project !== pickProject(me, project ?? undefined)) setProject(pickProject(me, project ?? undefined));
  }, [me, project]);

  // A board holds the project's whole list, so any of its groups can filter it (ADR-0276).
  const groups = boardGroups(me, project);
  const groupIds = groups.map(item => item.id).join();
  const query = React.useMemo<MemberTaskQuery | null>(() => {
    if (!project) return null;
    const value: MemberTaskQuery = {project};
    if (group && groupIds.split(',').includes(group)) value.group = group;
    if (mine) value.mine = true;
    if (view === 'trash') value.trash = true;
    else if (view === 'done') value.state = 'done';
    else if (view === 'backlog') value.state = 'backlog';
    if (tag) value.tag = tag;
    return value;
  }, [project, group, mine, view, tag, groupIds]);

  React.useEffect(() => {
    if (!query) return;
    let live = true;
    setFailed(false);
    memberApi.tasks(query).then(
      value => {
        if (!live) return;
        setPage(value);
        setBoard({statuses: value.statuses ?? [], columns: value.columns ?? []});
      },
      error => {
        if (!live) return;
        setPage(null);
        if (problem(error)) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [query, version]);

  const showMore = async () => {
    if (!query || !page?.next) return;
    setMore(true);
    try {
      const next = await memberApi.tasks({...query, cursor: page.next});
      setPage({...page, tasks: [...page.tasks, ...next.tasks], next: next.next});
    } catch {
      setFailed(true);
    } finally {
      setMore(false);
    }
  };
  const choose = (id: string) => {
    setProject(id);
    setGroup('');
    setTag('');
    setPage(null);
    writeUi({project: id});
  };
  const refresh = () => setVersion(value => value + 1);

  if (!project)
    return (
      <section className="mx-auto max-w-2xl space-y-3 p-4">
        <h1 className="text-xl font-semibold">{t('tab_tasks')}</h1>
        <p className="text-sm text-muted">{t('no_boards')}</p>
      </section>
    );
  const projectName = me.projects.find(item => item.id === project)?.name ?? '';
  const groupName = (id: string) => groups.find(item => item.id === id)?.title?.trim() || t('unnamed_group');
  // Shown whenever a group filter is on, a single group's too (one tapped on the Groups tab), so it can be cleared.
  const groupChoice = groups.length > 1 || groups.some(item => item.id === group);
  const tags = [...new Set([...(page?.tags ?? []), ...(tag ? [tag] : [])])];
  const filtered = groups.some(item => item.id === group);
  const tasks = page?.tasks ?? [];
  // Open tasks sit under their status, in the board's order; Done and Trash are one plain list.
  const sections =
    view === 'open'
      ? [
          ...board.statuses.map(status => ({
            key: status.id,
            title: status.name as string | null,
            tasks: tasks.filter(task => task.status === status.id),
          })),
          {
            key: '',
            title: null,
            tasks: tasks.filter(task => !board.statuses.some(status => status.id === task.status)),
          },
        ].filter(section => section.tasks.length)
      : tasks.length
        ? [{key: view, title: null, tasks}]
        : [];
  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col">
      <header className="shrink-0 space-y-2 px-3 pt-2 pb-2.5">
        <div className="flex items-center justify-between gap-2 pl-1.5">
          {me.projects.length > 1 ? (
            <>
              <h1 className="sr-only">{t('tab_tasks')}</h1>
              <PickerButton label={t('pick_project', {project: projectName})} onClick={() => setSheet('project')}>
                {projectName}
              </PickerButton>
            </>
          ) : (
            <h1 className="flex h-11 items-center text-xl font-bold tracking-tight">{t('tab_tasks')}</h1>
          )}
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-pressed={mine}
              onClick={() => setMine(value => !value)}
              className={cn(
                'h-9 rounded-full border px-3.5 text-[13px] font-medium',
                mine ? 'border-accent bg-accent-soft text-accent-text' : 'border-line-strong text-muted',
              )}
            >
              {t('filter_mine')}
            </button>
            {(groupChoice || !!tags.length) && (
              <Button
                variant="ghost"
                size="icon"
                className="relative size-11"
                aria-label={t('filters')}
                onClick={() => setSheet('filters')}
              >
                <ListFilter aria-hidden />
                {(filtered || !!tag) && <span className="absolute top-2 right-2 size-2 rounded-full bg-accent" />}
              </Button>
            )}
          </div>
        </div>
        <Segmented
          full
          label={t('show')}
          value={view}
          onChange={setView}
          options={[
            {value: 'open', label: t('filter_open')},
            {value: 'backlog', label: t('filter_backlog')},
            {value: 'done', label: t('filter_done')},
            {value: 'trash', label: t('filter_trash')},
          ]}
        />
        {(filtered || !!tag) && (
          <div className="flex flex-wrap gap-1.5">
            {filtered && <FilterChip name={groupName(group)} onRemove={() => setGroup('')} />}
            {!!tag && <FilterChip name={tag} onRemove={() => setTag('')} />}
          </div>
        )}
        {!write && <p className="rounded-lg bg-subtle px-3 py-2 text-[13px] text-muted">{t('read_only_line')}</p>}
      </header>
      <section aria-label={projectName} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-4">
        {failed && <p className="text-sm text-bad">{t('failed')}</p>}
        {!page && !failed && <Skeleton className="h-24 w-full rounded-xl" />}
        {page && !page.tasks.length && <p className="py-6 text-center text-sm text-muted">{t('no_tasks')}</p>}
        {sections.map(section => (
          <LineGroup key={section.key} title={section.title} count={section.title ? section.tasks.length : undefined}>
            {section.tasks.map(task => (
              <TaskRow
                key={task.id}
                task={task}
                me={me}
                board={board}
                status={!section.title}
                write={write}
                onOpen={() => setOpen(task.id)}
                onChanged={refresh}
                onMe={onMe}
              />
            ))}
          </LineGroup>
        ))}
        {page?.next && (
          <Button className="w-full" busy={more} onClick={() => void showMore()}>
            {t('show_more')}
          </Button>
        )}
      </section>
      {write && view !== 'trash' && (
        <div className="shrink-0 px-3 pt-1 pb-2">
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="flex h-12 w-full items-center gap-3 rounded-xl border border-line-strong bg-surface px-4 text-[15px] text-muted shadow-card"
          >
            <Plus className="size-5 text-accent-text" aria-hidden />
            {t('new_task')}
          </button>
        </div>
      )}
      <Sheet open={sheet === 'project'} onClose={() => setSheet(null)} title={t('projects')}>
        <div role="radiogroup" aria-label={t('projects')} className="space-y-0.5">
          {me.projects.map(item => (
            <ChoiceRow
              key={item.id}
              chosen={item.id === project}
              onChoose={() => {
                if (item.id !== project) choose(item.id);
                setSheet(null);
              }}
            >
              {item.name}
            </ChoiceRow>
          ))}
        </div>
      </Sheet>
      <Sheet open={sheet === 'filters'} onClose={() => setSheet(null)} title={t('filters')}>
        <div className="space-y-4">
          {groupChoice && (
            <div className="space-y-1">
              <h3 className="px-3 text-[13px] font-semibold text-muted">{t('filter_group')}</h3>
              <div role="radiogroup" aria-label={t('filter_group')} className="space-y-0.5">
                {[{id: '', title: t('all_groups')}, ...groups].map(item => (
                  <ChoiceRow
                    key={item.id}
                    chosen={item.id === (filtered ? group : '')}
                    onChoose={() => {
                      setGroup(item.id);
                      setSheet(null);
                    }}
                  >
                    {item.id ? groupName(item.id) : item.title}
                  </ChoiceRow>
                ))}
              </div>
            </div>
          )}
          {!!tags.length && (
            <div className="space-y-1">
              <h3 className="px-3 text-[13px] font-semibold text-muted">{t('filter_tag')}</h3>
              <div role="radiogroup" aria-label={t('filter_tag')} className="space-y-0.5">
                {['', ...tags].map(item => (
                  <ChoiceRow
                    key={item}
                    chosen={item === tag}
                    onChoose={() => {
                      setTag(item);
                      setSheet(null);
                    }}
                  >
                    {item || t('all_tags')}
                  </ChoiceRow>
                ))}
              </div>
            </div>
          )}
        </div>
      </Sheet>
      {open && (
        <MemberTaskDrawer
          key={open}
          id={open}
          me={me}
          board={board}
          onClose={() => setOpen(null)}
          onOpen={setOpen}
          onChanged={refresh}
          onMe={onMe}
        />
      )}
      {creating && (
        <NewTask
          me={me}
          board={board}
          project={project}
          projectName={projectName}
          group={group}
          tasks={page?.tasks ?? []}
          onClose={() => setCreating(false)}
          onCreated={task => {
            setCreating(false);
            refresh();
            setOpen(task);
          }}
          onMe={onMe}
        />
      )}
    </div>
  );
}

/** A filter that is on, shown under the switch so it can be seen and taken off with one tap. */
function FilterChip({name, onRemove}: {name: string; onRemove: () => void}) {
  const {t} = useWords();
  return (
    <button
      type="button"
      aria-label={t('filter_remove', {name})}
      onClick={onRemove}
      className="inline-flex h-8 max-w-full items-center gap-1 rounded-full border border-accent bg-accent-soft pr-2 pl-3 text-[13px] font-medium text-accent-text"
    >
      <span className="truncate" dir="auto">
        {name}
      </span>
      <X className="size-3.5 shrink-0" aria-hidden />
    </button>
  );
}

/** Today on this phone, as the day a due date is compared with. */
function today(): string {
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

function TaskRow({
  task,
  me,
  board,
  status,
  write,
  onOpen,
  onChanged,
  onMe,
}: {
  task: MemberTask;
  me: MemberMe;
  board: Board;
  /** Says the status on the row: where the rows are not already under their status. */
  status: boolean;
  write: boolean;
  onOpen: () => void;
  onChanged: () => void;
  onMe: () => void;
}) {
  const words = useWords();
  const {t} = words;
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const due = dueText(task, words);
  const open = task.state === 'open';
  const details = [
    status && statusName(task, board, t),
    groupTitle(me, task.group, t),
    assigneeText(task, t),
    ...task.tags,
  ].filter(Boolean);
  const tick = async () => {
    setBusy(true);
    try {
      await memberApi.update(task.id, {
        operation_id: operationId(),
        expected_version: task.version,
        patch: {state: open ? 'done' : 'open'},
      });
      toast(t(open ? 'finished' : 'reopened'));
    } catch (failure) {
      const found = problem(failure);
      if (found) {
        toast(t(found.word), true);
        if (found.reload) onMe();
      }
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  return (
    <TaskLine
      title={task.title}
      done={task.state === 'done'}
      faded={!open}
      onOpen={onOpen}
      {...(write && !task.trashed && task.state !== 'dropped'
        ? {tick: {label: t(open ? 'tick_finish' : 'tick_reopen', {title: task.title}), busy, onTick: () => void tick()}}
        : {})}
      meta={
        <>
          {details.join(' · ')}
          {task.subtasks.total > 0 && (
            <span
              className="ml-2 inline-flex items-center gap-0.5 align-middle"
              aria-label={t('subtasks_count', {open: task.subtasks.open, total: task.subtasks.total})}
            >
              <ListTree className="size-3" aria-hidden /> {task.subtasks.total - task.subtasks.open}/
              {task.subtasks.total}
            </span>
          )}
          {task.comments > 0 && (
            <span
              className="ml-2 inline-flex items-center gap-0.5 align-middle"
              aria-label={t('comments_count', {count: task.comments})}
            >
              <MessageSquare className="size-3" aria-hidden /> {task.comments}
            </span>
          )}
        </>
      }
      aside={
        <>
          {task.reminders.mine.length > 0 && (
            <Bell className="size-3.5 shrink-0 text-muted" aria-label={t('reminders')} />
          )}
          {due && open && (
            <Badge
              tone={task.due_on! < today() ? 'bad' : task.due_on === today() ? 'warn' : 'neutral'}
              className="shrink-0"
            >
              <CalendarClock className="size-3" aria-hidden /> {due}
            </Badge>
          )}
          {task.trashed && <Badge tone="bad">{t('in_trash')}</Badge>}
          {task.state === 'dropped' && <Badge>{t('state_dropped')}</Badge>}
        </>
      }
    />
  );
}

function NewTask({
  me,
  board,
  project,
  projectName,
  group: filtered,
  tasks,
  onClose,
  onCreated,
  onMe,
}: {
  me: MemberMe;
  board: Board;
  project: string;
  projectName: string;
  group: string;
  tasks: MemberTask[];
  onClose: () => void;
  onCreated: (id: string) => void;
  onMe: () => void;
}) {
  const {t} = useWords();
  const toast = useToast();
  // The member's own groups on this board; any group of the project can label the task.
  const own = me.groups.filter(item => item.board === 'open' && item.project === project);
  const groups = boardGroups(me, project);
  const [title, setTitle] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [due, setDue] = React.useState('');
  const [tags, setTags] = React.useState('');
  // The member's own group by default: the filtered one, or their first in the project; Whole project is a choice.
  const [group, setGroup] = React.useState(own.some(item => item.id === filtered) ? filtered : (own[0]?.id ?? ''));
  const [parent, setParent] = React.useState('');
  // A new task starts in the board's first open status, as the server would put it.
  const firstStatus = board.statuses.find(item => item.state === 'open')?.id ?? '';
  const [status, setStatus] = React.useState(firstStatus);
  const [columns, setColumns] = React.useState(() => draftsOf(board));
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // Only the title is needed; notes, status, tags, columns and a parent wait behind "More fields".
  const [all, setAll] = React.useState(false);
  // One id per task being added, so a retry after a lost answer adds it once.
  const operation = React.useRef(operationId());
  const parents = tasks.filter(task => task.state === 'open' && !task.trashed);
  // A subtask takes its parent's group, so with a parent there is no group to choose.
  const under = parents.find(task => task.id === parent) ?? null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return setError(t('title_required'));
    const values = columnPatch(board, columns);
    if ('invalid' in values) return setError(t('number_invalid', {column: values.invalid}));
    setBusy(true);
    setError(null);
    try {
      const created = await memberApi.create({
        operation_id: operation.current,
        project,
        title: title.trim(),
        ...(under ? {parent: under.id} : {group: group || null}),
        ...(notes.trim() ? {notes: notes.trim()} : {}),
        ...(due ? {due_on: due} : {}),
        ...(tagList(tags).length ? {tags: tagList(tags)} : {}),
        ...(status && status !== firstStatus ? {status} : {}),
        ...(Object.keys(values.properties).length ? {properties: values.properties} : {}),
      });
      toast(t('task_added'));
      onCreated(created.id);
    } catch (failure) {
      const found = problem(failure);
      if (found) {
        setError(t(found.word));
        if (found.reload) onMe();
      }
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={t('new_task')}
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" form="member-new-task" busy={busy}>
            {t('add_task')}
          </Button>
        </>
      }
    >
      <form id="member-new-task" onSubmit={submit} className="space-y-3">
        <Field label={t('field_title')} htmlFor="member-task-title" error={error}>
          <Input
            id="member-task-title"
            dir="auto"
            autoFocus
            value={title}
            maxLength={500}
            onChange={event => setTitle(event.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {!under && (
            <Field label={t('field_group')} htmlFor="member-task-group">
              <Select id="member-task-group" value={group} onChange={event => setGroup(event.target.value)}>
                {groups.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.title?.trim() || t('unnamed_group')}
                  </option>
                ))}
                <option value="">{t('whole_project')}</option>
              </Select>
            </Field>
          )}
          <Field label={t('field_due')} htmlFor="member-task-due">
            <Input id="member-task-due" type="date" value={due} onChange={event => setDue(event.target.value)} />
          </Field>
        </div>
        <AudienceLine projectName={projectName} />
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(value => !value)}
          className="flex h-10 items-center gap-1.5 text-[13px] font-medium text-accent-text"
        >
          <ChevronDown className={cn('size-4 transition-transform', all && 'rotate-180')} aria-hidden />
          {t('more_fields')}
        </button>
        {all && (
          <>
            <Field label={t('field_notes')} htmlFor="member-task-notes">
              <Textarea
                id="member-task-notes"
                dir="auto"
                value={notes}
                onChange={event => setNotes(event.target.value)}
              />
            </Field>
            <StatusField board={board} id="member-task-status" value={status} onChange={setStatus} />
            <Field label={t('field_tags')} htmlFor="member-task-tags" hint={t('tags_hint')}>
              <Input id="member-task-tags" dir="auto" value={tags} onChange={event => setTags(event.target.value)} />
            </Field>
            <ColumnFields board={board} prefix="member-task" drafts={columns} onChange={setColumns} />
            {!!parents.length && (
              <Field label={t('field_parent')} htmlFor="member-task-parent">
                <Select id="member-task-parent" value={parent} onChange={event => setParent(event.target.value)}>
                  <option value="">{t('no_parent')}</option>
                  {parents.map(task => (
                    <option key={task.id} value={task.id}>
                      {task.title}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </>
        )}
      </form>
    </Sheet>
  );
}
