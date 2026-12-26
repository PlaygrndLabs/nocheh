/** Dragging a task to another place in its list, or to another stage (ADR-0525). */
import {useMemo, useRef, useState} from 'react';
import {apiPost} from '../../lib/api';
import {refreshResources, type Snapshot} from '../../lib/resource';
import {useFeedback} from '../../ui/overlay';
import {errorWords} from '../memory/shared';
import {statusOf, type Task, type TaskPage} from './model';

/** What a drag changes: the stage, and the task of its own list it now stands directly before, or else after. */
export type Put = {status?: string; before?: string; after?: string};

const none: Task[] = [];
/** A task beside it, or the task itself, was changed elsewhere since the page read the list. */
const stale = /conflict|invalid_task_order|task_not_found/;

type Move = Put & {id: string};
/** The list with a task where a move puts it: beside the task it names, or in its old place in another stage. */
function moved(tasks: Task[], {id, status, before, after}: Move): Task[] {
  const from = tasks.findIndex(item => item.id === id);
  if (from < 0) return tasks;
  const next = tasks.filter(item => item.id !== id);
  const beside = next.findIndex(item => item.id === (before ?? after));
  next.splice(beside < 0 ? from : beside + (before ? 0 : 1), 0, {...tasks[from]!, ...(status && {status})});
  return next;
}

/** The list as it was read before the first move, and the moves since that were saved or still wait for it. */
type Drawn = {path: string; tasks: Task[]; moves: Move[]; saved: number};
/**
 * The tasks a page read from `path`, as the owner puts them: a task stands in its new place at once. Moves are saved one
 * after another, as each goes by what the one before it left; then the page is read again, and shows what the server has.
 * A move the server refuses is taken back, and the others stay.
 */
export function useTaskOrder(path: string, list: Snapshot<TaskPage>) {
  const feedback = useFeedback();
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const read = list.data?.tasks ?? none;
  /** Shown until the list was read that was asked for after the last move was `saved`: an older one lacks that move. */
  const current = (held: Drawn | null) => (held?.path === path && (list.askedAt ?? 0) < held.saved ? held : null);
  const shown = current(drawn);
  const tasks = useMemo(() => (shown ? shown.moves.reduce(moved, shown.tasks) : read), [shown, read]);
  const saving = useRef(Promise.resolve());
  const last = useRef(0);
  /** Two moves of one task in a row: the second goes by the first one's answer. */
  const revisions = useRef(new Map<string, number>());

  const put = async (task: Task, {status, before, after}: Put) => {
    const place = before ? {before} : after ? {after} : null;
    const stage = status !== undefined && status !== task.status ? {status} : null;
    if (!place && !stage) return;
    const move: Move = {id: task.id, ...stage, ...place};
    setDrawn(held => {
      const {tasks, moves} = current(held) ?? {tasks: read, moves: []};
      return {path, tasks, moves: [...moves, move], saved: Infinity};
    });
    const redraw = (change: (held: Drawn) => Partial<Drawn>) =>
      setDrawn(held => (held?.path === path ? {...held, ...change(held)} : held));
    const turn = ++last.current;
    const save = async () => {
      try {
        const {id, revision} = await apiPost<Task>('/tasks/' + task.id, {
          operation_id: crypto.randomUUID(),
          expected_revision: Math.max(task.revision, revisions.current.get(task.id) ?? 0),
          ...stage,
          ...(place ? {place} : {}),
        });
        revisions.current.set(id, revision);
        // What is done to the task before the list is read again goes by this revision too.
        redraw(({tasks}) => ({tasks: tasks.map(item => (item.id === id ? {...item, revision} : item))}));
        if (stage)
          feedback.toast(
            `Moved to ${statusOf(list.data?.settings, stage.status, task.project_id)?.name ?? stage.status}.`,
          );
      } catch (error) {
        redraw(({moves}) => ({moves: moves.filter(item => item !== move)}));
        const changed = stale.test(String((error as Error)?.message));
        feedback.toast(changed ? 'This list changed in the meantime. Here is the latest.' : errorWords(error), 'bad');
      }
    };
    await (saving.current = saving.current.then(save));
    if (turn !== last.current) return;
    // Taken here, before the list is asked for: React may run the change below only after that.
    const saved = Date.now();
    redraw(() => ({saved}));
    await refreshResources();
  };
  return {tasks, put};
}
