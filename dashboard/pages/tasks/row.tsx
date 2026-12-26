/** One task in a table, a tree or a board column: its checkbox, its name, its stage and what is set on it. */
import * as React from 'react';
import {
  AlertCircle,
  ArchiveRestore,
  Bell,
  CalendarClock,
  Folder,
  ListTree,
  MessageCircle,
  MessageSquare,
  Paperclip,
  Pencil,
  Repeat as RepeatIcon,
  RotateCcw,
  Smartphone,
  Tag,
  Trash2,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {TableCell, TableRow} from '@/components/ui/table';
import {useResource} from '../../lib/resource';
import {cn} from '../../lib/utils';
import {CellName, RowName} from '../../ui/list';
import {Dot, StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {useCommand, when} from '../memory/shared';
import {day, localToday, priorityOf, repeatText, statusOf, statusesOf, type Task, type TaskSettings} from './model';

/** Start and due, with times: "Starts Mon 3 · Due Fri 7, 09:30". */
function dates(task: Task, today: string) {
  const open = task.state === 'open';
  const overdue = open && !!task.due_on && task.due_on < today;
  const due = task.due_on && (
    <StatusBadge tone={overdue ? 'bad' : task.due_on === today ? 'warn' : 'neutral'}>
      <CalendarClock className="size-3" aria-hidden />
      {overdue ? 'Overdue · ' : task.due_on === today ? 'Today · ' : 'Due '}
      {day(task.due_on)}
      {task.due_time ? ', ' + task.due_time : ''}
    </StatusBadge>
  );
  const start = task.start_on && task.start_on > today && (
    <span>
      Starts {day(task.start_on)}
      {task.start_time ? ', ' + task.start_time : ''}
    </span>
  );
  return open ? (
    <>
      {start}
      {due}
    </>
  ) : null;
}

/** What a row does to its task: change it, or delete it for good after a confirmation. */
export function useTaskActions(task: Task) {
  const command = useCommand();
  const feedback = useFeedback();
  // Two changes in a row: the second goes by the first one's answer, as the list may not have loaded again yet.
  const latest = React.useRef(0);
  const change = async (body: Record<string, unknown>, done: string): Promise<boolean> => {
    const expected_revision = Math.max(task.revision, latest.current);
    const saved = await command.run<Task>('/tasks/' + task.id, {expected_revision, ...body});
    if (!saved) return false;
    latest.current = saved.revision;
    feedback.toast(done);
    return true;
  };
  const remove = async () => {
    const ok = await feedback.confirm({
      title: 'Delete this task for good?',
      body: 'It and everything under it are deleted and can’t be brought back.',
      confirm: 'Delete for good',
      danger: true,
    });
    if (ok && (await command.run('/tasks/' + task.id + '/delete', {}))) feedback.toast('Task deleted.');
  };
  return {command, change, remove};
}
export type TaskActions = ReturnType<typeof useTaskActions>;

/** The checkbox that finishes or reopens a task; a task in the trash has none. */
export function TaskCheck({task, actions, className}: {task: Task; actions: TaskActions; className?: string}) {
  const open = task.state === 'open';
  if (task.deleted_at) return null;
  return (
    <Checkbox
      checked={task.state === 'done'}
      aria-label={open ? `Mark “${task.title}” done` : `Reopen “${task.title}”`}
      disabled={actions.command.busy}
      onCheckedChange={() =>
        void actions.change(
          {state: open ? 'done' : 'open'},
          open ? (task.repeat ? 'Task done. The next one is on your list.' : 'Task done.') : 'Task reopened.',
        )
      }
      className={cn('size-[18px] hover:border-primary', className)}
    />
  );
}

/** What can be done with a task from its row: edit or drop it, or bring it back from where it is. */
export function RowActions({task, actions, onOpen}: {task: Task; actions: TaskActions; onOpen: () => void}) {
  const {command, change, remove} = actions;
  return task.deleted_at ? (
    <>
      <Button
        variant="outline"
        size="sm"
        disabled={command.busy}
        onClick={() => void change({trashed: false}, 'Task restored.')}
      >
        <RotateCcw aria-hidden /> Restore
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Delete “${task.title}” for good`}
        disabled={command.busy}
        onClick={() => void remove()}
      >
        <Trash2 aria-hidden />
      </Button>
    </>
  ) : task.archived_at ? (
    <Button
      variant="outline"
      size="sm"
      disabled={command.busy}
      onClick={() => void change({archived: false}, 'Task back in its list.')}
    >
      <ArchiveRestore aria-hidden /> Unarchive
    </Button>
  ) : task.state === 'open' ? (
    <>
      {/* Its name opens it too, which is enough on a phone. */}
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground stacked:hidden"
        aria-label={`Edit “${task.title}”`}
        onClick={onOpen}
      >
        <Pencil aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label={`Drop “${task.title}”`}
        title="Drop"
        disabled={command.busy}
        onClick={() => void change({state: 'dropped'}, 'Task dropped.')}
      >
        <X aria-hidden />
      </Button>
    </>
  ) : task.state === 'dropped' ? (
    <Button
      variant="outline"
      size="sm"
      disabled={command.busy}
      onClick={() => void change({state: 'open'}, 'Task reopened.')}
    >
      <RotateCcw aria-hidden /> Restore
    </Button>
  ) : null;
}

/** One task as a card of the board, with its stage under it. What is set on it keeps to one line, so cards stay the same height. */
export function TaskCard({
  task,
  settings,
  list,
  onOpen,
  footer,
  itemProps,
}: {
  task: Task;
  settings: TaskSettings | undefined;
  /** The name of its list, where the board shows every list. */
  list: string | null;
  onOpen: () => void;
  footer?: React.ReactNode;
  itemProps?: React.HTMLAttributes<HTMLLIElement> & {draggable?: boolean};
}) {
  const actions = useTaskActions(task);
  const open = task.state === 'open';
  const priority = priorityOf(settings, task.priority);
  const pending = task.reminders.filter(item => item.state === 'pending');
  const blocked = task.blocked_by.filter(item => item.state === 'open');
  const {className: itemClass, ...item} = itemProps ?? {};
  const mark = 'inline-flex items-center gap-1';
  return (
    <li {...item} className={cn('flex items-start gap-3 rounded-xl border bg-card px-3 py-2 shadow-sm', itemClass)}>
      <TaskCheck task={task} actions={actions} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <RowName
          onClick={onOpen}
          className={cn('block truncate text-sm font-normal', !open && 'text-muted-foreground line-through')}
          title={task.title}
        >
          {task.title}
        </RowName>
        <div className="mt-1 flex items-center gap-x-3 gap-y-1 overflow-hidden [mask-image:linear-gradient(to_right,black_85%,transparent)] text-xs whitespace-nowrap text-muted-foreground [&>*]:shrink-0">
          {!!task.priority && priority && (
            <StatusBadge tone={priority.color}>
              <AlertCircle className="size-3" aria-hidden /> {priority.name}
            </StatusBadge>
          )}
          {dates(task, localToday())}
          {!!blocked.length && open && (
            <StatusBadge tone="warn" title={'Waiting on ' + blocked.map(item => item.title).join(', ')}>
              Waiting on {blocked.length === 1 ? '1 task' : blocked.length + ' tasks'}
            </StatusBadge>
          )}
          {task.repeat && (
            <span className={mark} title={repeatText(task.repeat)}>
              <RepeatIcon className="size-3" aria-hidden /> {repeatText(task.repeat)}
            </span>
          )}
          {!!pending.length && open && (
            <span className={mark} title={'Reminder ' + pending.map(item => when(item.at)).join(', ')}>
              <Bell className="size-3" aria-hidden /> {when(pending[0]!.at)}
            </span>
          )}
          {!!task.subtasks.total && (
            <span className={mark}>
              <ListTree className="size-3" aria-hidden /> {task.subtasks.total - task.subtasks.open}/
              {task.subtasks.total}
            </span>
          )}
          {list && (
            <span className={mark}>
              <Folder className="size-3" aria-hidden /> {list}
            </span>
          )}
          {!!task.assignees.length && (
            <span className={mark} dir="auto">
              <UserCheck className="size-3" aria-hidden /> {task.assignees.map(person => person.name).join(', ')}
            </span>
          )}
          {task.tags.map(tag => (
            <span
              key={tag}
              className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-foreground"
              dir="auto"
            >
              <Tag className="size-3 text-muted-foreground" aria-hidden /> {tag}
            </span>
          ))}
          {!!task.comments && (
            <span className={mark}>
              <MessageSquare className="size-3" aria-hidden /> {task.comments}
            </span>
          )}
          {!!task.attachments.length && (
            <span className={mark}>
              <Paperclip className="size-3" aria-hidden /> {task.attachments.length}
            </span>
          )}
          {task.done_at && !open && (
            <span>
              {task.state === 'done' ? 'Done' : 'Dropped'} {when(task.done_at)}
            </span>
          )}
        </div>
        {footer}
        {actions.command.error && <p className="mt-1 text-xs text-destructive">{actions.command.error}</p>}
      </div>
    </li>
  );
}

/** An open task's stage, changed right in its row. It is quiet until it is pointed at, so a table of them stays calm. */
export function StageSelect({
  task,
  settings,
  actions,
  className,
}: {
  task: Task;
  settings: TaskSettings | undefined;
  actions: TaskActions;
  className?: string;
}) {
  const stages = statusesOf(settings, task.project_id);
  const now = statusOf(settings, task.status, task.project_id);
  return (
    <span className={cn('relative -ml-2.5 inline-flex w-36 items-center stacked:w-auto', className)}>
      <Dot tone={now?.color} className="pointer-events-none absolute left-2.5 z-10" />
      <NativeSelect
        aria-label={`Status of “${task.title}”`}
        className="[&_select]:h-8 [&_select]:truncate [&_select]:border-transparent [&_select]:bg-transparent [&_select]:py-1 [&_select]:pr-8 [&_select]:pl-6 [&_select]:shadow-none hover:[&_select]:border-input stacked:[&_select]:field-sizing-content stacked:[&_select]:h-7 stacked:[&_select]:pr-6 stacked:[&_select]:text-xs stacked:[&_svg]:right-1.5"
        value={task.status}
        disabled={actions.command.busy}
        onChange={event => {
          const stage = stages.find(item => item.id === event.target.value);
          if (stage) void actions.change({status: stage.id}, `Moved to ${stage.name}.`);
        }}
      >
        {/* A stage its list no longer names still shows, so the row never claims another one. */}
        {!stages.some(item => item.id === task.status) && (
          <NativeSelectOption value={task.status}>{now?.name ?? task.status}</NativeSelectOption>
        )}
        {stages.map(item => (
          <NativeSelectOption key={item.id} value={item.id}>
            {item.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </span>
  );
}

/** A task's stage while it is open; after that, when it was finished. */
export function StageCell(props: {task: Task; settings: TaskSettings | undefined; actions: TaskActions}) {
  const {task} = props;
  if (task.state === 'open' && !task.deleted_at && !task.archived_at) return <StageSelect {...props} />;
  const status = statusOf(props.settings, task.status, task.project_id);
  return (
    <span className="text-muted-foreground">
      {task.state === 'open' ? status?.name : task.state === 'done' ? 'Done' : 'Dropped'}
      {task.done_at && task.state !== 'open' ? ' ' + when(task.done_at) : ''}
    </span>
  );
}

export function PriorityCell({task, settings}: {task: Task; settings: TaskSettings | undefined}) {
  const priority = priorityOf(settings, task.priority);
  if (!task.priority || !priority) return null;
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <Dot tone={priority.color} /> <span className="truncate">{priority.name}</span>
    </span>
  );
}

/** When it is due, in red once that has passed; until then, when it starts if that is still ahead. */
export function DueCell({task, today}: {task: Task; today: string}) {
  if (task.state !== 'open') return null;
  const start = task.start_on && task.start_on > today ? task.start_on : null;
  const starts = start && `Starts ${day(start)}${task.start_time ? ', ' + task.start_time : ''}`;
  if (!task.due_on) return starts && <span className="text-muted-foreground">{starts}</span>;
  const overdue = task.due_on < today;
  return (
    <span
      title={starts || undefined}
      className={cn(overdue ? 'text-destructive' : task.due_on === today && 'text-warning')}
    >
      {/* On a phone its red says it. */}
      {overdue ? (
        <span className="stacked:sr-only">Overdue · </span>
      ) : (
        task.due_on !== today && <CellName>Due</CellName>
      )}
      {task.due_on === today ? 'Today' : day(task.due_on)}
      {task.due_time ? ', ' + task.due_time : ''}
    </span>
  );
}

/**
 * A task's name on one line with its notes after it, and small marks for what else is set on it (people, tags, repeat,
 * reminder, subtasks, comments, files). `aside` stands right after the name, such as the task it is part of.
 */
export function TaskWords({
  task,
  aside,
  error,
  onOpen,
}: {
  task: Task;
  aside?: React.ReactNode;
  /** What went wrong with the last change of this row. */
  error?: string;
  onOpen: () => void;
}) {
  const open = task.state === 'open';
  const pending = task.reminders.filter(item => item.state === 'pending');
  const blocked = task.blocked_by.filter(item => item.state === 'open');
  const people = [...task.assignees, ...task.people.filter(p => !task.assignees.some(a => a.name === p.name))];
  const mark = 'inline-flex shrink-0 items-center gap-1';
  return (
    <>
      <div className="flex min-w-0 items-center gap-x-2 overflow-hidden stacked:flex-wrap">
        <RowName
          onClick={onOpen}
          title={task.title}
          className={cn(
            'min-w-0 truncate text-sm font-normal stacked:line-clamp-3 stacked:whitespace-normal',
            !open && 'text-muted-foreground line-through',
          )}
        >
          {task.title}
        </RowName>
        {aside}
        {task.notes && (
          <span className="min-w-0 flex-[1_1000_0%] truncate text-sm text-muted-foreground stacked:hidden" dir="auto">
            {task.notes.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ')}
          </span>
        )}
        {/* The name keeps the most of the row. */}
        <span
          className={cn(
            'ml-auto flex shrink-0 items-center gap-2.5 overflow-hidden text-xs whitespace-nowrap text-muted-foreground empty:hidden stacked:ml-0 stacked:max-w-full stacked:flex-wrap',
            aside ? 'max-w-[25%]' : 'max-w-[40%]',
          )}
        >
          {!!blocked.length && open && (
            <StatusBadge
              tone="warn"
              className="shrink-0"
              title={'Waiting on ' + blocked.map(item => item.title).join(', ')}
            >
              Waiting on {blocked.length === 1 ? '1 task' : blocked.length + ' tasks'}
            </StatusBadge>
          )}
          {task.repeat && (
            <span className={mark} title={repeatText(task.repeat)}>
              <RepeatIcon className="size-3" aria-hidden />
              <span className="sr-only">{repeatText(task.repeat)}</span>
            </span>
          )}
          {!!pending.length && open && (
            <span className={mark} title={'Reminder ' + pending.map(item => when(item.at)).join(', ')}>
              <Bell className="size-3" aria-hidden />
              <span className="sr-only">Reminder {when(pending[0]!.at)}</span>
            </span>
          )}
          {!!task.subtasks.total && (
            <span className={mark} title="Subtasks done">
              <ListTree className="size-3" aria-hidden /> {task.subtasks.total - task.subtasks.open}/
              {task.subtasks.total}
            </span>
          )}
          {!!task.comments && (
            <span className={mark} title="Comments">
              <MessageSquare className="size-3" aria-hidden /> {task.comments}
            </span>
          )}
          {!!task.attachments.length && (
            <span className={mark} title="Files">
              <Paperclip className="size-3" aria-hidden /> {task.attachments.length}
            </span>
          )}
          {task.origin === 'chat' && (
            <span className={mark} title="Added in chat">
              <MessageCircle className="size-3" aria-hidden />
              <span className="sr-only">Added in chat</span>
            </span>
          )}
          {task.origin === 'app' && (
            <span className={mark} title="Added in the members’ app">
              <Smartphone className="size-3" aria-hidden />
              <span className="sr-only">Added in the members’ app</span>
            </span>
          )}
          {!!people.length && (
            <span className={mark} dir="auto" title={people.map(person => person.name).join(', ')}>
              {task.assignees.length ? (
                <UserCheck className="size-3" aria-hidden />
              ) : (
                <User className="size-3" aria-hidden />
              )}
              {people[0]!.name}
              {people.length > 1 ? ` +${people.length - 1}` : ''}
            </span>
          )}
          {task.tags.map(tag => (
            <span
              key={tag}
              title={tag}
              className="inline-flex min-w-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-foreground"
              dir="auto"
            >
              <Tag className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{tag}</span>
            </span>
          ))}
        </span>
      </div>
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
    </>
  );
}

/** The task a subtask is under, where the two do not stand together. Its name comes with the task itself. */
export function PartOf({parent, onOpen}: {parent: string; onOpen: (task: string) => void}) {
  const {data} = useResource<{title: string}>('/tasks/' + parent);
  if (!data) return null;
  return (
    <span className="flex max-w-[45%] min-w-0 shrink-0 items-baseline gap-1 text-xs whitespace-nowrap text-muted-foreground stacked:max-w-full">
      Part of
      <RowName onClick={() => onOpen(parent)} title={data.title} className="truncate font-normal hover:text-foreground">
        {data.title}
      </RowName>
    </span>
  );
}

/** One task as a row of a flat table, with where it belongs as its last column. */
export function TaskTableRow({
  task,
  settings,
  today,
  finished,
  place,
  onOpen,
}: {
  task: Task;
  settings: TaskSettings | undefined;
  today: string;
  /** A table of finished tasks has no priority and no due day. */
  finished: boolean;
  place: React.ReactNode;
  onOpen: (task: string) => void;
}) {
  const actions = useTaskActions(task);
  // Where the row stacks, all of it stands in line with the name, and a column with nothing in it is left out.
  const cell = 'py-1.5 align-middle text-sm whitespace-nowrap stacked:order-1 stacked:text-xs stacked:empty:hidden';
  return (
    <TableRow className="stacked:pl-[2.875rem]">
      <TableCell className="py-1.5 pr-0 stacked:-ml-[1.875rem] stacked:self-start stacked:pt-0.5">
        <TaskCheck task={task} actions={actions} />
      </TableCell>
      <TableCell
        className={cn(
          'py-1.5 stacked:min-w-0 stacked:flex-1',
          finished ? 'stacked:basis-1/2' : 'stacked:basis-[calc(100%-3rem)]',
        )}
      >
        <TaskWords
          task={task}
          aside={task.parent_id && <PartOf parent={task.parent_id} onOpen={onOpen} />}
          error={actions.command.error}
          onOpen={() => onOpen(task.id)}
        />
      </TableCell>
      <TableCell className={cn(cell, 'pl-2')}>
        <StageCell task={task} settings={settings} actions={actions} />
      </TableCell>
      {!finished && (
        <>
          <TableCell className={cell}>
            <PriorityCell task={task} settings={settings} />
          </TableCell>
          <TableCell className={cn(cell, 'leading-4 whitespace-normal')}>
            <DueCell task={task} today={today} />
          </TableCell>
        </>
      )}
      <TableCell className={cn(cell, 'leading-4 whitespace-normal stacked:w-full')}>{place}</TableCell>
      <TableCell className="py-1 pl-0 whitespace-nowrap">
        <div className="flex justify-end gap-1">
          <RowActions task={task} actions={actions} onOpen={() => onOpen(task.id)} />
        </div>
      </TableCell>
    </TableRow>
  );
}
