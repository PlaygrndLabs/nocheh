/** Dragging a task to another place in its list, or to another stage (ADR-0525). */
import {useRef, useState} from 'react';
import {apiPost} from '../../lib/api';
import {refreshResources} from '../../lib/resource';
import {useFeedback} from '../../ui/overlay';
import {errorWords} from '../memory/shared';
import {statusOf, type Task, type TaskPage} from './model';

/** What a drag changes: the stage, and the task of its own list it now stands directly before, or else after. */
export type Put = {status?: string; before?: string; after?: string};

const none: Task[] = [];
/** A task beside it, or the task itself, was changed elsewhere since the page read the list. */
const stale = /conflict|invalid_task_order|task_not_found/;
/**
 * The tasks a page read from `path`, as the owner puts them: a task stands in its new place at once. Moves are saved one
 * after another, as each goes by what the one before it left; then the page is read again, and shows what the server has.
 */
export function useTaskOrder(path: string, page: TaskPage | null) {
  const tasks = page?.tasks ?? none;
  const feedback = useFeedback();
  /** Drawn until the page is read again after the last move. */
  const [drawn, setDrawn] = useState<{path: string; tasks: Task[]} | null>(null);
  const shown = drawn?.path === path ? drawn.tasks : tasks;
  const now = useRef(shown);
  now.current = shown;
  const saving = useRef(Promise.resolve());
  const waiting = useRef(0);
  /** Two moves of one task in a row: the second goes by the first one's answer. */
  const revisions = useRef(new Map<string, number>());

  const put = async (task: Task, {status, before, after}: Put) => {
    const place = before ? {before} : after ? {after} : null;
    const moves = status !== undefined && status !== task.status;
    if (!place && !moves) return;
    const next = now.current.filter(item => item.id !== task.id);
    const beside = place ? next.findIndex(item => item.id === (before ?? after)) : -1;
    const at = beside < 0 ? now.current.findIndex(item => item.id === task.id) : beside + (before ? 0 : 1);
    next.splice(at, 0, moves ? {...task, status} : task);
    setDrawn({path, tasks: next});
    now.current = next;
    const save = async () => {
      try {
        const saved = await apiPost<Task>('/tasks/' + task.id, {
          operation_id: crypto.randomUUID(),
          expected_revision: Math.max(task.revision, revisions.current.get(task.id) ?? 0),
          ...(moves ? {status} : {}),
          ...(place ? {place} : {}),
        });
        revisions.current.set(task.id, saved.revision);
        if (moves) feedback.toast(`Moved to ${statusOf(page?.settings, status, task.project_id)?.name ?? status}.`);
      } catch (error) {
        const changed = stale.test(String((error as Error)?.message));
        feedback.toast(changed ? 'This list changed in the meantime. Here is the latest.' : errorWords(error), 'bad');
      }
    };
    waiting.current++;
    await (saving.current = saving.current.then(save));
    if (--waiting.current) return;
    await refreshResources();
    if (!waiting.current) setDrawn(null);
  };
  return {tasks: shown, put};
}
