/** What a tap on a task's handle offers, for who would rather not drag: another stage, and the ends of its list. */
import * as React from 'react';
import {ArrowDownToLine, ArrowUpToLine} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {ChoiceChips} from '../ui/choice';
import {Sheet} from '../ui/phone';
import {statusesOf, type Task, type TaskSettings} from '../pages/tasks/model';
import type {Put} from '../pages/tasks/order';
import {useTaskActions} from '../pages/tasks/row';

type Props = {
  settings: TaskSettings;
  put: (task: Task, change: Put) => void;
  /** Moves its line by so many places in the list it stands in. */
  step: (id: string, by: number) => void;
  onClose: () => void;
};

export function MoveSheet({task, onClose, ...rest}: Props & {task: Task | undefined}) {
  return (
    <Sheet open={!!task} onOpenChange={onClose} title={task ? `Move “${task.title}”` : 'Move'}>
      {task && <Ways key={task.id} task={task} onClose={onClose} {...rest} />}
    </Sheet>
  );
}

function Ways({task, settings, put, step, onClose}: Props & {task: Task}) {
  const actions = useTaskActions(task);
  const end = (by: number) => {
    onClose();
    step(task.id, by);
  };
  return (
    <div className="space-y-4">
      <Part name="Stage">
        <ChoiceChips
          label="Stage"
          value={task.status}
          options={statusesOf(settings, task.project_id).map(stage => ({
            value: stage.id,
            label: stage.name,
            tone: stage.color,
          }))}
          onChange={status => {
            onClose();
            put(task, {status});
          }}
        />
      </Part>
      <Part name="Order">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => end(-Infinity)}>
            <ArrowUpToLine aria-hidden /> To the top
          </Button>
          <Button variant="outline" onClick={() => end(Infinity)}>
            <ArrowDownToLine aria-hidden /> To the bottom
          </Button>
        </div>
      </Part>
      {task.tracks_topic && (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2.5"
          disabled={actions.command.busy}
          onClick={() =>
            void actions
              .change({tracks_topic: false}, `“${task.title}” is no longer tracked. Its task stays in its list.`)
              .then(saved => saved && onClose())
          }
        >
          Stop tracking
        </Button>
      )}
      {actions.command.error && <p className="text-xs text-destructive">{actions.command.error}</p>}
    </div>
  );
}

function Part({name, children}: {name: string; children: React.ReactNode}) {
  return (
    <div className="space-y-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">{name}</h3>
      {children}
    </div>
  );
}
