/**
 * The members' app's one list (ADR-0452), as a page of cards (ADR-0454): one line that says what waits on the member,
 * three numbers that also switch what shows (the open to-dos, the member's turn, what is done), then the list itself,
 * numbered P1 down in the order it was put in here or by the newest to-do list a group posted, each to-do with whose
 * turn it is and its stage. A tick finishes one, its handle moves it (hold and drag, or the arrow keys), Hand on gives
 * the member's turn to someone else, and Add to-dos takes a whole list, one per line. Done this week and the backlog
 * fold away under the list. Tapping a to-do opens a short sheet to hand the turn on, change its stage or move it, with
 * All details for the rest. Statuses go by the names the owner gave them, and people by their Telegram names.
 */
import * as React from 'react';
import {ArrowDown, ArrowUp, CalendarClock, ChevronRight, Eye, GripVertical, Plus, X} from 'lucide-react';
import type {
  MemberDetail,
  MemberMe,
  MemberTask,
  MemberTaskPage,
  MemberTaskQuery,
  MemberTurnPerson,
} from '../../src/member-app-wire';
import {todoLines} from '../../src/todo-lines';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {Checkbox} from '@/components/ui/checkbox';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Item, ItemActions, ItemContent, ItemMedia} from '@/components/ui/item';
import {Skeleton} from '@/components/ui/skeleton';
import {Textarea} from '@/components/ui/textarea';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {cn} from '../lib/utils';
import {memberApi, operationId} from './api';
import {readUi, writeUi} from './launch';
import {MemberTaskDrawer, historyLines} from './drawer';
import {Action, ChoiceChips, ChoiceRow, FormField, Nothing, PartTitle, PickerButton, SectionCard} from './parts';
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

/** A day on this phone, `ahead` days from today, as the day a due date is compared with. */
function dayFrom(ahead = 0): string {
  const now = new Date();
  now.setDate(now.getDate() + ahead);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}
const WEEK = 7 * 24 * 3600 * 1000;
/** How many of these open to-dos are past their day. */
const lateCount = (tasks: MemberTask[]) => tasks.filter(task => task.due_on && task.due_on < dayFrom()).length;

/** A stage's dot: the open stages take blue, violet and amber in the board's order, done takes green. */
function stageDot(task: MemberTask, board: Board): string {
  if (task.state === 'done') return 'bg-emerald-500';
  if (task.state === 'dropped') return 'bg-muted-foreground/40';
  const open = board.statuses.filter(status => status.state === 'open');
  const at = Math.max(
    0,
    open.findIndex(status => status.id === task.status),
  );
  return ['bg-sky-500', 'bg-violet-500', 'bg-amber-500'][at % 3]!;
}

/** Whether it is the member's turn on a task: one of its assignees is them. */
const onMyTurn = (task: MemberTask, me: MemberTurnPerson | undefined) =>
  !!me && task.assignees.some(person => person.id === me.id);

export function MemberList({
  me,
  focus,
  onMe,
  menu,
}: {
  me: MemberMe;
  focus: ListFocus;
  onMe: () => void;
  /** The member's round menu button, which the page's heading row ends with. */
  menu: React.ReactNode;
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
          <h1 className="text-xl font-semibold tracking-tight">{t('list_title')}</h1>
          {menu}
        </div>
        <p className="text-sm text-muted-foreground">{t('no_boards')}</p>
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
  const lateOpen = lateCount(listed),
    lateTurn = lateCount(onTurn);
  const dueSoon = listed.filter(task => task.due_on && task.due_on >= dayFrom() && task.due_on <= dayFrom(6)).length;
  /** One line that says what waits on the member, from the numbers below it. */
  const late = (count: number) => (count ? ' ' + (count === 1 ? t('sum_late_one') : t('sum_late_many', {count})) : '');
  const openLine =
    listed.length === 0
      ? t('sum_open_none')
      : listed.length === 1
        ? t('sum_open_one')
        : t('sum_open_many', {count: listed.length});
  const summary = !mine
    ? openLine + late(lateOpen)
    : !onTurn.length
      ? t('sum_turn_none') + ' ' + openLine
      : (onTurn.length === 1 ? t('sum_turn_one') : t('sum_turn_many', {count: onTurn.length})) + late(lateTurn);
  const tiles: Tile[] = [
    {
      value: 'all',
      label: t('pill_open'),
      count: listed.length,
      note: lateOpen
        ? t('tile_late', {count: lateOpen})
        : dueSoon
          ? t('tile_due_week', {count: dueSoon})
          : t('tile_none_late'),
      tone: lateOpen ? 'bad' : undefined,
    },
    ...(mine
      ? [
          {
            value: 'turn' as const,
            label: t('pill_turn'),
            count: onTurn.length,
            note: lateTurn ? t('tile_late', {count: lateTurn}) : onTurn.length ? t('tile_on_you') : t('tile_clear'),
            tone: lateTurn ? ('bad' as const) : onTurn.length ? undefined : ('good' as const),
          },
        ]
      : []),
    {
      value: 'done',
      label: t('pill_done'),
      count: thisWeek.length,
      note: t('tile_this_week'),
      tone: thisWeek.length ? 'good' : undefined,
    },
  ];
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
      // On the member's own turn, the line hands it on: only where that is what the list is about.
      handTo={write && pill === 'turn' && index !== null ? turns : null}
      onOpen={() => setOpen(task.id)}
      onMove={to => move(task.id, to)}
      onChanged={refresh}
      onMe={onMe}
    />
  );
  const listName = t(pill === 'all' ? 'list_title' : pill === 'turn' ? 'pill_turn' : 'pill_done');
  return (
    <div className="relative mx-auto flex h-full w-full max-w-2xl flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pt-3 pb-24">
        <header className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              {me.projects.length > 1 ? (
                <>
                  <h1 className="sr-only">{t('list_title')}</h1>
                  <PickerButton label={t('pick_project', {project: projectName})} onClick={() => setPicking(true)}>
                    {projectName}
                  </PickerButton>
                </>
              ) : (
                <h1 className="flex h-10 items-center truncate text-xl font-semibold tracking-tight" dir="auto">
                  {projectName}
                </h1>
              )}
            </div>
            {menu}
          </div>
          {page ? (
            <p className="text-[15px] leading-snug text-pretty">{summary}</p>
          ) : (
            !failed && <Skeleton className="h-5 w-56" />
          )}
        </header>
        <Tiles label={t('show')} value={pill} tiles={tiles} loading={!page} onChange={setPill} />
        {filtered && (
          <Button
            variant="secondary"
            size="sm"
            aria-label={t('filter_remove', {name: groupName})}
            onClick={() => setGroup('')}
            className="max-w-full rounded-full"
          >
            <span className="truncate" dir="auto">
              {groupName}
            </span>
            <X aria-hidden />
          </Button>
        )}
        {!write && (
          <Alert>
            <Eye aria-hidden />
            <AlertDescription>{t('read_only_line')}</AlertDescription>
          </Alert>
        )}
        <section aria-label={projectName} className="space-y-4">
          {failed && <p className="text-sm text-destructive">{t('failed')}</p>}
          {!page && !failed && <Skeleton className="h-40 w-full rounded-xl" />}
          {page && (
            <SectionCard title={listName} count={shown.length}>
              {shown.length ? (
                <ol aria-label={listName}>
                  {shown.map(task => row(task, pill === 'done' ? null : listed.indexOf(task)))}
                </ol>
              ) : (
                <Nothing>{t(pill === 'turn' ? 'none_on_turn' : pill === 'done' ? 'no_done' : 'no_todos')}</Nothing>
              )}
            </SectionCard>
          )}
          {current?.next && (
            <Action variant="outline" className="w-full" busy={more} onClick={() => void showMore()}>
              {t('show_more')}
            </Action>
          )}
          {movable && listed.length > 1 && <p className="px-1 text-xs text-muted-foreground">{t('drag_hint')}</p>}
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
                  <li className="px-4 py-3 text-sm text-muted-foreground">{t('no_tasks')}</li>
                )}
              </Fold>
            </>
          )}
        </section>
      </div>
      {write && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <Button
            size="lg"
            onClick={() => setAdding(true)}
            className="pointer-events-auto h-12 rounded-full px-6 text-[15px] shadow-lg"
          >
            <Plus className="size-5" aria-hidden />
            {t('add_todos')}
          </Button>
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

/** One number of the page: what it counts, the count, and a few words under it. */
type Tile = {value: Pill; label: string; count: number; note: string; tone?: 'bad' | 'good'};
/** The page's numbers, side by side. Each is also the switch for what the list shows: the chosen one is outlined. */
function Tiles({
  label,
  value,
  tiles,
  loading,
  onChange,
}: {
  label: string;
  value: Pill;
  tiles: Tile[];
  loading: boolean;
  onChange: (value: Pill) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      role="radiogroup"
      aria-label={label}
      variant="outline"
      spacing={2}
      value={value}
      onValueChange={next => next && onChange(next as Pill)}
      className={cn('grid w-full', tiles.length === 3 ? 'grid-cols-3' : 'grid-cols-2')}
    >
      {tiles.map(tile => (
        <ToggleGroupItem
          key={tile.value}
          value={tile.value}
          className="h-auto w-full flex-col items-start justify-start gap-1.5 rounded-xl bg-card p-3 text-left whitespace-normal hover:bg-card hover:text-foreground data-[state=on]:border-primary data-[state=on]:bg-card data-[state=on]:ring-1 data-[state=on]:ring-primary"
        >
          <span className="text-xs font-normal text-muted-foreground">{tile.label}</span>
          {loading ? (
            <Skeleton className="h-6 w-8" />
          ) : (
            <span className="text-2xl leading-none font-semibold tabular-nums">{tile.count}</span>
          )}
          <span
            className={cn(
              'text-xs leading-tight font-normal text-muted-foreground',
              !loading && tile.tone === 'bad' && 'text-destructive',
              !loading && tile.tone === 'good' && 'text-emerald-600 dark:text-emerald-400',
            )}
          >
            {loading ? '\u00a0' : tile.note}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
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
    <section aria-label={title}>
      <Collapsible open={open} onOpenChange={onToggle}>
        <Card className="gap-0 overflow-hidden py-0 shadow-xs">
          <CollapsibleTrigger className="flex min-h-11 w-full items-center gap-2 px-4 py-2 text-sm font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            {title}
            {count !== undefined && (
              <Badge variant="secondary" className="tabular-nums">
                {count}
              </Badge>
            )}
            <ChevronRight
              className={cn('ml-auto size-4 text-muted-foreground transition-transform', open && 'rotate-90')}
              aria-hidden
            />
          </CollapsibleTrigger>
          <CollapsibleContent>
            {note && <p className="px-4 pb-2.5 text-xs text-muted-foreground">{note}</p>}
            <ul className="border-t">{children}</ul>
          </CollapsibleContent>
        </Card>
      </Collapsible>
    </section>
  );
}

/** Whose turn a to-do is, as a small badge: Your turn first, else the first name and how many more. */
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
    <Badge
      variant={mineToo ? 'default' : 'secondary'}
      aria-label={t('turn_of', {people: everyone.join(', ')})}
      className="max-w-[11rem]"
    >
      <span className="truncate" dir="auto" aria-hidden>
        {first}
      </span>
      {more > 0 && <span aria-hidden>+{more}</span>}
    </Badge>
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
  handTo,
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
  /** The people the member's own turn can go to from the line (Hand on); null where the line offers none. */
  handTo?: MemberTurnPerson[] | null;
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
  /** One change from the line itself: says so, and the list is read again either way. */
  const change = async (patch: Record<string, unknown>, said: string) => {
    setBusy(true);
    try {
      await memberApi.update(task.id, {operation_id: operationId(), expected_version: task.version, patch});
      toast(said);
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
  const tick = () => change({state: open ? 'done' : 'open'}, t(open ? 'finished' : 'reopened'));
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
  const others = (handTo ?? []).filter(person => !person.me);
  const hands = !!handTo && open && onMyTurn(task, me);
  return (
    <Item
      asChild
      size="sm"
      className={cn(
        'flex-nowrap gap-1 rounded-none border-x-0 border-t-0 border-border py-1.5 pr-2 pl-1.5 last:border-b-0',
        dragging && 'relative z-10 bg-card shadow-lg',
      )}
    >
      <li ref={line}>
        {write && !task.trashed && task.state !== 'dropped' ? (
          <ItemMedia className="size-9">
            <Checkbox
              checked={!open}
              disabled={busy}
              onCheckedChange={() => void tick()}
              aria-label={t(open ? 'tick_finish' : 'tick_reopen', {title: task.title})}
              className="relative size-5 rounded-full after:absolute after:-inset-2"
            />
          </ItemMedia>
        ) : (
          <span className="w-2.5 shrink-0" />
        )}
        <ItemContent className="min-w-0">
          <button
            type="button"
            onClick={onOpen}
            className="flex min-w-0 flex-col items-start gap-1.5 rounded-sm py-1 text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <span className="flex w-full min-w-0 items-baseline gap-2">
              {place !== null && (
                <span
                  className="shrink-0 font-mono text-xs text-muted-foreground"
                  aria-label={t('place_name', {place: place + 1})}
                >
                  P{place + 1}
                </span>
              )}
              <span
                className={cn(
                  'min-w-0 text-[15px] leading-snug font-medium break-words',
                  !open && 'font-normal text-muted-foreground line-through',
                )}
                dir="auto"
              >
                {task.title}
              </span>
            </span>
            <span className="flex flex-wrap items-center gap-1.5">
              <TurnPill task={task} me={me} />
              <Badge variant="outline" className="gap-1.5 font-normal text-muted-foreground">
                <span className={cn('size-1.5 shrink-0 rounded-full', stageDot(task, board))} aria-hidden />
                <span dir="auto">{statusName(task, board, t)}</span>
              </Badge>
              {due && open && (
                <span
                  className={cn(
                    'inline-flex items-center gap-1 text-xs',
                    task.due_on! < dayFrom() ? 'text-destructive' : 'text-muted-foreground',
                  )}
                >
                  <CalendarClock className="size-3" aria-hidden /> {due}
                </span>
              )}
            </span>
          </button>
        </ItemContent>
        {(hands || movable) && (
          <ItemActions className="gap-0.5">
            {hands && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    aria-label={t('hand_on_of', {title: task.title})}
                    className="rounded-full"
                  >
                    {t('hand_on')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    {t('whose_turn')}
                  </DropdownMenuLabel>
                  {others.map(person => (
                    <DropdownMenuItem
                      key={person.id}
                      className="min-h-9"
                      onSelect={() => void change({assignees: [person.id]}, t('turn_set', {name: person.name}))}
                    >
                      <span className="truncate" dir="auto">
                        {person.name}
                      </span>
                    </DropdownMenuItem>
                  ))}
                  {!!others.length && <DropdownMenuSeparator />}
                  <DropdownMenuItem
                    className="min-h-9"
                    onSelect={() => void change({assignees: []}, t('turn_cleared'))}
                  >
                    {t('nobody_yet')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {movable && (
              <Button
                variant="ghost"
                size="icon"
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
                className="cursor-grab touch-none text-muted-foreground active:cursor-grabbing"
              >
                <GripVertical aria-hidden />
              </Button>
            )}
          </ItemActions>
        )}
      </li>
    </Item>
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
          <Button variant="outline" onClick={onDetails}>
            {t('all_details')}
          </Button>
          {write && shown.state !== 'dropped' && (
            <Action
              busy={busy}
              onClick={() =>
                void change(
                  {state: shown.state === 'open' ? 'done' : 'open'},
                  t(shown.state === 'open' ? 'finished' : 'reopened'),
                )
              }
            >
              {t(shown.state === 'open' ? 'mark_done' : 'reopen')}
            </Action>
          )}
        </>
      }
    >
      <div className="space-y-5">
        <p className="text-xs text-muted-foreground" dir="auto">
          {[place >= 0 ? `P${place + 1}` : '', projectName, shown.group ? groupTitle(me, shown.group, t) : '']
            .filter(Boolean)
            .join(' · ')}
        </p>
        <section className="space-y-2">
          <PartTitle>{t('whose_turn')}</PartTitle>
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
            <p className="text-sm text-muted-foreground">{t('no_turns')}</p>
          )}
        </section>
        {!!stages.length && (
          <section className="space-y-2">
            <PartTitle>{t('stage')}</PartTitle>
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
              <PartTitle>{t('place')}</PartTitle>
              <p className="text-sm tabular-nums">{t('place_of', {place: place + 1, count})}</p>
            </div>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label={t('move_up')}
                disabled={place === 0}
                onClick={() => onMove(place - 1)}
              >
                <ArrowUp aria-hidden />
              </Button>
              <Button
                variant="outline"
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
            <PartTitle>{t('field_notes')}</PartTitle>
            <Plain text={task.notes} className="text-sm" />
          </section>
        )}
        {!!latest.length && (
          <section className="space-y-2">
            <PartTitle>{t('history')}</PartTitle>
            <ul className="space-y-2">
              {latest.map((entry, index) => (
                <li key={entry.id ?? index} className="text-sm">
                  <p>{historyLines(entry.changes, t).join(' · ') || t('h_changed', {fields: t('f_details')})}</p>
                  <p className="text-xs text-muted-foreground">
                    {actorName(entry.actor, t)} · {moment(entry.at)}
                  </p>
                  {entry.why && <p className="text-xs text-muted-foreground">{t('history_why', {why: entry.why})}</p>}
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
        <Action size="lg" type="submit" form="member-add-todos" busy={busy} disabled={!lines.length} className="w-full">
          {lines.length === 1 ? t('add_count_one') : t('add_count_many', {count: lines.length})}
        </Action>
      }
    >
      <form id="member-add-todos" onSubmit={submit} className="space-y-5">
        <FormField label={t('todos_lines')} htmlFor="member-todos" error={error}>
          <Textarea
            id="member-todos"
            dir="auto"
            autoFocus
            rows={5}
            value={text}
            onChange={event => setText(event.target.value)}
            aria-describedby="member-todos-hint"
            className="min-h-28"
          />
          <p id="member-todos-hint" className="text-xs text-muted-foreground">
            {t('todos_hint')}
          </p>
        </FormField>
        {!!turns.length && (
          <section className="space-y-2">
            <PartTitle>{t('whose_turn')}</PartTitle>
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
            <PartTitle>{t('put_them')}</PartTitle>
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
    <section className="mx-auto max-w-2xl space-y-4 px-4 pt-1 pb-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('filter_trash')}</h1>
        <p className="text-sm text-muted-foreground" dir="auto">
          {projectName}
        </p>
      </div>
      {failed && <p className="text-sm text-destructive">{t('failed')}</p>}
      {!page && !failed && project && <Skeleton className="h-24 w-full rounded-xl" />}
      {page && (
        <Card className="gap-0 overflow-hidden py-0 shadow-xs">
          {page.tasks.length ? (
            <ul>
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
          ) : (
            <Nothing>{t('no_tasks')}</Nothing>
          )}
        </Card>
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
