/**
 * The board: one column for each status, cards dragged between columns to
 * change status and within a column to change their order in their list (ADR-0525).
 * Dropped tasks stay off the board; finished ones sit in their column until archived.
 * A column shows a few cards at a time, so the board fits one screen.
 */
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {cn} from '../../lib/utils';
import {ChevronLeft, ChevronRight} from 'lucide-react';
import {Dot} from '../../ui/status';
import {TaskCard} from './row';
import {boardColumns, statusesOf, type Task, type TaskSettings} from './model';
import type {Put} from './order';

/** Cards shown in a column at once. */
const SHOWN = 4;

export function Board({
  tasks,
  settings,
  scope,
  listName,
  put,
  onOpen,
}: {
  tasks: Task[];
  settings: TaskSettings;
  /** The list shown: a project with its own stages gets them as its columns (ADR-0392). */
  scope: string;
  /** What a card says of its task's list, or null where only one shows. */
  listName: (task: Task) => string | null;
  put: (task: Task, change: Put) => void;
  onOpen: (task: Task) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  /** The page each column is on; a column not listed is on its first. */
  const [pages, setPages] = useState<Record<string, number>>({});
  const {columns, columnOf, stageIn} = boardColumns(settings, scope);
  const inColumn = (id: string) => tasks.filter(task => columnOf(task) === id);
  /**
   * Puts a card in a column before another card, or at its end. Its place is one in its own list, so it goes by the cards
   * of that list there, and a finished task or a subtask has none.
   */
  const drop = (task: Task, column: string, before: Task | null) => {
    const stage = column === columnOf(task) ? task.status : stageIn(task, column);
    if (!stage) return;
    const status = {status: stage};
    const finished = columns.find(item => item.id === column)?.category === 'done';
    if (finished || task.parent_id) return put(task, status);
    const cards = inColumn(column).filter(item => item.id !== task.id);
    const at = before ? cards.indexOf(before) : cards.length;
    const own = (item: Task) => item.project_id === task.project_id && !item.parent_id;
    const next = cards.slice(at).find(own);
    put(task, {...status, ...(next ? {before: next.id} : {after: cards.slice(0, at).filter(own).at(-1)?.id})});
  };
  const dragged = tasks.find(task => task.id === dragging);
  return (
    <div>
      <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0" aria-label="Board">
        {columns.map(status => {
          const all = inColumn(status.id);
          const last = Math.max(0, Math.ceil(all.length / SHOWN) - 1);
          const page = Math.min(pages[status.id] ?? 0, last);
          const cards = all.slice(page * SHOWN, (page + 1) * SHOWN);
          const turn = (to: number) => setPages(current => ({...current, [status.id]: to}));
          return (
            <section
              key={status.id}
              aria-label={status.name}
              className={cn(
                'flex min-w-52 flex-1 basis-0 flex-col rounded-xl border bg-muted/60 p-2 max-sm:w-72 max-sm:flex-none',
                over === status.id && 'border-primary',
              )}
              onDragOver={event => {
                if (!dragged || (columnOf(dragged) !== status.id && !stageIn(dragged, status.id))) return;
                event.preventDefault();
                setOver(status.id);
              }}
              onDragLeave={() => setOver(current => (current === status.id ? null : current))}
              onDrop={event => {
                event.preventDefault();
                setOver(null);
                if (dragged) drop(dragged, status.id, null);
                setDragging(null);
              }}
            >
              <h3 className="flex items-center gap-2 px-1.5 pt-1 pb-2 text-sm font-semibold">
                <Dot tone={status.color} />
                {status.name}
                <span className="font-normal text-muted-foreground">{all.length}</span>
              </h3>
              <ul className="flex min-h-12 flex-col gap-2" aria-label={status.name + ' tasks'}>
                {cards.map(task => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    settings={settings}
                    list={listName(task)}
                    onOpen={() => onOpen(task)}
                    itemProps={{
                      draggable: true,
                      className: cn('cursor-grab', dragging === task.id && 'opacity-50'),
                      onDragStart: event => {
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', task.id);
                        setDragging(task.id);
                      },
                      onDragEnd: () => {
                        setDragging(null);
                        setOver(null);
                      },
                      onDrop: event => {
                        event.preventDefault();
                        event.stopPropagation();
                        setOver(null);
                        if (dragged && dragged.id !== task.id) drop(dragged, status.id, task);
                        setDragging(null);
                      },
                    }}
                    footer={
                      <NativeSelect
                        aria-label={`Status of “${task.title}”`}
                        value={task.status}
                        size="sm"
                        className="mt-1.5"
                        onChange={event => put(task, {status: event.target.value})}
                      >
                        {statusesOf(settings, task.project_id).map(option => (
                          <NativeSelectOption key={option.id} value={option.id}>
                            {option.name}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    }
                  />
                ))}
              </ul>
              {last > 0 && (
                <div className="mt-2 flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
                  <span>
                    {page * SHOWN + 1}–{page * SHOWN + cards.length} of {all.length}
                  </span>
                  <span className="flex gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Previous ${status.name} tasks`}
                      disabled={page === 0}
                      onClick={() => turn(page - 1)}
                    >
                      <ChevronLeft aria-hidden />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Next ${status.name} tasks`}
                      disabled={page === last}
                      onClick={() => turn(page + 1)}
                    >
                      <ChevronRight aria-hidden />
                    </Button>
                  </span>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
