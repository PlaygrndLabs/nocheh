/**
 * Updates: what Nocheh changed in the tasks from group messages, and from pushes and pull requests of a project's code
 * (ADR-0458). Changes lists only what was changed, each with Undo, as its task's history has it. A change it was not
 * sure of (ADR-0395) is left out and asked of nobody (ADR-0433); it waits under Left out: Apply makes it as the owner's
 * own change, Dismiss clears it.
 */
import * as React from 'react';
import {useState} from 'react';
import {Check, GitBranch, MessageSquare, Sparkles, Undo2, X} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {apiGet} from '../../lib/api';
import type {FindChat} from '../../lib/chats-model';
import {refreshResources, useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {Details} from '../../ui/details';
import {Segmented} from '../../ui/form';
import {RowName} from '../../ui/list';
import {Pager} from '../../ui/pager';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {errorWords, useCommand, when} from '../memory/shared';
import {
  codeHost,
  codeWords,
  day,
  localDay,
  localToday,
  addDays,
  priorityOf,
  statusOf,
  type CodeSource,
  type Detail,
  type Scope,
  type TaskSettings,
} from './model';
import {PlacePath, spotOf} from './places';

type Fields = Partial<{
  title: string;
  stage: string;
  priority: number;
  waits_on: string[];
  blocked_by: string[];
  due: string;
  notes: string;
}>;
export type UpdateChange = {
  task: string | null;
  title: string;
  created: boolean;
  fields: Fields;
  why: string;
  problem?: string;
  /** The names of what `fields` holds by id, as the message was read. */
  shown?: Partial<{stage: string; waits_on: string[]; blocked_by: string[]}>;
  resolved?: 'applied' | 'dismissed' | 'superseded';
};
export type UpdateRow = {
  event: string;
  at: string;
  project_id: string | null;
  group_id: string | null;
  applied: UpdateChange[];
  unsure: (UpdateChange & {index: number})[];
  /** The push or pull request it was, when it was no message. */
  code?: CodeSource;
  /** The message it was a reaction on, when only an export lists the reaction. */
  message?: string;
};
export type UpdatePage = {updates: UpdateRow[]; needs: number};

/** Why a change Nocheh was sure of was left out. */
const problems: Record<string, string> = {
  sender_reads_only: 'Its sender may only read tasks.',
  task_moved_on: 'The task moved on after this was sent.',
  task_revision_conflict: 'The task changed at the same moment.',
};

/** One change in words: "Stage: In progress · Waits on: Mira". */
export function changeWords(change: UpdateChange, settings: TaskSettings | undefined, project: string | null): string {
  const {fields, shown} = change;
  const parts: string[] = [];
  if (fields.title !== undefined && !change.created) parts.push(`Title: ${fields.title}`);
  if (fields.stage !== undefined)
    parts.push(`Stage: ${statusOf(settings, fields.stage, project)?.name ?? shown?.stage ?? fields.stage}`);
  if (fields.priority !== undefined)
    parts.push(
      `Priority: ${fields.priority ? (priorityOf(settings, fields.priority)?.name ?? fields.priority) : 'None'}`,
    );
  if (fields.waits_on)
    parts.push(`Waits on: ${(shown?.waits_on ?? fields.waits_on.map(() => 'Someone')).join(', ') || 'Nobody'}`);
  if (fields.blocked_by)
    parts.push(`Blocked by: ${(shown?.blocked_by ?? fields.blocked_by.map(() => 'A task')).join(', ') || 'Nothing'}`);
  if (fields.due !== undefined) parts.push(`Due: ${day(fields.due)}`);
  // Notes say what the task's work is (ADR-0435): the start is enough here, the task shows them whole.
  if (fields.notes !== undefined)
    parts.push(`Notes: ${fields.notes.length > 80 ? fields.notes.slice(0, 79) + '…' : fields.notes}`);
  return parts.join(' · ') || (change.created ? 'Add this task' : '');
}

/** One change of one message, push or pull request, as a row of its own. */
type Entry = {row: UpdateRow; change: UpdateChange & {index?: number}};
type Listed = Entry & {id: string};

/** Whether a line of a task's history was written from what this row read. */
const readFrom = (row: UpdateRow, entry: Detail['activity'][number]) =>
  row.code
    ? !!entry.code &&
      (['kind', 'repo', 'branch', 'number', 'what'] as const).every(key => entry.code![key] === row.code![key])
    : // A reaction an export listed is read on its own, but the history names the message it is on.
      entry.message?.event === (row.message ?? row.event);

/** Undoes what Nocheh changed, as the task's history does. A task that changed again since opens instead, and says so. */
function Undo({row, change, onOpen}: Entry & {onOpen: (task: string) => void}) {
  const command = useCommand();
  const feedback = useFeedback();
  const [reading, setReading] = useState(false);
  const [undone, setUndone] = useState(false);
  const id = change.task!;
  const undo = async () => {
    setReading(true);
    try {
      const task = await apiGet<Detail>('/tasks/' + id);
      const made = task.activity.filter(entry => readFrom(row, entry));
      const entry = made.find(item => item.undo);
      if (entry) {
        const body = {expected_revision: task.revision, activity: entry.id, mode: 'undo'};
        if (!(await command.run(`/tasks/${id}/revert`, body))) return;
        feedback.toast('Change undone.');
      } else if (change.created && task.activity[0]?.changes.created && task.activity[0] === made[0]) {
        // Nothing was there before a task was added, so it goes to the trash, where it can be restored.
        if (!(await command.run('/tasks/' + id, {expected_revision: task.revision, trashed: true}))) return;
        feedback.toast('Task moved to the trash.');
      } else {
        onOpen(id);
        feedback.toast('The task changed again after this. Its history shows what can be undone.');
        return;
      }
      setUndone(true);
    } catch (failure) {
      feedback.toast(errorWords(failure));
    } finally {
      setReading(false);
    }
  };
  if (undone) return <Badge variant="secondary">Undone</Badge>;
  return (
    <>
      <Button
        variant="outline"
        size="xs"
        className="rounded-full"
        disabled={reading || command.busy}
        aria-label={`Undo the change to ${change.title}`}
        onClick={() => void undo()}
      >
        <Undo2 aria-hidden /> Undo
      </Button>
      {command.error && <p className="mt-1 text-xs text-destructive">{command.error}</p>}
    </>
  );
}

/** Apply or dismiss a guess. */
function Answer({row, change}: Entry) {
  const command = useCommand();
  const feedback = useFeedback();
  const answer = async (action: 'apply' | 'dismiss') => {
    if (await command.run('/tasks/updates/' + row.event, {index: change.index, action}))
      feedback.toast(action === 'apply' ? `${change.title} is updated.` : 'Dismissed. The task stays as it is.');
  };
  return (
    <>
      <div className="flex justify-end gap-1.5">
        <Button
          variant="outline"
          size="xs"
          className="rounded-full"
          disabled={command.busy}
          aria-label={`Apply the change to ${change.title}`}
          onClick={() => void answer('apply')}
        >
          <Check aria-hidden /> Apply
        </Button>
        <Button
          variant="outline"
          size="xs"
          className="rounded-full"
          disabled={command.busy}
          aria-label={`Dismiss the change to ${change.title}`}
          onClick={() => void answer('dismiss')}
        >
          <X aria-hidden /> Dismiss
        </Button>
      </div>
      {command.error && <p className="mt-1 text-xs text-destructive">{command.error}</p>}
    </>
  );
}

function ChangeRow({
  row,
  change,
  settings,
  scope,
  find,
  onOpen,
}: Entry & {
  settings: TaskSettings | undefined;
  /** Its project, where the page shows every list. */
  scope: Scope | null;
  find: FindChat;
  onOpen: (task: string) => void;
}) {
  const problem = change.problem ? (problems[change.problem] ?? 'The task list refused it.') : '';
  const code = row.code && codeWords(row.code);
  const mark = 'inline-flex items-center gap-1 link';
  return (
    <TableRow>
      <TableCell className="py-2 align-top stacked:min-w-0 stacked:flex-1 stacked:basis-1/2">
        {change.task ? (
          <RowName onClick={() => onOpen(change.task!)} className="font-normal">
            {change.title}
          </RowName>
        ) : (
          <span className="break-words" dir="auto">
            {change.title}
          </span>
        )}
        {change.created && <span className="ml-2 text-xs whitespace-nowrap text-muted-foreground">New task</span>}
      </TableCell>
      <TableCell className="py-2 align-top stacked:order-1 stacked:w-full">
        <p className="break-words" dir="auto">
          {changeWords(change, settings, row.project_id)}
        </p>
        <p className="mt-0.5 text-xs break-words text-muted-foreground" dir="auto">
          {change.why}
        </p>
        {problem && <p className="mt-0.5 text-xs text-warning">{problem}</p>}
      </TableCell>
      <TableCell className="py-2 align-top text-xs text-muted-foreground stacked:order-1 stacked:flex stacked:w-full stacked:flex-wrap stacked:gap-x-2">
        {/* Each group of a project reads a push or a pull request with its own chat, so the group is named too. */}
        {code && (
          <p className="break-words" dir="auto">
            {code[0]!.toUpperCase() + code.slice(1)}
          </p>
        )}
        {(scope || row.group_id) && <PlacePath scope={scope} space={row.group_id} find={find} className="block" />}
        <p className="mt-0.5 flex flex-wrap gap-x-2 stacked:mt-0">
          <span className="tabular-nums">
            {new Date(row.at).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'})}
          </span>
          {!row.code ? (
            <a className={mark} href={href('messages', {source: row.message ?? row.event})}>
              <MessageSquare className="size-3" aria-hidden /> Open the message
            </a>
          ) : (
            row.code.url && (
              <a className={mark} href={row.code.url} target="_blank" rel="noreferrer">
                <GitBranch className="size-3" aria-hidden /> Open on {codeHost(row.code)}
              </a>
            )
          )}
        </p>
      </TableCell>
      <TableCell className="py-2 text-right align-top">
        {change.resolved === 'applied' ? (
          <StatusBadge tone="good">Applied by you</StatusBadge>
        ) : change.resolved === 'dismissed' ? (
          <Badge variant="secondary">Dismissed</Badge>
        ) : change.resolved === 'superseded' ? (
          <Badge variant="secondary">Replaced later</Badge>
        ) : change.index !== undefined ? (
          <Answer row={row} change={change} />
        ) : (
          change.task && <Undo row={row} change={change} onOpen={onOpen} />
        )}
      </TableCell>
    </TableRow>
  );
}

/** Changes under a line for the day they were read, newest first. */
function ChangeTable({
  label,
  entries,
  scopes,
  scope,
  ...row
}: {
  label: string;
  entries: Listed[];
  scopes: Scope[];
  scope: string;
  settings: TaskSettings | undefined;
  find: FindChat;
  onOpen: (task: string) => void;
}) {
  const today = localToday();
  const dayOf = (entry: Entry) => localDay(new Date(entry.row.at));
  const waiting = entries.some(({change}) => change.index !== undefined && !change.resolved);
  return (
    <Table stack="wide" aria-label={label} className="table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="w-[26%]">
            Task
          </TableHead>
          <TableHead scope="col">Change</TableHead>
          <TableHead scope="col" className="w-[30%]">
            From
          </TableHead>
          <TableHead scope="col" className={waiting ? 'w-52' : 'w-36'}>
            <span className="sr-only">Answer</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entries.map((entry, index) => {
          const date = dayOf(entry);
          return (
            <React.Fragment key={entry.id}>
              {(!index || dayOf(entries[index - 1]!) !== date) && (
                <TableRow>
                  <TableHead
                    scope="colgroup"
                    colSpan={4}
                    className="border-b px-4 pt-2.5 pb-1 text-left stacked:border-0 text-xs font-semibold text-muted-foreground"
                  >
                    {date === today ? 'Today · ' : date === addDays(today, -1) ? 'Yesterday · ' : ''}
                    {day(date)}
                  </TableHead>
                </TableRow>
              )}
              <ChangeRow
                {...entry}
                {...row}
                scope={scope === 'all' ? (scopes.find(item => item.id === entry.row.project_id) ?? null) : null}
              />
            </React.Fragment>
          );
        })}
      </TableBody>
    </Table>
  );
}

type Scan = {
  id: string;
  project: string;
  project_name: string | null;
  state: 'running' | 'done' | 'stopped' | 'failed';
  groups: number;
  group_at: number;
  messages: number;
  windows: number;
  added: number;
  changed: number;
  left_out: number;
  problem: string | null;
  /** A rebuild of the project's list (ADR-0437): updates from messages wait until it ends. */
  rebuild: boolean;
  /** It has read the messages, and looks once more at each task that is still open (ADR-0498). */
  looks: boolean;
  created_at: string;
  finished_at: string | null;
};

/** Whether the owner asked for the looks alone, which read no window of messages and add no task. */
const looksAlone = (scan: Scan) => scan.looks && !scan.messages;

/** How far a scan got, in words. */
function scanWords(scan: Scan): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const read = looksAlone(scan)
    ? ''
    : `${count(scan.messages, 'message', 'messages')} read, ${count(scan.added, 'task', 'tasks')} added, `;
  const found = `${read}${scan.changed} changed${scan.left_out ? `, ${count(scan.left_out, 'guess', 'guesses')} left out` : ''}.`;
  if (scan.state === 'running') {
    const group = scan.groups > 1 ? `group ${scan.group_at} of ${scan.groups}` : '';
    const what = scan.looks
      ? `Looking once more at each open task${group && `, ${group}`}`
      : `Reading${group && ` ${group}`}`;
    return `${what}: ${found}${scan.problem ? ' A try failed; it tries again by itself.' : ''}${scan.rebuild ? ' Updates from messages wait until it ends.' : ''}`;
  }
  if (scan.state === 'done') return `Done: ${found}`;
  if (scan.state === 'failed') return `Stopped after failing several times: ${found}`;
  return `Stopped: ${found}`;
}

/**
 * History scans (ADR-0414), which the owner asks for in the private chat: one that runs, with Stop, or that failed last
 * stands on top; the others wait in a fold. What a scan finds waits in the backlog; each change is in its task's
 * history with Undo.
 */
function useScans(scope: string) {
  const scans =
    useResource<{scans: Scan[]}>(`/tasks/scans?scope=${encodeURIComponent(scope)}`, 15000).data?.scans ?? [];
  const newest = (scan: Scan) => scans.find(item => item.project === scan.project) === scan;
  const now = scans.filter(scan => scan.state === 'running' || (scan.state === 'failed' && newest(scan)));
  return {now, past: scans.filter(scan => !now.includes(scan))};
}

function ScanRows({scans}: {scans: Scan[]}) {
  const command = useCommand();
  const feedback = useFeedback();
  return (
    <ul className="divide-y">
      {scans.map(scan => (
        <li key={scan.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
          <div className="min-w-0">
            <p className="text-sm break-words">
              {scan.state === 'running' && !looksAlone(scan) && 'Reading past messages of '}
              <a className="font-medium hover:underline" href={href('projects', {project: scan.project})} dir="auto">
                {scan.project_name ?? 'A project'}
              </a>
              {looksAlone(scan) ? ' (open tasks looked at again)' : scan.rebuild ? ' (rebuild)' : ''}
            </p>
            <p
              className={
                scan.state === 'failed' ? 'mt-0.5 text-xs text-warning' : 'mt-0.5 text-xs text-muted-foreground'
              }
            >
              {scanWords(scan)}
              {scan.finished_at && ` ${when(scan.finished_at)}`}
            </p>
          </div>
          {scan.state === 'running' && (
            <Button
              variant="outline"
              size="sm"
              disabled={command.busy}
              onClick={() =>
                void command.run(`/tasks/scans/${scan.id}/stop`, {}).then(done => {
                  feedback.toast(done ? 'Stopped. What it wrote stays.' : 'That did not stop it. Try again.');
                })
              }
            >
              Stop
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Messages on one page. */
const PAGE = 10;

export function Updates({
  on,
  scope,
  group,
  scopes,
  settings,
  find,
  onOpen,
}: {
  /** Auto update is on. Off, the list still shows what it read while it was on. */
  on: boolean;
  /** The list shown: 'all', or one project. */
  scope: string;
  /** The one group or topic shown, or null. */
  group: string | null;
  scopes: Scope[];
  settings: TaskSettings | undefined;
  find: FindChat;
  onOpen: (task: string) => void;
}) {
  const [show, setShow] = useState<'changes' | 'left'>('changes');
  const [page, setPage] = useState(0);
  const from = `&scope=${encodeURIComponent(scope)}`;
  const all = useResource<UpdatePage>('/tasks/updates?show=all' + from, 30000);
  // An old guess may be past the newest reads, so those that still wait are asked for on their own.
  const needs = useResource<UpdatePage>(show === 'left' ? '/tasks/updates?show=needs' + from : null, 30000);
  const scans = useScans(scope);
  const inGroup = (row: UpdateRow) =>
    !group || row.group_id === group || (!!row.group_id && spotOf(find, row.group_id).group.id === group);
  const rowsOf = (list: UpdatePage | null) => (list?.updates ?? []).filter(inGroup);
  const guesses = (rows: UpdateRow[], which: (change: UpdateChange) => boolean): Listed[] =>
    rows.flatMap(row =>
      row.unsure.filter(which).map(change => ({id: `${row.event}:guess:${change.index}`, row, change})),
    );
  const applied = (row: UpdateRow): Listed[] => [
    ...row.applied.map((change, index) => ({id: `${row.event}:made:${index}`, row, change})),
    ...guesses([row], change => change.resolved === 'applied'),
  ];
  const changed = rowsOf(all.data).filter(row => applied(row).length);
  const closed = guesses(
    rowsOf(all.data),
    change => change.resolved === 'dismissed' || change.resolved === 'superseded',
  );
  const left = group ? guesses(rowsOf(all.data), change => !change.resolved).length : (all.data?.needs ?? 0);
  // Another list, or a group in it, may have fewer pages than the one before.
  const at = Math.min(page, Math.max(0, Math.ceil(changed.length / PAGE) - 1));
  const shown = {scopes, scope, settings, find, onOpen};
  const list = show === 'left' ? needs : all;
  const entries =
    show === 'left'
      ? guesses(rowsOf(needs.data), change => !change.resolved)
      : changed.slice(at * PAGE, (at + 1) * PAGE).flatMap(applied);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented
          label="Show updates"
          size="sm"
          value={show}
          onChange={next => {
            setShow(next);
            setPage(0);
          }}
          options={[
            {value: 'changes', label: 'Changes'},
            {
              value: 'left',
              label: <>Left out {left > 0 && <span className="tabular-nums opacity-70">{left}</span>}</>,
            },
          ]}
        />
        <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">
          {!on ? (
            <>
              Updates from group messages are off, so nothing new comes here. Turn them on in{' '}
              <a className="link" href={href('settings', {view: 'tasks'})}>
                Settings › Tasks
              </a>
              .
            </>
          ) : show === 'left' ? (
            'Nocheh was not sure of these, so nothing changed. Apply one if it was right.'
          ) : (
            'What Nocheh changed by itself from group messages and connected code.'
          )}
        </p>
      </div>
      {scans.now.length > 0 && (
        <Section aria-label="History scans">
          <ScanRows scans={scans.now} />
        </Section>
      )}
      <Section>
        {!list.data ? (
          list.error ? (
            <LoadError what="updates" onRetry={() => void refreshResources()} />
          ) : (
            <LoadingRows rows={3} />
          )
        ) : entries.length ? (
          <>
            <ChangeTable label="Updates" entries={entries} {...shown} />
            {show === 'changes' && (
              <Pager
                page={at}
                hasNext={changed.length > (at + 1) * PAGE}
                onPage={setPage}
                labels={['Newer', 'Older']}
              />
            )}
          </>
        ) : (
          <EmptyState icon={Sparkles} title={show === 'left' ? 'Nothing left out' : 'Nothing has changed yet'}>
            {show === 'left'
              ? 'Nocheh asks nobody: a change it is not sure of waits here.'
              : 'When a message in a project’s group, or a push or pull request of its code, changes a task, the change shows here.'}
          </EmptyState>
        )}
      </Section>
      {show === 'left' && closed.length > 0 && (
        <Details summary={`Dismissed or replaced (${closed.length})`}>
          <Section>
            <ChangeTable label="Dismissed or replaced" entries={closed} {...shown} />
          </Section>
        </Details>
      )}
      {scans.past.length > 0 && (
        <Details summary={`Past readings of old messages (${scans.past.length})`}>
          <Section>
            <ScanRows scans={scans.past} />
          </Section>
        </Details>
      )}
    </>
  );
}
