/**
 * Closing old work at once (ADR-0497): the open tasks of a project, or of every project, that nobody mentioned for a
 * while move to Dropped. The window counts them first, and takes the last such closing back.
 */
import {useState} from 'react';
import {History} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {useResource} from '../../lib/resource';
import {Action} from '../../ui/action';
import {FormField} from '../../ui/form';
import {Dialog, useFeedback} from '../../ui/overlay';
import {LoadError, Notice} from '../../ui/states';
import {useCommand, when} from '../memory/shared';

type OldWork = {tasks: number; left: number; last: {closing: string; at: string; tasks: number} | null};
const counted = (tasks: number) => `${tasks} ${tasks === 1 ? 'task' : 'tasks'}`;

export function CloseOld({scope}: {scope: string}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <History aria-hidden /> Close old tasks
      </Button>
      {open && <CloseOldDialog scope={scope} onClose={() => setOpen(false)} />}
    </>
  );
}

function CloseOldDialog({scope, onClose}: {scope: string; onClose: () => void}) {
  const command = useCommand();
  const feedback = useFeedback();
  const [value, setValue] = useState('60');
  const days = /^\d{1,4}$/.test(value.trim()) ? Number(value.trim()) : 0;
  const valid = days >= 1 && days <= 3650;
  const {data, error} = useResource<OldWork>(
    valid ? `/tasks/close-old?scope=${encodeURIComponent(scope)}&days=${days}` : null,
  );
  const last = data?.last;
  const close = async () => {
    const result = await command.run<{closed: number}>('/tasks/close-old', {scope, days});
    if (!result) return;
    feedback.toast(`${counted(result.closed)} closed. “Close old tasks” can open them again.`);
    onClose();
  };
  const reopen = async (closing: string) => {
    const result = await command.run<{reopened: number; changed: number}>('/tasks/close-old/undo', {closing});
    if (!result) return;
    const {reopened, changed} = result;
    feedback.toast(
      `${counted(reopened)} open again.` + (changed ? ` ${counted(changed)} changed since and stayed closed.` : ''),
    );
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={next => !next && onClose()}
      title="Close old tasks"
      description="Open tasks that nobody mentioned for a while move to Dropped, all at once. Each one keeps its history, and you can take it back."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Action busy={command.busy} disabled={!data?.tasks} onClick={() => void close()}>
            {data?.tasks ? `Close ${counted(data.tasks)}` : 'Close'}
          </Action>
        </>
      }
    >
      <div className="space-y-4">
        <FormField
          label="Days without a mention"
          htmlFor="old-days"
          className="w-60"
          error={valid ? undefined : 'Enter a number of days from 1 to 3650.'}
        >
          <Input
            id="old-days"
            type="number"
            min={1}
            max={3650}
            value={value}
            onChange={event => setValue(event.target.value)}
          />
        </FormField>
        {error ? (
          <LoadError what="tasks" />
        ) : (
          <p className="text-sm" role="status">
            {!valid
              ? ''
              : !data
                ? 'Counting…'
                : data.tasks
                  ? `${data.tasks} of ${counted(data.tasks + data.left)} would close. ${data.left} would stay open.`
                  : 'No open task is that old.'}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Tasks with a day ahead, a repeat or a reminder stay open, and so does everything that a newer task is part of
          or waits for.
        </p>
        {last && (
          <Notice
            action={
              <Action variant="outline" size="sm" busy={command.busy} onClick={() => void reopen(last.closing)}>
                Open them again
              </Action>
            }
          >
            You closed {counted(last.tasks)} this way on {when(last.at)}.
          </Notice>
        )}
        {command.error && <Notice tone="bad">{command.error}</Notice>}
      </div>
    </Dialog>
  );
}
