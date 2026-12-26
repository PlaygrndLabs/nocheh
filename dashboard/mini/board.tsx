/**
 * The same open tasks as the list, as a board (ADR-0523): a card for each stage, in the order of the stages, so what is
 * under way stands together whatever list it is in. A line moves to another stage with one tap and a choice. The stages
 * are those of the dashboard's Tasks › Board.
 */
import * as React from 'react';
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {ChoiceChips} from '../ui/choice';
import {Details} from '../ui/details';
import {useFeedback} from '../ui/overlay';
import {SectionCard, Sheet} from '../ui/phone';
import {useCommand} from '../pages/memory/shared';
import {boardColumns, statusesOf, type Task, type TaskSettings, type TaskStatus} from '../pages/tasks/model';

export function PhoneBoard({
  tasks: all,
  archived,
  settings,
  scope,
  line,
}: {
  tasks: Task[];
  /** Whether a task's list is archived: with every list shown, those tasks are folded away at the end. */
  archived: (task: Task) => boolean;
  settings: TaskSettings;
  /** The list the page shows, or 'all': a project may have stages of its own (ADR-0392). */
  scope: string;
  line: (task: Task, column: TaskStatus | null, onMove: () => void) => React.ReactNode;
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const [moving, setMoving] = useState<string | null>(null);
  const {columns, columnOf} = boardColumns(settings, scope);
  const tasks = scope === 'all' ? all.filter(task => !archived(task)) : all;
  const kept = scope === 'all' ? all.filter(archived) : [];
  const moved = all.find(task => task.id === moving);
  const stages = moved ? statusesOf(settings, moved.project_id) : [];
  const save = async (body: Record<string, unknown>, said: string) => {
    if (!moved || !(await command.run('/tasks/' + moved.id, {expected_revision: moved.revision, ...body}))) return;
    feedback.toast(said);
    setMoving(null);
  };
  const lines = (some: Task[], column: TaskStatus | null) =>
    some.map(task =>
      line(task, column, () => {
        command.clear();
        setMoving(task.id);
      }),
    );
  return (
    <>
      {columns.map(column => {
        // A stage that is gone from the settings has no card of its own; its tasks stand in the first.
        const inside = tasks.filter(task => (columnOf(task) ?? columns[0]!.id) === column.id);
        return (
          !!inside.length && (
            <SectionCard
              key={column.id}
              title={column.name}
              label={column.name}
              tone={column.color}
              count={inside.length}
            >
              <ul>{lines(inside, column)}</ul>
            </SectionCard>
          )
        );
      })}
      {!!kept.length && (
        <Details className="px-1" summary={`Tasks of archived projects (${kept.length})`}>
          <SectionCard className="-mx-1">
            <ul>{lines(kept, null)}</ul>
          </SectionCard>
        </Details>
      )}
      <Sheet open={!!moved} onOpenChange={() => setMoving(null)} title={moved ? `Stage of “${moved.title}”` : 'Stage'}>
        {moved && (
          <div className="space-y-2">
            <ChoiceChips
              label="Stage"
              value={moved.status}
              disabled={command.busy}
              options={stages.map(stage => ({value: stage.id, label: stage.name, tone: stage.color}))}
              onChange={stage =>
                stage === moved.status
                  ? setMoving(null)
                  : void save({status: stage}, `Moved to ${stages.find(item => item.id === stage)?.name ?? stage}.`)
              }
            />
            {command.error && <p className="text-xs text-destructive">{command.error}</p>}
            {moved.tracks_topic && (
              <div className="pt-2">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={command.busy}
                  onClick={() =>
                    void save(
                      {tracks_topic: false},
                      `“${moved.title}” is no longer tracked. Its task stays in its list.`,
                    )
                  }
                >
                  Stop tracking
                </Button>
              </div>
            )}
          </div>
        )}
      </Sheet>
    </>
  );
}
