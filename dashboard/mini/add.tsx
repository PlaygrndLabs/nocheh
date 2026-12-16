/**
 * Adding a task from the phone: one box at the bottom of the list. Only the title is needed; the list, due day,
 * priority and a tag are optional choices beside it, each a native picker.
 */
import * as React from 'react';
import {useState} from 'react';
import {CalendarClock, Flag, Folder, Plus, Tag} from 'lucide-react';
import {cn} from '../lib/utils';
import {Badge, Button, Input, Notice} from '../ui/core';
import {useFeedback} from '../ui/overlay';
import {overlayControl, Sheet} from '../ui/phone';
import {useCommand} from '../pages/memory/shared';
import {day, priorityOf, scopeName, type Scope, type TaskSettings} from '../pages/tasks/model';

const LIST_KEY = 'nocheh.mini-add-list';
/** The list the last task was added to on this phone, for when the page shows every list. */
function lastList(scopes: Scope[]): string {
  try {
    const saved = localStorage.getItem(LIST_KEY);
    if (saved && scopes.some(row => row.id === saved)) return saved;
  } catch {}
  return 'personal';
}

/** An optional choice: what is chosen, or its name while nothing is, with its native picker laid over it. */
function Pick({
  icon: Icon,
  chosen,
  children,
  control,
}: {
  icon: React.ComponentType<{className?: string}>;
  chosen: boolean;
  children: React.ReactNode;
  control: React.ReactNode;
}) {
  return (
    <label
      className={cn(
        'relative inline-flex h-11 max-w-full items-center gap-1.5 rounded-xl border px-3 text-sm font-medium',
        chosen ? 'border-accent-soft bg-accent-soft text-accent-text' : 'border-line-strong bg-surface text-fg',
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="truncate" dir="auto">
        {children}
      </span>
      {control}
    </label>
  );
}

export function AddTask({
  scopes,
  scope,
  tags,
  tag,
  settings,
  due: initialDue,
}: {
  scopes: Scope[];
  /** The list the page shows, or 'all'. */
  scope: string;
  tags: string[];
  /** The tag the page is filtered by: a task added there gets it. */
  tag: string | null;
  settings: TaskSettings;
  /** Today's tasks start due today, and Upcoming's tomorrow. */
  due: string;
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [list, setList] = useState<string | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const [priority, setPriority] = useState(0);
  const [chosenTag, setChosenTag] = useState<string | null>(null);
  const target = list ?? (scope === 'all' ? lastList(scopes) : scope);
  const dueDay = due ?? initialDue;
  const taskTag = chosenTag ?? tag ?? '';
  const projects = scopes.some(row => row.id !== 'personal');
  const targetName = scopeName(scopes.find(row => row.id === target));
  const close = () => {
    setOpen(false);
    setTitle('');
    setList(null);
    setDue(null);
    setPriority(0);
    setChosenTag(null);
    command.clear();
  };
  const add = async () => {
    if (!title.trim()) return;
    const created = await command.run('/tasks', {
      title,
      scope: target,
      ...(taskTag ? {tags: [taskTag]} : {}),
      ...(dueDay ? {due_on: dueDay} : {}),
      ...(priority ? {priority} : {}),
    });
    if (!created) return;
    try {
      localStorage.setItem(LIST_KEY, target);
    } catch {}
    // The sheet stays open for the next one, with the same list and choices.
    feedback.toast(projects ? `Added to ${targetName}.` : 'Task added.');
    setTitle('');
  };
  return (
    <>
      <div className="shrink-0 px-3 pt-1 pb-2.5">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex h-12 w-full items-center gap-2.5 rounded-xl border border-line-strong bg-surface pr-2 pl-3.5 text-left text-[15px] text-muted shadow-card"
        >
          <Plus className="size-5 shrink-0 text-accent" aria-hidden />
          <span className="flex-1">Add a task</span>
          {projects && (
            <Badge tone="accent">
              <Folder className="size-3" aria-hidden />
              <span dir="auto">{targetName}</span>
            </Badge>
          )}
        </button>
      </div>
      <Sheet open={open} onOpenChange={next => (next ? setOpen(true) : close())} title="New task">
        <form
          className="space-y-3"
          onSubmit={event => {
            event.preventDefault();
            void add();
          }}
        >
          <Input
            aria-label="Task"
            value={title}
            maxLength={300}
            placeholder="What needs doing?"
            autoFocus
            dir="auto"
            className="h-12 text-base"
            onChange={event => setTitle(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            {projects && (
              <Pick
                icon={Folder}
                chosen
                control={
                  <select
                    aria-label="List"
                    className={overlayControl}
                    value={target}
                    onChange={event => setList(event.target.value)}
                  >
                    {scopes.map(row => (
                      <option key={row.id} value={row.id}>
                        {scopeName(row)}
                      </option>
                    ))}
                  </select>
                }
              >
                {targetName}
              </Pick>
            )}
            <Pick
              icon={CalendarClock}
              chosen={!!dueDay}
              control={
                <input
                  type="date"
                  aria-label="Due"
                  className={overlayControl}
                  value={dueDay}
                  onClick={event => event.currentTarget.showPicker?.()}
                  onChange={event => setDue(event.target.value)}
                />
              }
            >
              {dueDay ? day(dueDay) : 'Due'}
            </Pick>
            <Pick
              icon={Flag}
              chosen={!!priority}
              control={
                <select
                  aria-label="Priority"
                  className={overlayControl}
                  value={String(priority)}
                  onChange={event => setPriority(Number(event.target.value))}
                >
                  {settings.priorities.map(item => (
                    <option key={item.level} value={item.level}>
                      {item.name}
                    </option>
                  ))}
                </select>
              }
            >
              {priority ? (priorityOf(settings, priority)?.name ?? 'Priority') : 'Priority'}
            </Pick>
            {!!tags.length && (
              <Pick
                icon={Tag}
                chosen={!!taskTag}
                control={
                  <select
                    aria-label="Tag"
                    className={overlayControl}
                    value={taskTag}
                    onChange={event => setChosenTag(event.target.value)}
                  >
                    <option value="">No tag</option>
                    {tags.map(name => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                }
              >
                {taskTag || 'Tag'}
              </Pick>
            )}
          </div>
          {command.error && <Notice tone="bad">{command.error}</Notice>}
          <div className="flex items-center gap-3">
            <p className="flex-1 text-[13px] text-muted">Only the title is needed.</p>
            <Button
              type="submit"
              variant="primary"
              className="h-11 px-6 text-[15px]"
              busy={command.busy}
              disabled={!title.trim()}
            >
              <Plus aria-hidden /> Add
            </Button>
          </div>
        </form>
      </Sheet>
    </>
  );
}
