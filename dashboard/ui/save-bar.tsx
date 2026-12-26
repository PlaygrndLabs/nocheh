/**
 * Save and Discard for every unsaved edit, shown at the top right of the page
 * header while there is something to save. Saving also applies the settings.
 */
import {useEffect, useRef, useState} from 'react';
import {AlertTriangle, Loader2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useDraftSources} from '../lib/drafts';
import {formsOf} from '../lib/routes';
import {apiGet} from '../lib/api';
import {discardSettings, memoryRebuildModel, saveSettings, useSettings} from '../lib/settings';
import {settingLabel} from '../lib/setting-labels';
import {cn} from '../lib/utils';
import {useLeaveQuestion} from './leave';
import {useFeedback} from './overlay';

type SaveState = {
  visible: boolean;
  busy: boolean;
  failed: boolean;
  count: number;
  names: string[];
  text: string;
  detail: string;
  save: () => Promise<void>;
  discard: () => void;
};

/** What each apply step is called while it runs. */
const applySteps: Record<string, string> = {
  starting: 'Applying',
  restarting: 'Restarting services',
  rolling_back: 'Going back to the previous settings',
  memory: 'Refreshing memory',
  telegram: 'Updating Telegram',
};
/** Minutes and seconds since `started`, like 1:05. */
export function elapsed(started: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - started) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const otherState = {busy: false, error: ''};
const otherListeners = new Set<() => void>();
function setOther(next: typeof otherState) {
  Object.assign(otherState, next);
  otherListeners.forEach(listener => listener());
}

/** What is unsaved, saving or failed, and the actions for it. */
export function useSaveState(): SaveState {
  const settings = useSettings();
  const sources = useDraftSources();
  const [, rerender] = useState(0);
  useEffect(() => {
    const listener = () => rerender(n => n + 1);
    otherListeners.add(listener);
    return () => void otherListeners.delete(listener);
  }, []);
  const {dirty, phase, message, data, progress} = settings;
  // While applying, the elapsed time counts up so the page visibly keeps working.
  useEffect(() => {
    if (phase !== 'applying') return;
    const timer = setInterval(() => rerender(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  const pendingApply = data?.apply_state === 'pending';
  const names = [
    ...new Set([...Object.keys(settings.changes).map(settingLabel), ...sources.flatMap(source => source.labels)]),
  ];
  const count = dirty + sources.reduce((n, source) => n + source.labels.length, 0);
  const busy = settings.busy || otherState.busy;
  const failed = !busy && (phase === 'failed' || !!otherState.error);

  const {confirm} = useFeedback();
  const save = async () => {
    // A new memory search model can't read the vectors of the old one: long-term memory is rebuilt.
    const rebuildMemory = memoryRebuildModel();
    if (rebuildMemory && !(await confirmMemoryRebuild(confirm, rebuildMemory, data?.models?.embedding_locked ?? '')))
      return;
    setOther({busy: true, error: ''});
    for (const source of sources) {
      try {
        await source.save();
      } catch (error) {
        setOther({busy: false, error: (error as Error).message || 'Saving failed. Try again.'});
        return;
      }
    }
    setOther({busy: false, error: ''});
    if (dirty || phase === 'failed' || pendingApply) await saveSettings({rebuildMemory: !!rebuildMemory});
  };
  const discard = () => {
    sources.forEach(source => source.discard());
    discardSettings();
    setOther({busy: false, error: ''});
  };

  let text = '';
  let detail = '';
  if (phase === 'saving' || otherState.busy) text = 'Saving…';
  else if (phase === 'applying') {
    text = `${applySteps[progress?.step ?? ''] ?? applySteps.starting}… ${elapsed(progress?.started ?? Date.now())}`;
    detail =
      'Nocheh’s services are restarting with the saved settings. This can take a few minutes; replies pause meanwhile.';
  } else if (failed) {
    text = 'Couldn’t save';
    detail = otherState.error || message;
  } else if (count) {
    text = count === 1 ? '1 unsaved change' : `${count} unsaved changes`;
    detail = names.join(', ');
  } else if (pendingApply) {
    text = 'Saved, not in use yet';
    detail = 'Apply restarts Nocheh’s services with the saved settings.';
  }
  return {visible: !!text, busy, failed, count, names, text, detail, save, discard};
}

/** Asks before a memory search model change, with how many saved messages would be learned again. */
async function confirmMemoryRebuild(
  confirm: ReturnType<typeof useFeedback>['confirm'],
  model: string,
  current: string,
): Promise<boolean> {
  const estimate = await apiGet<{replace?: {saved_messages: number}}>('/memory/longterm/rebuild').catch(() => null);
  const saved = estimate?.replace?.saved_messages;
  return confirm({
    title: `Switch memory search to ${model}?`,
    body: (
      <div className="space-y-2">
        <p>
          Long-term memory is stored with {current || 'the current model'}, and {model} can’t search it. Saving replaces
          long-term memory with a new one that learns again from your saved messages
          {typeof saved === 'number' ? ` (up to ${saved.toLocaleString()})` : ''}.
        </p>
        <p>
          Your messages in the archive stay as they are. Until the rebuild finishes, replies remember less. Learning
          again costs money and counts toward this month’s memory limits.
        </p>
      </div>
    ),
    confirm: 'Switch and rebuild',
    danger: true,
  });
}

/** Always mounted: reports the outcome of a save and guards development reloads. */
export function SaveWatcher() {
  const state = useSaveState();
  const {toast} = useFeedback();
  const {busy, failed, count, detail} = state;
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) {
      if (failed) toast(detail ? `Couldn’t save: ${detail}` : 'Couldn’t save.', 'bad');
      else toast('Saved and applied.');
    }
    wasBusy.current = busy;
  }, [busy, failed]);
  useEffect(() => {
    // Development reloads the page when its code changes; it waits while edits are unsaved or saving.
    (window as any).__nochehUnsaved = count > 0 || busy;
    if (!count) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener('beforeunload', ask);
    return () => removeEventListener('beforeunload', ask);
  }, [count, busy]);
  useLeaveGuard();
  return null;
}

/**
 * Asks before a step to another page, chat or project that would drop a form's unsaved edits. A form keeps them only
 * while it is on the page (`.env` settings stay wherever the owner goes), and a link in the menu is one press away.
 */
function useLeaveGuard() {
  const sources = useDraftSources();
  useLeaveQuestion({
    unsaved: sources.length > 0,
    drops: hash => formsOf(hash) !== formsOf(location.hash),
    body: () => `Not saved yet: ${[...new Set(sources.flatMap(source => source.labels))].join(', ')}.`,
    // What did not save is given up with the edits, so the next page doesn't say it.
    onLeave: () => setOther({busy: false, error: ''}),
  });
}

/**
 * The controls themselves; the page header places them. On a page with
 * settings they always show, with Save turned off until there is something to
 * save, so the layout never moves.
 */
export function SaveControls({state, persistent}: {state: SaveState; persistent?: boolean}) {
  const {busy, failed, count, detail} = state;
  if (!state.visible && !persistent) return null;
  const text = state.text || 'No unsaved changes';
  const idle = !state.visible;

  return (
    <div
      role="region"
      aria-label="Save changes"
      className="flex min-w-0 items-center justify-end gap-2 max-sm:contents"
    >
      <span
        aria-live="polite"
        data-save-words={idle ? undefined : ''}
        title={detail || undefined}
        className={cn(
          'flex min-w-0 items-center gap-1.5 text-sm',
          // On a phone the words take a line of their own under the bar, and only when there is something to say.
          idle ? 'max-sm:sr-only' : 'max-sm:order-last max-sm:basis-full',
          failed ? 'text-destructive' : busy || idle ? 'text-muted-foreground' : 'text-foreground/80',
        )}
      >
        {busy ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" aria-hidden />
        ) : failed ? (
          <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
        ) : (
          !idle && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
        )}
        <span className="truncate">{text}</span>
        {detail && <span className="sr-only">: {detail}</span>}
      </span>
      <Button variant="outline" size="sm" disabled={busy || count === 0} onClick={state.discard}>
        Discard
      </Button>
      <Button size="sm" disabled={busy || idle} onClick={() => void state.save()}>
        {failed ? 'Try again' : count || idle || busy ? 'Save' : 'Apply now'}
      </Button>
    </div>
  );
}
