/**
 * One task on the phone: its status as one tap, the few things changed most often, its comments and history, and
 * Mark done at the bottom. Everything else on a task is edited under "All fields", the dashboard's own task form.
 */
import * as React from 'react';
import {
  Archive,
  ArrowLeft,
  ArchiveRestore,
  Ban,
  ChevronRight,
  Flag,
  MoreHorizontal,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Skeleton} from '@/components/ui/skeleton';
import {cn} from '../lib/utils';
import {useResource} from '../lib/resource';
import {Markdown} from '../lib/markdown';
import {Action} from '../ui/action';
import {ChoiceChips} from '../ui/choice';
import {useFeedback} from '../ui/overlay';
import {overlayControl, SectionCard, Sheet, ValueRow} from '../ui/phone';
import {LoadError, Notice} from '../ui/states';
import {StatusBadge} from '../ui/status';
import {useCommand} from '../pages/memory/shared';
import {Comments, History} from '../pages/tasks/drawer';
import {TaskBranches} from '../pages/tasks/code';
import {
  day,
  priorityOf,
  repeatText,
  scopeName,
  statusesOf,
  type Detail,
  type Scope,
  type TaskSettings,
} from '../pages/tasks/model';

export function PhoneTask({
  id,
  scopes,
  settings,
  groupName,
  onOpen,
  onEdit,
  onClose,
}: {
  id: string;
  scopes: Scope[];
  settings: TaskSettings | undefined;
  groupName: (space: string) => string;
  /** Opens another task, such as one under this one. */
  onOpen: (id: string) => void;
  /** Opens the form with every field. */
  onEdit: () => void;
  onClose: () => void;
}) {
  const detail = useResource<Detail>('/tasks/' + id);
  const task = detail.data;
  const command = useCommand();
  const feedback = useFeedback();
  /** One change, saved at once; `then` runs after it is saved. */
  const change = async (body: Record<string, unknown>, done: string, then?: () => void) => {
    if (!task) return;
    if (await command.run('/tasks/' + task.id, {expected_revision: task.revision, ...body})) {
      feedback.toast(done);
      then?.();
    }
  };
  const remove = async () => {
    if (!task) return;
    const ok = await feedback.confirm({
      title: 'Delete this task for good?',
      body: 'It and everything under it are deleted and can’t be brought back.',
      confirm: 'Delete for good',
      danger: true,
    });
    if (ok && (await command.run('/tasks/' + task.id + '/delete', {}))) {
      feedback.toast('Task deleted.');
      onClose();
    }
  };
  const trashed = !!task?.deleted_at;
  const open = task?.state === 'open';
  const waiting = task?.blocked_by.filter(item => item.state === 'open') ?? [];
  const priority = task ? priorityOf(settings, task.priority) : undefined;
  // A project with its own stages offers those (ADR-0392).
  const statuses = statusesOf(settings, task?.project_id).filter(
    status => status.category !== 'cancelled' || status.id === task?.status,
  );
  const where =
    task &&
    [
      scopeName(scopes.find(row => row.id === (task.project_id ?? 'personal'))),
      task.group_id && groupName(task.group_id),
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <Sheet
      open
      full
      onOpenChange={next => !next && onClose()}
      title={task?.title ?? 'Task'}
      header={
        <div className="flex items-center justify-between gap-2 px-1.5 pt-1.5">
          {/* "Close" read as closing the task itself, so the way back to the list is an arrow. */}
          <Button variant="ghost" size="icon-lg" aria-label="Back" onClick={onClose}>
            <ArrowLeft aria-hidden />
          </Button>
          <span className="min-w-0 truncate text-sm text-muted-foreground" dir="auto">
            {where}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-lg" aria-label="More actions" disabled={!task}>
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            {task && (
              <DropdownMenuContent align="end" className="min-w-48">
                {trashed ? (
                  <>
                    <MenuRow icon={RotateCcw} onSelect={() => void change({trashed: false}, 'Task restored.')}>
                      Restore
                    </MenuRow>
                    <DropdownMenuSeparator />
                    <MenuRow icon={Trash2} danger onSelect={() => void remove()}>
                      Delete for good
                    </MenuRow>
                  </>
                ) : (
                  <>
                    <MenuRow icon={SlidersHorizontal} onSelect={onEdit}>
                      All fields
                    </MenuRow>
                    {open && (
                      <MenuRow icon={Ban} onSelect={() => void change({state: 'dropped'}, 'Task dropped.', onClose)}>
                        Drop it
                      </MenuRow>
                    )}
                    <MenuRow
                      icon={task.archived_at ? ArchiveRestore : Archive}
                      onSelect={() =>
                        void change(
                          {archived: !task.archived_at},
                          task.archived_at ? 'Task back in its list.' : 'Task archived.',
                          task.archived_at ? undefined : onClose,
                        )
                      }
                    >
                      {task.archived_at ? 'Unarchive' : 'Archive'}
                    </MenuRow>
                    <DropdownMenuSeparator />
                    <MenuRow
                      icon={Trash2}
                      danger
                      onSelect={() => void change({trashed: true}, 'Task moved to the trash.', onClose)}
                    >
                      Move to trash
                    </MenuRow>
                  </>
                )}
              </DropdownMenuContent>
            )}
          </DropdownMenu>
        </div>
      }
      footer={
        task &&
        !trashed && (
          <>
            <Button variant="outline" size="lg" className="flex-1" onClick={onEdit}>
              <SlidersHorizontal aria-hidden /> All fields
            </Button>
            {open ? (
              <Action
                size="lg"
                className="flex-1"
                busy={command.busy}
                onClick={() =>
                  void change(
                    {state: 'done'},
                    task.repeat ? 'Task done. The next one is on your list.' : 'Task done.',
                    onClose,
                  )
                }
              >
                Mark done
              </Action>
            ) : (
              <Action
                variant="outline"
                size="lg"
                className="flex-1"
                busy={command.busy}
                onClick={() => void change({state: 'open'}, 'Task reopened.')}
              >
                <RotateCcw aria-hidden /> Reopen
              </Action>
            )}
          </>
        )
      }
    >
      {detail.error && !task ? (
        <LoadError what="this task" />
      ) : !task ? (
        <div className="space-y-4 pt-2">
          <Skeleton className="h-7 w-3/4" />
          <Skeleton className="h-60 w-full rounded-xl" />
        </div>
      ) : (
        <div className="space-y-4 pt-1">
          <h1 className="text-xl leading-snug font-semibold tracking-tight break-words" dir="auto">
            {task.title}
          </h1>
          {(trashed || task.archived_at) && (
            <Notice
              tone="info"
              title={trashed ? 'In the trash' : 'Archived'}
              action={
                <Button
                  variant="outline"
                  size="sm"
                  disabled={command.busy}
                  onClick={() =>
                    void change(
                      trashed ? {trashed: false} : {archived: false},
                      trashed ? 'Task restored.' : 'Task back in its list.',
                    )
                  }
                >
                  {trashed ? <RotateCcw aria-hidden /> : <ArchiveRestore aria-hidden />}
                  {trashed ? 'Restore' : 'Unarchive'}
                </Button>
              }
            />
          )}
          {command.error && <Notice tone="bad">{command.error}</Notice>}
          {!trashed && !!statuses.length && (
            <ChoiceChips
              label="Status"
              value={task.status}
              disabled={command.busy}
              options={statuses.map(status => ({value: status.id, label: status.name, tone: status.color}))}
              onChange={status =>
                status !== task.status &&
                void change({status}, `Moved to ${statuses.find(item => item.id === status)?.name ?? status}.`)
              }
            />
          )}
          <SectionCard>
            <ul>
              {!!waiting.length && (
                <ValueRow label="Waits on" onOpen={onEdit}>
                  {waiting.map(item => (
                    <StatusBadge key={item.id} tone="warn">
                      <span dir="auto">{item.title}</span>
                    </StatusBadge>
                  ))}
                </ValueRow>
              )}
              {!!task.assignees.length && (
                <ValueRow label="Assigned" onOpen={onEdit}>
                  {task.assignees.map(person => person.name).join(', ')}
                </ValueRow>
              )}
              <ValueRow
                label="Due"
                control={
                  !trashed && (
                    <input
                      type="date"
                      aria-label="Due"
                      className={overlayControl}
                      value={task.due_on ?? ''}
                      disabled={command.busy}
                      onClick={event => event.currentTarget.showPicker?.()}
                      onChange={event =>
                        void change(
                          {due_on: event.target.value || null},
                          event.target.value ? `Due ${day(event.target.value)}.` : 'Due day removed.',
                        )
                      }
                    />
                  )
                }
                after={
                  task.due_on &&
                  !trashed && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="mr-1.5 text-muted-foreground"
                      aria-label="Remove the due day"
                      disabled={command.busy}
                      onClick={() => void change({due_on: null}, 'Due day removed.')}
                    >
                      <X aria-hidden />
                    </Button>
                  )
                }
              >
                {task.due_on ? (
                  <>
                    {day(task.due_on)}
                    {task.due_time ? ', ' + task.due_time : ''}
                  </>
                ) : (
                  <span className="font-normal text-muted-foreground">None</span>
                )}
              </ValueRow>
              <ValueRow
                label="Priority"
                control={
                  !trashed &&
                  settings && (
                    <select
                      aria-label="Priority"
                      className={overlayControl}
                      value={String(task.priority)}
                      disabled={command.busy}
                      onChange={event => void change({priority: Number(event.target.value)}, 'Priority changed.')}
                    >
                      {settings.priorities.map(item => (
                        <option key={item.level} value={item.level}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  )
                }
              >
                {task.priority && priority ? (
                  <StatusBadge tone={priority.color}>
                    <Flag className="size-3" aria-hidden /> {priority.name}
                  </StatusBadge>
                ) : (
                  <span className="font-normal text-muted-foreground">{priority?.name ?? 'None'}</span>
                )}
              </ValueRow>
              {!!task.tags.length && (
                <ValueRow label="Tags" onOpen={onEdit}>
                  {task.tags.map(tag => (
                    <Badge variant="secondary" key={tag}>
                      <span dir="auto">{tag}</span>
                    </Badge>
                  ))}
                </ValueRow>
              )}
              {task.repeat && (
                <ValueRow label="Repeats" onOpen={onEdit}>
                  {repeatText(task.repeat)}
                </ValueRow>
              )}
            </ul>
          </SectionCard>
          {task.notes && (
            <Part>
              <Markdown text={task.notes} />
            </Part>
          )}
          {!!task.subtasks.length && (
            <SectionCard title="Under this task" count={task.subtasks.length}>
              <ul>
                {task.subtasks.map(item => (
                  <li key={item.id} className="border-b last:border-b-0">
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-start text-sm outline-none focus-visible:bg-accent"
                      onClick={() => onOpen(item.id)}
                    >
                      <span
                        className={cn(
                          'min-w-0 flex-1 break-words',
                          item.state !== 'open' && 'text-muted-foreground line-through',
                        )}
                        dir="auto"
                      >
                        {item.title}
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </SectionCard>
          )}
          <Part>
            <Comments task={task} readOnly={trashed} />
          </Part>
          {task.code && (
            <Part>
              <TaskBranches task={task} readOnly={trashed} />
            </Part>
          )}
          <Part>
            <History task={task} settings={settings} openMessage={false} />
          </Part>
        </div>
      )}
    </Sheet>
  );
}

/** One more part of the task in its own card. The dashboard's form draws a line above each; a card needs none. */
function Part({children}: {children: React.ReactNode}) {
  return <SectionCard className="px-4 py-3.5 [&>section]:border-t-0 [&>section]:pt-0">{children}</SectionCard>;
}

function MenuRow({
  icon: Icon,
  danger,
  onSelect,
  children,
}: {
  icon: React.ComponentType<{className?: string}>;
  danger?: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <DropdownMenuItem className="min-h-10 gap-3" variant={danger ? 'destructive' : 'default'} onSelect={onSelect}>
      <Icon aria-hidden />
      {children}
    </DropdownMenuItem>
  );
}
