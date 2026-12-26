/** One task as a line of the phone's Tasks page: what is set on it in a few words, its priority and its due day. */
import * as React from 'react';
import {Flag} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {cn} from '../lib/utils';
import {TaskLine} from '../ui/phone';
import {Dot, toneText} from '../ui/status';
import {when} from '../pages/memory/shared';
import {day, priorityOf, statusesOf, statusOf, type Task, type TaskPage, type TaskStatus} from '../pages/tasks/model';
import {RowActions, useTaskActions} from '../pages/tasks/row';

export function Line({
  task,
  page,
  place,
  part,
  column,
  onMove,
  onOpen,
}: {
  task: Task;
  page: TaskPage;
  /** Where it is, below what the page shows, and whether it tracks that topic. */
  place: string;
  /** What it is part of, where a subtask is listed without that task. */
  part?: React.ReactNode;
  /** The stage it stands under on the board; null where no stage stands over it. */
  column?: TaskStatus | null;
  /** On the board a line moves to another stage; in a list it is ticked. */
  onMove?: () => void;
  onOpen: () => void;
}) {
  const actions = useTaskActions(task);
  const open = task.state === 'open';
  const kept = !!task.deleted_at || !!task.archived_at || task.state === 'dropped';
  const today = page.today;
  const waiting = task.blocked_by.filter(item => item.state === 'open');
  const priority = priorityOf(page.settings, task.priority);
  const overdue = open && !!task.due_on && task.due_on < today;
  const own = open ? statusOf(page.settings, task.status, task.project_id) : undefined;
  // Where it stands, unless its heading says so, or, in a list, it only waits to be started. A project's own stage may
  // have the id of one of yours under another name (ADR-0392).
  const said =
    column === undefined
      ? own?.id === statusesOf(page.settings, task.project_id)[0]?.id
      : own?.id === column?.id && own?.name === column?.name;
  const stage = said ? undefined : own;
  const details = [
    task.assignees.map(person => person.name).join(', '),
    // A subtask is where the task it is part of is.
    !part && place,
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
  const words = [
    stage && (
      <span className="text-foreground">
        <Dot tone={stage.color} className="mr-1.5 size-1.5 align-middle" />
        {stage.name}
      </span>
    ),
    // At the end of the line a due day would take the room of the title.
    open && task.due_on && (
      <span className={overdue ? 'text-destructive' : task.due_on === today ? 'text-warning' : undefined}>
        {overdue && 'Overdue · '}
        {task.due_on === today ? 'Today' : day(task.due_on)}
      </span>
    ),
    part && <>part of {part}</>,
    details.length > 0 && details.join(' · '),
  ].filter(Boolean);
  return (
    <TaskLine
      title={task.title}
      meta={
        <>
          {words.map((word, index) => (
            <React.Fragment key={index}>
              {index > 0 && ' · '}
              {word}
            </React.Fragment>
          ))}
          {actions.command.error && <span className="text-destructive"> {actions.command.error}</span>}
        </>
      }
      done={task.state === 'done'}
      faded={!open}
      {...(kept || onMove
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
        open &&
        !!task.priority &&
        priority && <Flag className={cn('size-4 shrink-0', toneText[priority.color])} aria-label={priority.name} />
      }
      actions={
        onMove ? (
          <Button
            variant="outline"
            size="sm"
            className="h-9 rounded-full px-3.5 font-normal"
            aria-label={`Move “${task.title}” to another stage`}
            onClick={onMove}
          >
            Move
          </Button>
        ) : (
          kept && <RowActions task={task} actions={actions} onOpen={onOpen} />
        )
      }
      onOpen={onOpen}
    />
  );
}
