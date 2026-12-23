/** Mark as seen: a failed or uncertain task stops counting on Health once the owner has looked at it (ADR-0388).
 *  The task and its history stay; a new failure counts again. */
import {useState} from 'react';
import {Eye} from 'lucide-react';
import {apiPost} from '../../lib/api';
import {refreshResources} from '../../lib/resource';
import {Action} from '../../ui/action';
import {useFeedback} from '../../ui/overlay';

type Target = {id: string} | {state: 'failed' | 'ambiguous' | 'learning'; count: number};

export function MarkSeen({
  target,
  size = 'sm',
  label = 'Mark as seen',
}: {
  target: Target;
  size?: 'sm' | 'default';
  label?: string;
}) {
  const {toast, confirm} = useFeedback();
  const [busy, setBusy] = useState(false);
  const many = 'state' in target;
  const mark = async () => {
    if (
      many &&
      !(await confirm({
        title: `Mark ${target.count === 1 ? 'this task' : `these ${target.count} tasks`} as seen?`,
        body: `They stay in ${target.state === 'learning' ? 'Memory' : 'Background work'} but stop counting on Health. A new failure still shows.`,
        confirm: 'Mark as seen',
      }))
    )
      return;
    setBusy(true);
    try {
      const {marked} = await apiPost<{marked: number}>(
        '/workflows/seen',
        many ? {state: target.state} : {id: target.id},
      );
      toast(marked === 1 ? 'Marked as seen' : `${marked} tasks marked as seen`);
    } catch {
      toast('That didn’t work. Check its latest state and try again.', 'bad');
    } finally {
      setBusy(false);
      void refreshResources();
    }
  };
  return (
    <Action
      variant="outline"
      size={size}
      busy={busy}
      onClick={event => {
        event.stopPropagation();
        void mark();
      }}
    >
      <Eye aria-hidden />
      {label}
    </Action>
  );
}
