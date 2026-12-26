/**
 * Adding a task from the phone: a button over the end of the list, and a sheet with one box. Only the title is needed;
 * the list, due day, priority and a tag are optional choices under it, each a native picker.
 */
import * as React from 'react';
import {useState} from 'react';
import {CalendarClock, Flag, Folder, Hash, Plus, Tag} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {cn} from '../lib/utils';
import type {Chat} from '../lib/chats-model';
import {Action} from '../ui/action';
import {useFeedback} from '../ui/overlay';
import {FloatingAction, overlayControl, Sheet} from '../ui/phone';
import {Notice} from '../ui/states';
import {useCommand} from '../pages/memory/shared';
import {day, liveScopes, priorityOf, scopeName, type Scope, type TaskSettings} from '../pages/tasks/model';
import {ownName} from './places';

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
    <Button
      asChild
      variant={chosen ? 'secondary' : 'outline'}
      className={cn(
        'relative h-10 max-w-full min-w-0 shrink border shadow-none has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
        chosen && 'border-transparent',
      )}
    >
      <label>
        <Icon aria-hidden />
        <span className="truncate" dir="auto">
          {children}
        </span>
        {control}
      </label>
    </Button>
  );
}

export function AddTask({
  scopes: known,
  scope,
  group,
  tags,
  tag,
  settings,
  due: initialDue,
  onTrack,
}: {
  scopes: Scope[];
  /** The list the page shows, or 'all'. */
  scope: string;
  /** The group or topic of that list the page shows: a task added there is about it. */
  group: Chat | null;
  tags: string[];
  /** The tag the page is filtered by: a task added there gets it. */
  tag: string | null;
  settings: TaskSettings;
  /** Today's tasks start due today, and Upcoming's tomorrow. */
  due: string;
  /** Leaves this sheet for the one that tracks a whole topic as one task. */
  onTrack: () => void;
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [list, setList] = useState<string | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const [priority, setPriority] = useState(0);
  const [chosenTag, setChosenTag] = useState<string | null>(null);
  // An archived project takes no new task.
  const scopes = liveScopes(known);
  const target = list ?? (scope === 'all' ? lastList(scopes) : scope);
  const dueDay = due ?? initialDue;
  const taskTag = chosenTag ?? tag ?? '';
  const projects = scopes.some(row => row.id !== 'personal');
  const place = target === scope ? group : null;
  const targetName = place ? ownName(place) : scopeName(scopes.find(row => row.id === target));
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
      ...(place ? {group: place.space_id} : {}),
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
      <FloatingAction onClick={() => setOpen(true)}>
        <Plus aria-hidden />
        Add a task
      </FloatingAction>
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
            className="h-11 text-base"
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
          <div className="flex items-center justify-between gap-3">
            {projects ? (
              <Button
                type="button"
                variant="ghost"
                className="-ml-3 text-muted-foreground"
                onClick={() => {
                  close();
                  onTrack();
                }}
              >
                <Hash aria-hidden /> Track a topic instead
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">Only the title is needed.</p>
            )}
            <Action type="submit" size="lg" busy={command.busy} disabled={!title.trim()}>
              <Plus aria-hidden /> Add
            </Action>
          </div>
        </form>
      </Sheet>
    </>
  );
}
