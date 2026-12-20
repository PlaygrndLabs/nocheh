/**
 * One task on the phone: its status as one tap, the few things changed most often, its comments and history, and
 * Mark done at the bottom. Everything else on a task is edited under "All fields", the dashboard's own task form.
 */
import * as React from 'react';
import {useState} from 'react';
import {
  Archive,
  ArrowLeft,
  ArchiveRestore,
  Ban,
  Flag,
  ListTree,
  MoreHorizontal,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {useResource} from '../lib/resource';
import {Markdown} from '../lib/markdown';
import {Badge, Button, Card, LoadError, LoadingRows, Notice} from '../ui/core';
import {useFeedback} from '../ui/overlay';
import {ChoiceChips, overlayControl, Sheet, ValueRow} from '../ui/phone';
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
  const [menu, setMenu] = useState(false);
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
  const act = (run: () => void) => () => {
    setMenu(false);
    run();
  };
  return (
    <Sheet
      open
      full
      onOpenChange={next => !next && onClose()}
      title={task?.title ?? 'Task'}
      header={
        <div className="flex items-center justify-between gap-2 px-1.5 pt-1">
          {/* "Close" read as closing the task itself, so the way back to the list is an arrow. */}
          <Button variant="ghost" size="icon" className="size-11" aria-label="Back" onClick={onClose}>
            <ArrowLeft aria-hidden />
          </Button>
          <span className="min-w-0 truncate text-[13px] text-muted" dir="auto">
            {where}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="More actions"
            disabled={!task}
            onClick={() => setMenu(true)}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        </div>
      }
      footer={
        task &&
        !trashed && (
          <>
            <Button className="h-12 flex-1 text-[15px]" onClick={onEdit}>
              <SlidersHorizontal aria-hidden /> All fields
            </Button>
            {open ? (
              <Button
                variant="primary"
                className="h-12 flex-1 text-[15px]"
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
              </Button>
            ) : (
              <Button
                className="h-12 flex-1 text-[15px]"
                busy={command.busy}
                onClick={() => void change({state: 'open'}, 'Task reopened.')}
              >
                <RotateCcw aria-hidden /> Reopen
              </Button>
            )}
          </>
        )
      }
    >
      {detail.error && !task ? (
        <LoadError what="this task" />
      ) : !task ? (
        <LoadingRows rows={6} />
      ) : (
        <div className="space-y-4 pt-1">
          <h1 className="px-1.5 text-[22px] leading-tight font-bold tracking-tight break-words" dir="auto">
            {task.title}
          </h1>
          {(trashed || task.archived_at) && (
            <Notice
              tone="info"
              title={trashed ? 'In the trash' : 'Archived'}
              action={
                <Button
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
            <section className="space-y-1.5">
              <h2 className="px-1.5 text-[13px] font-semibold text-muted">Status</h2>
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
            </section>
          )}
          <Card>
            <ul className="divide-y divide-line">
              {!!waiting.length && (
                <ValueRow label="Waits on" onOpen={onEdit}>
                  {waiting.map(item => (
                    <Badge key={item.id} tone="warn">
                      <span dir="auto">{item.title}</span>
                    </Badge>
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
                      className="mr-1 size-10 text-muted"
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
                  <span className="font-normal text-muted">None</span>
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
                  <Badge tone={priority.color}>
                    <Flag className="size-3" aria-hidden /> {priority.name}
                  </Badge>
                ) : (
                  <span className="font-normal text-muted">{priority?.name ?? 'None'}</span>
                )}
              </ValueRow>
              {!!task.tags.length && (
                <ValueRow label="Tags" onOpen={onEdit}>
                  {task.tags.map(tag => (
                    <Badge key={tag}>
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
          </Card>
          {task.notes && (
            <Card className="px-3.5 py-3">
              <Markdown text={task.notes} />
            </Card>
          )}
          {!!task.subtasks.length && (
            <Card>
              <h2 className="flex items-center gap-2 px-3.5 pt-3 text-[13px] font-semibold">
                <ListTree className="size-4 text-muted" aria-hidden /> Under this task
              </h2>
              <ul className="divide-y divide-line px-3.5 pb-1">
                {task.subtasks.map(item => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="flex min-h-11 w-full items-center text-left text-sm"
                      onClick={() => onOpen(item.id)}
                    >
                      <span className={item.state === 'open' ? '' : 'text-muted line-through'} dir="auto">
                        {item.title}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card className="px-3.5 py-3">
            <Comments task={task} readOnly={trashed} />
          </Card>
          {task.code && (
            <Card className="px-3.5 pb-3 [&>section]:border-t-0 [&>section]:pt-3">
              <TaskBranches task={task} readOnly={trashed} />
            </Card>
          )}
          <Card className="px-3.5 py-3">
            <History task={task} settings={settings} openMessage={false} />
          </Card>
        </div>
      )}
      {task && (
        <Sheet open={menu} onOpenChange={setMenu} title="This task">
          <div className="space-y-1">
            {trashed ? (
              <>
                <MenuRow icon={RotateCcw} onClick={act(() => void change({trashed: false}, 'Task restored.'))}>
                  Restore
                </MenuRow>
                <MenuRow icon={Trash2} danger onClick={act(() => void remove())}>
                  Delete for good
                </MenuRow>
              </>
            ) : (
              <>
                <MenuRow icon={SlidersHorizontal} onClick={act(onEdit)}>
                  All fields
                </MenuRow>
                {open && (
                  <MenuRow icon={Ban} onClick={act(() => void change({state: 'dropped'}, 'Task dropped.', onClose))}>
                    Drop it
                  </MenuRow>
                )}
                <MenuRow
                  icon={task.archived_at ? ArchiveRestore : Archive}
                  onClick={act(
                    () =>
                      void change(
                        {archived: !task.archived_at},
                        task.archived_at ? 'Task back in its list.' : 'Task archived.',
                        task.archived_at ? undefined : onClose,
                      ),
                  )}
                >
                  {task.archived_at ? 'Unarchive' : 'Archive'}
                </MenuRow>
                <MenuRow
                  icon={Trash2}
                  danger
                  onClick={act(() => void change({trashed: true}, 'Task moved to the trash.', onClose))}
                >
                  Move to trash
                </MenuRow>
              </>
            )}
          </div>
        </Sheet>
      )}
    </Sheet>
  );
}

function MenuRow({
  icon: Icon,
  danger,
  onClick,
  children,
}: {
  icon: React.ComponentType<{className?: string}>;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={
        'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-medium hover:bg-subtle ' +
        (danger ? 'text-bad' : '')
      }
    >
      <Icon className="size-[18px] shrink-0" aria-hidden />
      {children}
    </button>
  );
}
