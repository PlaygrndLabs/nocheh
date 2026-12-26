/** Tasks as the owner API returns them, and small helpers the Tasks pages share. */
import type {Tone} from '../../ui/status';

export type TaskState = 'open' | 'done' | 'dropped';
export type Person = {id: string; name: string};
export type LinkedTask = {id: string; title: string; state: TaskState; project_id: string | null};
export type Actor = {kind: 'owner'} | {kind: 'member'; name?: string} | {kind: 'nocheh'};
export type Repeat = {
  every: number;
  unit: 'day' | 'week' | 'month' | 'year';
  weekdays?: number[];
  from: 'due' | 'done';
};
export type Attachment =
  {kind: 'message'; id: string; url: null; title: string} | {kind: 'link'; id: null; url: string; title: string};
/**
 * One reminder as the owner sees it (ADR-0255): whether the owner or one of their members set it, and `source`, the
 * "Set by" line Telegram shows above it, rendered by the server from the owner's reminder lines; null when it was set in
 * the owner's private chat or the dashboard. 'failed' is one Telegram refused.
 */
export type Reminder = {
  at: string;
  state: 'pending' | 'sending' | 'sent' | 'uncertain' | 'skipped' | 'failed';
  set_by: 'owner' | 'person';
  source: string | null;
};
export type Task = {
  id: string;
  title: string;
  notes: string;
  status: string;
  state: TaskState;
  priority: number;
  start_on: string | null;
  start_time: string | null;
  due_on: string | null;
  due_time: string | null;
  repeat: Repeat | null;
  repeated_to: string | null;
  parent_id: string | null;
  project_id: string | null;
  /** When it joined its project's list; that project's chats see its comments and history only from then. */
  project_since: string | null;
  group_id: string | null;
  /** It tracks its topic (or group): the one row the Topics tab shows for it (ADR-0393). */
  tracks_topic: boolean;
  /** Why Telegram refused the topic's rename, when it did: 'no_permission' or 'refused' (ADR-0394). */
  topic_problem?: string | null;
  tags: string[];
  /** The branches its work is on, as people named them (ADR-0400). */
  branches: string[];
  properties: Record<string, unknown>;
  external: Record<string, string>;
  people: Person[];
  assignees: Person[];
  subtasks: {open: number; total: number};
  blocked_by: LinkedTask[];
  reminders: Reminder[];
  attachments: Attachment[];
  comments: number;
  /** Where it was added: the dashboard, a chat with Nocheh, a repeat of a finished task, or the members' app (ADR-0265). */
  origin: 'dashboard' | 'chat' | 'repeat' | 'app';
  created_by: Actor;
  finished_by: Actor | null;
  revision: number;
  created_at: string;
  updated_at: string;
  done_at: string | null;
  archived_at: string | null;
  deleted_at: string | null;
};
/** One task opened on its own, with what sits under it, its links, comments and history. */
export type Detail = Omit<Task, 'subtasks' | 'comments'> & {
  parent: {id: string; title: string; state: TaskState} | null;
  subtasks: Task[];
  blocking: LinkedTask[];
  related: LinkedTask[];
  duplicate_of: LinkedTask[];
  duplicates: LinkedTask[];
  comments: {id: string; body: string; author: Actor; origin: string; created_at: string}[];
  /** `undo`: this change can be put back on its own; `restore`: the task can go back to how it was right after it. */
  activity: {
    id: string;
    at: string;
    actor: Actor;
    origin: string;
    changes: Record<string, any>;
    /** Auto update's one-line reason for its change (ADR-0433). */
    why?: string;
    /** The message auto update read for its change: who wrote it and the group it was sent in (ADR-0433). */
    message?: {event: string; from: string | null; by: 'owner' | 'person'; place: string | null};
    /** The push or pull request it read instead of a message (ADR-0458). */
    code?: CodeSource;
    undo?: boolean;
    restore?: boolean;
  }[];
  /** How many tasks sit under it at every level, archived and in the trash too; a move takes them all. */
  descendants?: number;
  /** What the project's repository last said about the branches the task names, and the branches nobody named yet
   * (ADR-0400). Null when the task names none and its project has no repository. */
  code: TaskCode | null;
};
export type CodeBranch = {
  name: string;
  push: {at: string; by: string | null; title: string | null; commits: number | null} | null;
  merge: {
    id: number;
    title: string | null;
    state: 'opened' | 'merged' | 'closed';
    url: string | null;
    at: string | null;
  } | null;
};
export type TaskCode = {branches: CodeBranch[]; choices: string[]};
/** The push or pull request that moved a task (ADR-0458); `by` is the name GitLab or GitHub shows, when known. */
export type CodeSource = {
  kind: 'push' | 'merge_request' | 'pull_request';
  repo: string;
  branch: string;
  number?: number;
  what: string;
  url?: string;
  by?: string | null;
};
const codeEvents: Record<string, string> = {
  draft: 'made a draft',
  ready: 'marked ready',
  requested: 'review asked for',
  changes_requested: 'changes asked for',
};
/** In words: "push to feature/login in site by Sam Reed", "pull request #12 in site, merged by Sam Reed". */
export function codeWords(code: CodeSource): string {
  const repo = code.repo ? ` in ${code.repo}` : '',
    by = code.by ? ` by ${code.by}` : '';
  if (code.kind === 'push') return `push to ${code.branch}${repo}${by}`;
  const name = code.kind === 'pull_request' ? `pull request #${code.number}` : `merge request !${code.number}`;
  return `${name}${repo}, ${codeEvents[code.what] ?? code.what}${by}`;
}
/** Where its link leads. */
export const codeHost = (code: CodeSource): string => (code.kind === 'pull_request' ? 'GitHub' : 'GitLab');

/** Where a comment or a history entry was written, after its author: nothing for the dashboard. */
export const originPlace = (origin: string): string =>
  origin === 'chat' ? 'in chat' : origin === 'app' ? 'in the members’ app' : '';

export type StatusCategory = 'not_started' | 'active' | 'done' | 'cancelled';
export type TaskStatus = {id: string; name: string; category: StatusCategory; color: Tone};
export type PropertyType = 'text' | 'number' | 'select' | 'multi_select' | 'date' | 'checkbox' | 'url' | 'person';
export type TaskProperty = {
  id: string;
  name: string;
  type: PropertyType;
  options: {id: string; name: string; color: Tone}[];
  /** Project chats see this column on their project's tasks; otherwise it is private to the owner. */
  shared?: boolean;
};
export type TaskSettings = {
  statuses: TaskStatus[];
  priorities: {level: number; name: string; color: Tone}[];
  properties: TaskProperty[];
  time_zone: string;
  /** Each project's own stages, by project id; a project not listed uses `statuses` (ADR-0392). */
  project_statuses?: Record<string, TaskStatus[]>;
  /** A tracked topic's stage shows at the end of its Telegram topic name (ADR-0394); on unless the owner turns it off. */
  topic_names?: boolean;
  /** Nocheh keeps a project's tasks current from its groups' messages (ADR-0395); off until the owner turns it on. */
  auto_update?: boolean;
  /** After how many quiet days a project's open task moves to the backlog (ADR-0410); 0 keeps every task current. */
  current_days?: number;
  /** The language auto update writes titles in, such as "English" (ADR-0427); empty keeps each message's language. */
  title_language?: string;
};
/** A list: 'personal', or a project's own list, with the groups and topics that see it. */
export type Scope = {id: string; name: string | null; state?: 'active' | 'archived'; open: number; chats?: string[]};
export type TaskPage = {
  tasks: Task[];
  next: string | null;
  /** `open` counts the current part of each list; `backlog` the open tasks that left it (ADR-0410). */
  counts: Record<TaskState | 'today' | 'upcoming' | 'backlog' | 'archive' | 'trash', number>;
  scopes: Scope[];
  tags: {name: string; open: number}[];
  settings: TaskSettings;
  today: string;
};

/** The lists a task can be added to: an archived project takes none, and shows apart from the others. */
export const liveScopes = (scopes: Scope[]) => scopes.filter(scope => scope.state !== 'archived');
export const archivedScopes = (scopes: Scope[]) => scopes.filter(scope => scope.state === 'archived');

export const scopeName = (scope: Scope | undefined) =>
  !scope ? 'Personal' : scope.id === 'personal' ? 'Personal' : scope.name || 'Project';

/** A moment's day on the owner's own calendar, YYYY-MM-DD. */
export function localDay(moment: string | Date): string {
  const at = new Date(moment);
  return new Date(at.getTime() - at.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export const localToday = (): string => localDay(new Date());

/** A calendar day such as "Fri 4 Jan", with the year only when it isn't this year. */
export function day(value: string): string {
  const date = new Date(value + 'T12:00:00');
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === new Date().getFullYear() ? {} : {year: 'numeric'}),
  });
}

export function addDays(value: string, days: number): string {
  return new Date(Date.parse(value + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
}

export const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const units = {day: ['day', 'days'], week: ['week', 'weeks'], month: ['month', 'months'], year: ['year', 'years']};
/** "Every week on Mon, Thu" or "Every 2 days after it is done". */
export function repeatText(repeat: Repeat): string {
  const [one, many] = units[repeat.unit];
  let text = repeat.every === 1 ? `Every ${one}` : `Every ${repeat.every} ${many}`;
  if (repeat.weekdays?.length) text += ' on ' + repeat.weekdays.map(index => weekdayNames[index]).join(', ');
  if (repeat.from === 'done') text += ' after it is done';
  return text;
}

export function actorName(actor: Actor | null | undefined): string {
  if (!actor || actor.kind === 'owner') return 'You';
  if (actor.kind === 'nocheh') return 'Nocheh';
  return actor.name || 'Someone in the chat';
}

/** The statuses a task of this list picks from: the project's own stages when it has them, else the owner's statuses.
 * `project` is a project id; a personal task has none. */
export const statusesOf = (settings: TaskSettings | undefined, project: string | null | undefined): TaskStatus[] =>
  (project && project !== 'personal' && project !== 'all' && settings?.project_statuses?.[project]) ||
  settings?.statuses ||
  [];
/** A status by its id: in the task's own list first, then wherever it is named, for history of a list the task left. */
export const statusOf = (settings: TaskSettings | undefined, id: string, project?: string | null) =>
  [
    ...statusesOf(settings, project),
    ...(settings?.statuses ?? []),
    ...Object.values(settings?.project_statuses ?? {}).flat(),
  ].find(status => status.id === id);
/** The columns of a board of one list, or of every list together, and the one a task stands in. */
export function boardColumns(settings: TaskSettings, scope: string) {
  const columns = statusesOf(settings, scope).filter(status => status.category !== 'cancelled');
  return {
    columns,
    /** A task of a list with other stages sits in the first column of the same kind as its own stage. */
    columnOf: (task: Task) =>
      columns.find(column => column.id === task.status)?.id ??
      columns.find(column => column.category === statusOf(settings, task.status, task.project_id)?.category)?.id,
    /**
     * The stage of the task's own list that a column means for it: the same one, else its first of the column's kind. Null
     * where its list has no such stage and the task is in one of that kind already, which it would only lose.
     */
    stageIn: (task: Task, column: string): string | null => {
      const own = statusesOf(settings, task.project_id),
        kind = columns.find(item => item.id === column)?.category;
      if (own.some(item => item.id === column)) return column;
      if (own.find(item => item.id === task.status)?.category === kind) return null;
      return own.find(item => item.category === kind)?.id ?? null;
    },
  };
}
/**
 * Tasks of several lists: list after list as the lists stand, each in its own order (ADR-0525), then the closed ones as
 * they came. A task's place is one in its own list, so tasks of two lists have no order between them.
 */
export function listByList(tasks: Task[], scopes: Scope[]): Task[] {
  const at = new Map(scopes.map((scope, index) => [scope.id, index]));
  const rank = (task: Task) =>
    task.state === 'open' ? (at.get(task.project_id ?? 'personal') ?? scopes.length) : scopes.length + 1;
  return [...tasks].sort((a, b) => rank(a) - rank(b));
}
export const priorityOf = (settings: TaskSettings | undefined, level: number) =>
  settings?.priorities.find(priority => priority.level === level);

/** The ways the Tasks pages list tasks: the dashboard's tabs, which the mini app shares. */
export type TaskView =
  'open' | 'today' | 'upcoming' | 'backlog' | 'board' | 'topics' | 'updates' | 'done' | 'dropped' | 'archive' | 'trash';
/** What each of them asks the owner API for. Open and the board hold the current part of a list; a project's open
 * tasks that were left alone for long are under Backlog (ADR-0410). All three stand in the list's own order, as someone
 * dragged it (ADR-0525). */
export const taskQueries: Record<TaskView, string> = {
  open: 'state=open&parent=top&sort=listed&focus=current',
  today: 'state=open&when=today',
  upcoming: 'state=open&when=upcoming',
  backlog: 'state=open&parent=top&sort=listed&focus=backlog',
  board: 'state=all&parent=top&sort=listed&focus=current',
  topics: 'state=all&parent=top&topics=1&sort=priority',
  // The Updates tab lists what auto update read, not tasks; the page still asks for its lists and settings.
  updates: 'state=open&parent=top',
  done: 'state=done&parent=top',
  dropped: 'state=dropped&parent=top',
  archive: 'state=all&in=archive&parent=top',
  trash: 'state=all&in=trash&parent=top',
};
export const emptyTasks: Record<TaskView, string> = {
  open: 'Nothing to do',
  today: 'Nothing due today',
  upcoming: 'Nothing coming up in the next two weeks',
  backlog: 'Nothing in the backlog',
  board: 'Nothing on the board',
  topics: 'No topic is tracked',
  updates: 'Nothing has changed yet',
  done: 'No done tasks',
  dropped: 'No dropped tasks',
  archive: 'Nothing archived',
  trash: 'The trash is empty',
};

/** The day a task shows under in Upcoming: the first of its start and due days still ahead. */
export const upcomingDay = (task: Task, today: string) =>
  [task.start_on, task.due_on].filter((value): value is string => !!value && value > today).sort()[0] ?? today;
