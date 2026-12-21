/**
 * The members' app's one list (ADR-0452): one project's open to-dos, numbered P1 down, in the order the list was put in
 * here or by the newest to-do list a group posted, each with whose turn it is and its stage. A tick finishes one, its
 * handle moves it (hold and drag, or the arrow keys), and Add to-dos takes a whole list, one per line. All, My turn and
 * Done switch what shows; Done this week and the backlog fold away under the list. Tapping a to-do opens a short sheet
 * to hand the turn on, change its stage or move it, with All details for the rest. The topic board, groups, trash and
 * settings sit behind the menu. Statuses go by the names the owner gave them, and people by their Telegram names.
 */
import * as React from 'react';
import {ArrowDown, ArrowUp, CalendarClock, Check, ChevronDown, GripVertical, Menu, Plus, X} from 'lucide-react';
import type {
  MemberDetail,
  MemberMe,
  MemberTask,
  MemberTaskPage,
  MemberTaskQuery,
  MemberTurnPerson,
} from '../../src/member-app-wire';
import {todoLines} from '../../src/todo-lines';
import {cn} from '../lib/utils';
import {Button, Skeleton, Textarea} from '../ui/core';
import {ChoiceChips, ChoiceRow, PickerButton} from '../ui/phone';
import {memberApi, operationId} from './api';
import {readUi, writeUi} from './launch';
import {MemberTaskDrawer, historyLines} from './drawer';
import {
  actorName,
  AudienceLine,
  boardGroups,
  dueText,
  emptyBoard,
  groupTitle,
  Plain,
  problem,
  Sheet,
  statusName,
  useToast,
  useWords,
  type Board,
} from './shared';

/** Where the Groups screen sends the member: a project, filtered to one group. `at` makes each tap count. */
export type ListFocus = {project?: string; group?: string; at?: number};
type Pill = 'all' | 'turn' | 'done';

const pickProject = (me: MemberMe, wanted: string | undefined) =>
  me.projects.some(project => project.id === wanted) ? wanted! : (me.projects[0]?.id ?? null);

/** Today on this phone, as the day a due date is compared with. */
function today(): string {
  const now = new Date();
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}
const WEEK = 7 * 24 * 3600 * 1000;

/** A stage's chip colours: the open stages take sky, lavender and butter in the board's order, done takes mint. */
function stageTone(task: MemberTask, board: Board): string {
  if (task.state === 'done') return 'bg-mint text-mint-text';
  if (task.state === 'dropped') return 'bg-subtle text-muted';
  const open = board.statuses.filter(status => status.state === 'open');
  const at = Math.max(
    0,
    open.findIndex(status => status.id === task.status),
  );
  return ['bg-sky text-sky-text', 'bg-lavender text-lavender-text', 'bg-butter text-butter-text'][at % 3]!;
}

/** Whether it is the member's turn on a task: one of its assignees is them. */
const onMyTurn = (task: MemberTask, me: MemberTurnPerson | undefined) =>
  !!me && task.assignees.some(person => person.id === me.id);

export function MemberList({
  me,
  focus,
  onMe,
  onMenu,
}: {
  me: MemberMe;
  focus: ListFocus;
  onMe: () => void;
  onMenu: () => void;
}) {
  const words = useWords();
  const {t} = words;
  const toast = useToast();
  const [project, setProject] = React.useState<string | null>(() => pickProject(me, focus.project ?? readUi().project));
  const [group, setGroup] = React.useState(focus.group ?? '');
  const [pill, setPill] = React.useState<Pill>('all');
  const [page, setPage] = React.useState<MemberTaskPage | null>(null);
  const [done, setDone] = React.useState<MemberTaskPage | null>(null);
  const [backlog, setBacklog] = React.useState<MemberTaskPage | null>(null);
  const [folds, setFolds] = React.useState({week: false, backlog: false});
  const [board, setBoard] = React.useState<Board>(emptyBoard);
  const [turns, setTurns] = React.useState<MemberTurnPerson[]>([]);
  /** The open list's order on this screen, top first: what the server sent, or where the member just moved things. */
  const [order, setOrder] = React.useState<string[]>([]);
  const [failed, setFailed] = React.useState(false);
  const [more, setMore] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const [details, setDetails] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [picking, setPicking] = React.useState(false);
  const [version, setVersion] = React.useState(0);
  const write = me.mode === 'write';

  React.useEffect(() => {
    if (!focus.at) return;
    setProject(pickProject(me, focus.project));
    setGroup(focus.group ?? '');
    setPill('all');
  }, [focus.at]);
  // A project that is no longer one of the member's boards falls back to the first.
  React.useEffect(() => {
    if (project !== pickProject(me, project ?? undefined)) setProject(pickProject(me, project ?? undefined));
  }, [me, project]);

  const groups = boardGroups(me, project);
  const filtered = groups.some(item => item.id === group);
  const query = React.useCallback(
    (extra: Partial<MemberTaskQuery> = {}): MemberTaskQuery | null =>
      project ? {project, ...(filtered ? {group} : {}), ...extra} : null,
    [project, group, filtered],
  );

  React.useEffect(() => {
    const list = query(),
      finished = query({state: 'done'});
    if (!list || !finished) return;
    let live = true;
    setFailed(false);
    Promise.all([memberApi.tasks(list), memberApi.tasks(finished)]).then(
      ([value, closed]) => {
        if (!live) return;
        setPage(value);
        setDone(closed);
        setOrder(value.tasks.map(task => task.id));
        setBoard({statuses: value.statuses ?? [], columns: value.columns ?? []});
        setTurns(value.turns ?? []);
      },
      error => {
        if (!live) return;
        setPage(null);
        if (problem(error)) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [query, version]);
  // The backlog is read when it is unfolded, and again with the list.
  React.useEffect(() => {
    const asked = query({state: 'backlog'});
    if (!folds.backlog || !asked) return;
    let live = true;
    memberApi.tasks(asked).then(
      value => live && setBacklog(value),
      () => live && setBacklog({tasks: [], next: null, tags: [], statuses: [], columns: [], turns: []}),
    );
    return () => {
      live = false;
    };
  }, [folds.backlog, query, version]);

  const refresh = () => setVersion(value => value + 1);
  const choose = (id: string) => {
    setProject(id);
    setGroup('');
    setPill('all');
    setPage(null);
    setDone(null);
    setBacklog(null);
    writeUi({project: id});
  };

  const mine = turns.find(person => person.me);
  const byId = new Map((page?.tasks ?? []).map(task => [task.id, task]));
  const listed = order.map(id => byId.get(id)).filter((task): task is MemberTask => !!task);
  const onTurn = listed.filter(task => onMyTurn(task, mine));
  // The order is the whole list's: it moves only while the whole list shows.
  const movable = write && pill === 'all' && !filtered;

  /** Saves the open list in this order (ADR-0452); on a refusal the list is read again. */
  const saveOrder = async (ids: string[]) => {
    if (!project) return;
    try {
      await memberApi.order({operation_id: operationId(), project, tasks: ids});
    } catch (error) {
      const found = problem(error);
      if (found) {
        toast(t(found.word), true);
        if (found.reload) onMe();
      }
      refresh();
    }
  };
  /** Moves one to-do to place `to` (from 0) and saves the order. */
  const move = (id: string, to: number) => {
    const from = order.indexOf(id);
    if (from < 0 || to < 0 || to >= order.length || to === from) return;
    const next = [...order];
    next.splice(from, 1);
    next.splice(to, 0, id);
    setOrder(next);
    void saveOrder(next);
  };

  const showMore = async () => {
    const list = query(pill === 'done' ? {state: 'done'} : {});
    const current = pill === 'done' ? done : page;
    if (!list || !current?.next) return;
    setMore(true);
    try {
      const next = await memberApi.tasks({...list, cursor: current.next});
      const joined = {...current, tasks: [...current.tasks, ...next.tasks], next: next.next};
      if (pill === 'done') setDone(joined);
      else {
        setPage(joined);
        setOrder(ids => [...ids, ...next.tasks.map(task => task.id).filter(id => !ids.includes(id))]);
      }
    } catch {
      setFailed(true);
    } finally {
      setMore(false);
    }
  };

  if (!project)
    return (
      <section className="mx-auto max-w-2xl space-y-3 p-4">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">{t('list_title')}</h1>
          <MenuButton me={me} onMenu={onMenu} />
        </div>
        <p className="text-sm text-muted">{t('no_boards')}</p>
      </section>
    );
  const projectName = me.projects.find(item => item.id === project)?.name ?? '';
  const groupName = groups.find(item => item.id === group)?.title?.trim() || t('unnamed_group');
  const thisWeek = (done?.tasks ?? []).filter(
    task => task.done_at && Date.now() - Date.parse(task.done_at) < WEEK && task.state === 'done',
  );
  const shown = pill === 'all' ? listed : pill === 'turn' ? onTurn : (done?.tasks ?? []);
  const current = pill === 'done' ? done : page;
  const all = [...(page?.tasks ?? []), ...(done?.tasks ?? []), ...(backlog?.tasks ?? [])];
  const opened = all.find(task => task.id === open) ?? null;
  const row = (task: MemberTask, index: number | null) => (
    <ListRow
      key={task.id}
      task={task}
      board={board}
      me={mine}
      place={index}
      count={listed.length}
      write={write}
      movable={movable && index !== null}
      onOpen={() => setOpen(task.id)}
      onMove={to => move(task.id, to)}
      onChanged={refresh}
      onMe={onMe}
    />
  );
  return (
    <div className="relative mx-auto flex h-full w-full max-w-2xl flex-col">
      <header className="shrink-0 space-y-3 px-4 pt-3 pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            {me.projects.length > 1 ? (
              <>
                <h1 className="sr-only">{t('list_title')}</h1>
                <PickerButton label={t('pick_project', {project: projectName})} onClick={() => setPicking(true)}>
                  {projectName}
                </PickerButton>
              </>
            ) : (
              <h1 className="flex h-11 items-center truncate text-2xl font-bold tracking-tight" dir="auto">
                {projectName}
              </h1>
            )}
            {page && (
              <p className="text-[13px] text-muted">
                {mine
                  ? t('list_summary_turn', {open: listed.length, turn: onTurn.length})
                  : t('list_summary', {open: listed.length})}
              </p>
            )}
          </div>
          <MenuButton me={me} onMenu={onMenu} />
        </div>
        <div role="radiogroup" aria-label={t('show')} className="flex gap-2">
          {(
            [['all', t('pill_all')], ...(mine ? [['turn', t('pill_turn')]] : []), ['done', t('pill_done')]] as [
              Pill,
              string,
            ][]
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={pill === value}
              onClick={() => setPill(value)}
              className={cn(
                'h-9 rounded-full px-4 text-[13px] font-semibold transition-colors',
                pill === value ? 'bg-accent text-on-accent' : 'bg-subtle text-muted hover:text-fg',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {filtered && (
          <button
            type="button"
            aria-label={t('filter_remove', {name: groupName})}
            onClick={() => setGroup('')}
            className="inline-flex h-8 max-w-full items-center gap-1 rounded-full bg-accent-soft pr-2 pl-3 text-[13px] font-medium"
          >
            <span className="truncate" dir="auto">
              {groupName}
            </span>
            <X className="size-3.5 shrink-0" aria-hidden />
          </button>
        )}
        {!write && <p className="rounded-xl bg-subtle px-3 py-2 text-[13px] text-muted">{t('read_only_line')}</p>}
      </header>
      <section aria-label={projectName} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-24">
        {failed && <p className="text-sm text-bad">{t('failed')}</p>}
        {!page && !failed && <Skeleton className="h-24 w-full rounded-2xl" />}
        {page && !shown.length && (
          <p className="py-8 text-center text-sm text-muted">
            {t(pill === 'turn' ? 'none_on_turn' : pill === 'done' ? 'no_done' : 'no_todos')}
          </p>
        )}
        {!!shown.length && (
          <ol
            aria-label={t(pill === 'all' ? 'list_title' : pill === 'turn' ? 'pill_turn' : 'pill_done')}
            className="overflow-hidden rounded-2xl border border-line bg-surface"
          >
            {shown.map(task => row(task, pill === 'done' ? null : listed.indexOf(task)))}
          </ol>
        )}
        {current?.next && (
          <Button className="w-full" busy={more} onClick={() => void showMore()}>
            {t('show_more')}
          </Button>
        )}
        {movable && listed.length > 1 && <p className="px-1 text-xs text-muted">{t('drag_hint')}</p>}
        {pill === 'all' && page && (
          <>
            {!!thisWeek.length && (
              <Fold
                title={t('done_week')}
                count={thisWeek.length}
                open={folds.week}
                onToggle={() => setFolds(value => ({...value, week: !value.week}))}
              >
                {thisWeek.map(task => row(task, null))}
              </Fold>
            )}
            <Fold
              title={t('backlog_fold')}
              count={backlog?.tasks.length}
              open={folds.backlog}
              onToggle={() => setFolds(value => ({...value, backlog: !value.backlog}))}
              note={t('backlog_line')}
            >
              {!backlog ? (
                <li className="p-3">
                  <Skeleton className="h-6 w-full" />
                </li>
              ) : backlog.tasks.length ? (
                backlog.tasks.map(task => row(task, null))
              ) : (
                <li className="px-4 py-3 text-sm text-muted">{t('no_tasks')}</li>
              )}
            </Fold>
          </>
        )}
      </section>
      {write && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="pointer-events-auto flex h-12 items-center gap-2 rounded-full bg-accent px-6 text-[15px] font-semibold text-on-accent shadow-lg"
          >
            <Plus className="size-5" aria-hidden />
            {t('add_todos')}
          </button>
        </div>
      )}
      <Sheet open={picking} onClose={() => setPicking(false)} title={t('projects')}>
        <div role="radiogroup" aria-label={t('projects')} className="space-y-0.5">
          {me.projects.map(item => (
            <ChoiceRow
              key={item.id}
              chosen={item.id === project}
              onChoose={() => {
                if (item.id !== project) choose(item.id);
                setPicking(false);
              }}
            >
              {item.name}
            </ChoiceRow>
          ))}
        </div>
      </Sheet>
      {opened && (
        <TodoSheet
          key={opened.id}
          task={opened}
          me={me}
          board={board}
          turns={turns}
          projectName={projectName}
          place={listed.indexOf(opened)}
          count={listed.length}
          movable={movable && listed.includes(opened)}
          onMove={to => move(opened.id, to)}
          onClose={() => setOpen(null)}
          onDetails={() => {
            setDetails(opened.id);
            setOpen(null);
          }}
          onChanged={refresh}
          onMe={onMe}
        />
      )}
      {details && (
        <MemberTaskDrawer
          key={details}
          id={details}
          me={me}
          board={board}
          onClose={() => setDetails(null)}
          onOpen={setDetails}
          onChanged={refresh}
          onMe={onMe}
        />
      )}
      {adding && (
        <AddTodos
          me={me}
          project={project}
          projectName={projectName}
          group={filtered ? group : ''}
          turns={turns}
          order={order}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            setPill('all');
            refresh();
          }}
          onMe={onMe}
        />
      )}
    </div>
  );
}

/** The member's round button for the menu: the first letter of their name. */
function MenuButton({me, onMenu}: {me: MemberMe; onMenu: () => void}) {
  const {t} = useWords();
  const letter = [...(me.name?.trim() || '')][0]?.toUpperCase();
  return (
    <button
      type="button"
      aria-label={t('menu')}
      onClick={onMenu}
      className="flex size-11 shrink-0 items-center justify-center rounded-full bg-lavender text-[15px] font-semibold text-lavender-text"
    >
      {letter ? <span aria-hidden>{letter}</span> : <Menu className="size-5" aria-hidden />}
    </button>
  );
}

/** A part of the list that folds away, such as Done this week: its title and count, and its rows when open. */
function Fold({
  title,
  count,
  open,
  onToggle,
  note,
  children,
}: {
  title: string;
  count?: number;
  open: boolean;
  onToggle: () => void;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex h-10 w-full items-center gap-2 px-1 text-[13px] font-semibold text-muted"
      >
        <ChevronDown className={cn('size-4 transition-transform', !open && '-rotate-90')} aria-hidden />
        {title}
        {count !== undefined && <span className="font-mono font-normal">{count}</span>}
      </button>
      {open && (
        <>
          {note && <p className="px-1 text-xs text-muted">{note}</p>}
          <ul className="overflow-hidden rounded-2xl border border-line bg-surface opacity-80">{children}</ul>
        </>
      )}
    </section>
  );
}

/** Whose turn a to-do is, as a small pill: Your turn first, else the first name and how many more. */
function TurnPill({task, me}: {task: MemberTask; me: MemberTurnPerson | undefined}) {
  const {t} = useWords();
  const names = task.assignees.map(person => person.name.trim()).filter(Boolean);
  const others = Math.max(0, task.assignees_other || 0) + (task.assignees.length - names.length);
  if (!names.length && !others) return null;
  const mineToo = onMyTurn(task, me);
  const rest = names.filter((_, index) => !mineToo || task.assignees[index]!.id !== me!.id);
  const counted = others === 1 ? t('other_person') : t('other_people', {count: others});
  const first = mineToo ? t('your_turn') : (rest[0] ?? counted);
  const more = (mineToo ? rest.length : Math.max(0, rest.length - 1)) + (mineToo || rest.length ? others : 0);
  const everyone = [...(mineToo ? [t('me')] : []), ...rest, ...(others ? [counted] : [])];
  return (
    <span
      aria-label={t('turn_of', {people: everyone.join(', ')})}
      className={cn(
        'inline-flex h-6 max-w-[11rem] items-center gap-1 rounded-full px-2.5 text-xs font-semibold',
        mineToo ? 'bg-butter text-butter-text' : 'bg-subtle text-fg',
      )}
    >
      <span className="truncate" dir="auto" aria-hidden>
        {first}
      </span>
      {more > 0 && <span aria-hidden>+{more}</span>}
    </span>
  );
}

function ListRow({
  task,
  board,
  me,
  place,
  count,
  write,
  movable,
  onOpen,
  onMove,
  onChanged,
  onMe,
}: {
  task: MemberTask;
  board: Board;
  me: MemberTurnPerson | undefined;
  /** Its place on the open list from 0, shown as P1, P2…; null off that list (done, the backlog). */
  place: number | null;
  count: number;
  write: boolean;
  movable: boolean;
  onOpen: () => void;
  onMove: (to: number) => void;
  onChanged: () => void;
  onMe: () => void;
}) {
  const words = useWords();
  const {t} = words;
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const line = React.useRef<HTMLLIElement>(null);
  const open = task.state === 'open';
  const due = dueText(task, words);
  const tick = async () => {
    setBusy(true);
    try {
      await memberApi.update(task.id, {
        operation_id: operationId(),
        expected_version: task.version,
        patch: {state: open ? 'done' : 'open'},
      });
      toast(t(open ? 'finished' : 'reopened'));
    } catch (failure) {
      const found = problem(failure);
      if (found) {
        toast(t(found.word), true);
        if (found.reload) onMe();
      }
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  /** Hold and drag: while the handle is held, the line goes where the finger is among its neighbours. */
  const drag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (place === null) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    setDragging(true);
    let at = place;
    const follow = (moving: PointerEvent) => {
      const list = line.current?.parentElement;
      if (!list) return;
      const lines = [...list.children].filter(item => item !== line.current);
      const to = lines.filter(item => {
        const box = item.getBoundingClientRect();
        return box.top + box.height / 2 < moving.clientY;
      }).length;
      at = to;
      line.current!.style.transform = `translateY(${moving.clientY - event.clientY}px)`;
    };
    const drop = () => {
      handle.removeEventListener('pointermove', follow);
      handle.removeEventListener('pointerup', drop);
      handle.removeEventListener('pointercancel', drop);
      if (line.current) line.current.style.transform = '';
      setDragging(false);
      if (at !== place) onMove(at);
    };
    handle.addEventListener('pointermove', follow);
    handle.addEventListener('pointerup', drop);
    handle.addEventListener('pointercancel', drop);
  };
  return (
    <li
      ref={line}
      className={cn(
        'relative flex items-center gap-2 border-b border-line px-2 py-2.5 last:border-b-0',
        dragging && 'z-10 bg-surface shadow-lg',
      )}
    >
      {movable && (
        <button
          type="button"
          aria-label={t('move_handle', {title: task.title})}
          onPointerDown={drag}
          onKeyDown={event => {
            if (place === null) return;
            if (event.key === 'ArrowUp' && place > 0) {
              event.preventDefault();
              onMove(place - 1);
            } else if (event.key === 'ArrowDown' && place < count - 1) {
              event.preventDefault();
              onMove(place + 1);
            }
          }}
          className="flex size-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted active:cursor-grabbing"
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
      )}
      {write && !task.trashed && task.state !== 'dropped' ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={!open}
          aria-label={t(open ? 'tick_finish' : 'tick_reopen', {title: task.title})}
          disabled={busy}
          onClick={() => void tick()}
          className={cn('flex size-9 shrink-0 items-center justify-center rounded-full', !movable && 'ml-1')}
        >
          <span
            className={cn(
              'flex size-[22px] items-center justify-center rounded-full border-2',
              open ? 'border-line-strong' : 'border-mint bg-mint text-mint-text',
            )}
          >
            {!open && <Check className="size-3.5" strokeWidth={3} aria-hidden />}
          </span>
        </button>
      ) : (
        <span className="w-2 shrink-0" />
      )}
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 flex-col items-start gap-1 py-0.5 text-start"
      >
        <span className="flex w-full min-w-0 items-baseline gap-2">
          {place !== null && (
            <span className="shrink-0 font-mono text-xs text-muted" aria-label={t('place_name', {place: place + 1})}>
              P{place + 1}
            </span>
          )}
          <span
            className={cn('min-w-0 text-[15px] leading-snug break-words', !open && 'text-muted line-through')}
            dir="auto"
          >
            {task.title}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          <TurnPill task={task} me={me} />
          <span
            className={cn(
              'inline-flex h-6 items-center rounded-full px-2 font-mono text-[11px] font-semibold tracking-wide uppercase',
              stageTone(task, board),
            )}
          >
            {statusName(task, board, t)}
          </span>
          {due && open && (
            <span
              className={cn(
                'inline-flex h-6 items-center gap-1 text-xs',
                task.due_on! < today() ? 'text-bad' : 'text-muted',
              )}
            >
              <CalendarClock className="size-3" aria-hidden /> {due}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

/** One to-do in a short sheet: whose turn it is, its stage, its place on the list, its notes and latest history. */
function TodoSheet({
  task: row,
  me,
  board,
  turns,
  projectName,
  place,
  count,
  movable,
  onMove,
  onClose,
  onDetails,
  onChanged,
  onMe,
}: {
  task: MemberTask;
  me: MemberMe;
  board: Board;
  turns: MemberTurnPerson[];
  projectName: string;
  place: number;
  count: number;
  movable: boolean;
  onMove: (to: number) => void;
  onClose: () => void;
  onDetails: () => void;
  onChanged: () => void;
  onMe: () => void;
}) {
  const words = useWords();
  const {t, moment} = words;
  const toast = useToast();
  const [task, setTask] = React.useState<MemberDetail | null>(null);
  const [busy, setBusy] = React.useState(false);
  const write = me.mode === 'write' && !row.trashed;
  React.useEffect(() => {
    let live = true;
    memberApi.task(row.id).then(
      value => live && setTask(value),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [row.id]);
  const shown = task ?? row;
  const change = async (patch: Record<string, unknown>, said: string) => {
    setBusy(true);
    try {
      setTask(await memberApi.update(shown.id, {operation_id: operationId(), expected_version: shown.version, patch}));
      toast(said);
      onChanged();
    } catch (failure) {
      const found = problem(failure);
      if (found) {
        toast(t(found.word), true);
        if (found.reload) onMe();
        if (found.word === 'conflict') setTask(await memberApi.task(shown.id).catch(() => null));
      }
    } finally {
      setBusy(false);
    }
  };
  const seen = turns.filter(person => shown.assignees.some(item => item.id === person.id));
  const turn = seen[0]?.id ?? (shown.assignees.length || shown.assignees_other ? null : 'nobody');
  const stages = board.statuses.filter(status => status.state !== 'dropped');
  const latest = (task?.activity ?? []).slice(-3).reverse();
  return (
    <Sheet
      open
      onClose={onClose}
      title={shown.title}
      footer={
        <>
          <Button onClick={onDetails}>{t('all_details')}</Button>
          {write && shown.state !== 'dropped' && (
            <Button
              variant="primary"
              busy={busy}
              onClick={() =>
                void change(
                  {state: shown.state === 'open' ? 'done' : 'open'},
                  t(shown.state === 'open' ? 'finished' : 'reopened'),
                )
              }
            >
              {t(shown.state === 'open' ? 'mark_done' : 'reopen')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-5">
        <p className="font-mono text-[11px] tracking-wide text-muted uppercase" dir="auto">
          {[place >= 0 ? `P${place + 1}` : '', projectName, shown.group ? groupTitle(me, shown.group, t) : '']
            .filter(Boolean)
            .join(' · ')}
        </p>
        <section className="space-y-2">
          <h3 className="text-[13px] font-semibold text-muted">{t('whose_turn')}</h3>
          {turns.length ? (
            <ChoiceChips
              label={t('whose_turn')}
              value={turn}
              disabled={!write || busy}
              options={[
                ...turns.map(person => ({value: person.id, label: person.me ? t('me') : person.name})),
                {value: 'nobody', label: t('nobody_yet')},
              ]}
              onChange={value =>
                void change(
                  {assignees: value === 'nobody' ? [] : [value]},
                  value === 'nobody'
                    ? t('turn_cleared')
                    : t('turn_set', {name: turns.find(person => person.id === value)?.name ?? ''}),
                )
              }
            />
          ) : (
            <p className="text-sm text-muted">{t('no_turns')}</p>
          )}
        </section>
        {!!stages.length && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-muted">{t('stage')}</h3>
            <ChoiceChips
              label={t('stage')}
              value={shown.status}
              disabled={!write || busy}
              options={stages.map(status => ({value: status.id, label: status.name}))}
              onChange={value =>
                void change(
                  {status: value},
                  t('stage_set', {stage: stages.find(item => item.id === value)?.name ?? ''}),
                )
              }
            />
          </section>
        )}
        {movable && place >= 0 && (
          <section className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[13px] font-semibold text-muted">{t('place')}</h3>
              <p className="font-mono text-sm">{t('place_of', {place: place + 1, count})}</p>
            </div>
            <div className="flex gap-2">
              <Button size="icon" aria-label={t('move_up')} disabled={place === 0} onClick={() => onMove(place - 1)}>
                <ArrowUp aria-hidden />
              </Button>
              <Button
                size="icon"
                aria-label={t('move_down')}
                disabled={place >= count - 1}
                onClick={() => onMove(place + 1)}
              >
                <ArrowDown aria-hidden />
              </Button>
            </div>
          </section>
        )}
        {!!task?.notes.trim() && (
          <section className="space-y-1">
            <h3 className="text-[13px] font-semibold text-muted">{t('field_notes')}</h3>
            <Plain text={task.notes} className="text-sm" />
          </section>
        )}
        {!!latest.length && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-muted">{t('history')}</h3>
            <ul className="space-y-2">
              {latest.map((entry, index) => (
                <li key={entry.id ?? index} className="text-sm">
                  <p>{historyLines(entry.changes, t).join(' · ') || t('h_changed', {fields: t('f_details')})}</p>
                  <p className="text-xs text-muted">
                    {actorName(entry.actor, t)} · {moment(entry.at)}
                  </p>
                  {entry.why && <p className="text-xs text-muted">{t('history_why', {why: entry.why})}</p>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Sheet>
  );
}

/** Add to-dos: a whole list at once, one per line, on someone's turn or nobody's yet, at the end or on top. */
function AddTodos({
  me,
  project,
  projectName,
  group: filtered,
  turns,
  order,
  onClose,
  onAdded,
  onMe,
}: {
  me: MemberMe;
  project: string;
  projectName: string;
  group: string;
  turns: MemberTurnPerson[];
  order: string[];
  onClose: () => void;
  onAdded: () => void;
  onMe: () => void;
}) {
  const {t} = useWords();
  const toast = useToast();
  // A new to-do is labelled with the member's own group: the filtered one, or their first in the project.
  const own = me.groups.filter(item => item.board === 'open' && item.project === project);
  const group = own.some(item => item.id === filtered) ? filtered : (own[0]?.id ?? null);
  const [text, setText] = React.useState('');
  const [turn, setTurn] = React.useState('nobody');
  const [where, setWhere] = React.useState<'end' | 'top'>('end');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  // One id per line's title, so a retry after a lost answer adds each to-do once.
  const operations = React.useRef(new Map<string, string>());
  const lines = todoLines(text);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!lines.length) return setError(t('todos_required'));
    setBusy(true);
    setError(null);
    const added: string[] = [];
    try {
      for (const [index, title] of lines.entries()) {
        const key = index + ':' + title;
        if (!operations.current.has(key)) operations.current.set(key, operationId());
        const created = await memberApi.create({
          operation_id: operations.current.get(key)!,
          project,
          title,
          ...(group ? {group} : {}),
          ...(turn !== 'nobody' ? {assignees: [turn]} : {}),
        });
        added.push(created.id);
      }
      // On top: the new ones first, then the list as it was. At the end they come after the list's own order.
      if (where === 'top' && order.length)
        await memberApi.order({operation_id: operationId(), project, tasks: [...added, ...order]});
      toast(added.length === 1 ? t('added_one') : t('added_many', {count: added.length}));
      onAdded();
    } catch (failure) {
      const found = problem(failure);
      if (found) {
        setError(t(found.word));
        if (found.reload) onMe();
      }
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={t('add_todos')}
      footer={
        <Button variant="primary" type="submit" form="member-add-todos" busy={busy} disabled={!lines.length}>
          {lines.length === 1 ? t('add_count_one') : t('add_count_many', {count: lines.length})}
        </Button>
      }
    >
      <form id="member-add-todos" onSubmit={submit} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="member-todos" className="text-[13px] font-semibold text-muted">
            {t('todos_lines')}
          </label>
          <Textarea
            id="member-todos"
            dir="auto"
            autoFocus
            rows={5}
            value={text}
            onChange={event => setText(event.target.value)}
            aria-describedby="member-todos-hint"
          />
          <p id="member-todos-hint" className="text-xs text-muted">
            {t('todos_hint')}
          </p>
          {error && <p className="text-sm text-bad">{error}</p>}
        </div>
        {!!turns.length && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-muted">{t('whose_turn')}</h3>
            <ChoiceChips
              label={t('whose_turn')}
              value={turn}
              options={[
                ...turns.map(person => ({value: person.id, label: person.me ? t('me') : person.name})),
                {value: 'nobody', label: t('nobody_yet')},
              ]}
              onChange={setTurn}
            />
          </section>
        )}
        {!!order.length && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-muted">{t('put_them')}</h3>
            <ChoiceChips
              label={t('put_them')}
              value={where}
              options={[
                {value: 'end', label: t('at_end')},
                {value: 'top', label: t('on_top')},
              ]}
              onChange={setWhere}
            />
          </section>
        )}
        <AudienceLine projectName={projectName} />
      </form>
    </Sheet>
  );
}

/** The trash of the project the list shows: to-dos moved there, each opening its details, where Restore is. */
export function MemberTrash({me, onMe}: {me: MemberMe; onMe: () => void}) {
  const {t} = useWords();
  const project = pickProject(me, readUi().project);
  const [page, setPage] = React.useState<MemberTaskPage | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [open, setOpen] = React.useState<string | null>(null);
  const [version, setVersion] = React.useState(0);
  React.useEffect(() => {
    if (!project) return;
    let live = true;
    memberApi.tasks({project, trash: true}).then(
      value => live && setPage(value),
      error => live && problem(error) && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [project, version]);
  const board = page ? {statuses: page.statuses ?? [], columns: page.columns ?? []} : emptyBoard;
  const projectName = me.projects.find(item => item.id === project)?.name ?? '';
  return (
    <section className="mx-auto max-w-2xl space-y-3 px-4 pb-6">
      <div>
        <h1 className="text-xl font-semibold">{t('filter_trash')}</h1>
        <p className="text-[13px] text-muted" dir="auto">
          {projectName}
        </p>
      </div>
      {failed && <p className="text-sm text-bad">{t('failed')}</p>}
      {!page && !failed && project && <Skeleton className="h-24 w-full rounded-2xl" />}
      {page && !page.tasks.length && <p className="py-6 text-center text-sm text-muted">{t('no_tasks')}</p>}
      {!!page?.tasks.length && (
        <ul className="overflow-hidden rounded-2xl border border-line bg-surface">
          {page.tasks.map(task => (
            <ListRow
              key={task.id}
              task={task}
              board={board}
              me={undefined}
              place={null}
              count={0}
              write={false}
              movable={false}
              onOpen={() => setOpen(task.id)}
              onMove={() => {}}
              onChanged={() => setVersion(value => value + 1)}
              onMe={onMe}
            />
          ))}
        </ul>
      )}
      {open && (
        <MemberTaskDrawer
          key={open}
          id={open}
          me={me}
          board={board}
          onClose={() => setOpen(null)}
          onOpen={setOpen}
          onChanged={() => setVersion(value => value + 1)}
          onMe={onMe}
        />
      )}
    </section>
  );
}
