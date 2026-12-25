/**
 * Updates: what Nocheh changed in the tasks from group messages, and from pushes and pull requests of a project's code
 * (ADR-0458), and the changes it was not sure of (ADR-0395). A
 * change it made is an ordinary change of its task, so it is undone from that task's history. One it was not sure of
 * is left out and asked of nobody (ADR-0433); it stays here: Apply makes it as the owner's own change, Dismiss clears it.
 */
import {Check, GitBranch, MessageSquare, Sparkles, X} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {Segmented} from '../../ui/form';
import {Section} from '../../ui/section';
import {EmptyState, LoadingRows} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {useCommand, when} from '../memory/shared';
import {
  codeHost,
  codeWords,
  day,
  priorityOf,
  scopeName,
  statusOf,
  type CodeSource,
  type Scope,
  type TaskSettings,
} from './model';
import {RowName} from '../../ui/list';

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
export type UpdateShow = 'needs' | 'all';

/** Why a change Nocheh was sure of was left out. */
const problems: Record<string, string> = {
  sender_reads_only: 'Its sender may only read tasks.',
  task_moved_on: 'The task moved on after this was sent.',
  too_many_new_tasks: 'One message adds at most two tasks on its own.',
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

function ChangeRow({
  row,
  change,
  waiting,
  first,
  span,
  place,
  settings,
  onOpen,
}: {
  row: UpdateRow;
  change: UpdateChange & {index?: number};
  /** It waits for the owner's answer. */
  waiting: boolean;
  /** The first change of its message carries the message's cell, `span` rows tall. */
  first: boolean;
  span: number;
  place: string;
  settings: TaskSettings | undefined;
  onOpen: (task: string) => void;
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const answer = async (action: 'apply' | 'dismiss') => {
    if (await command.run('/tasks/updates/' + row.event, {index: change.index, action}))
      feedback.toast(action === 'apply' ? `${change.title} is updated.` : 'Dismissed. The task stays as it is.');
  };
  const words = changeWords(change, settings, row.project_id);
  const problem = change.problem ? (problems[change.problem] ?? 'The task list refused it.') : '';
  return (
    <TableRow>
      {first && (
        <TableCell rowSpan={span} className="align-top stacked:w-full">
          <p className="break-words" dir="auto">
            {place}
          </p>
          <p className="mt-0.5 text-xs whitespace-nowrap text-muted-foreground">{when(row.at)}</p>
          {!row.code ? (
            <a
              className="mt-1 inline-flex items-center gap-1 text-xs link"
              href={href('messages', {source: row.message ?? row.event})}
            >
              <MessageSquare className="size-3" aria-hidden /> Open the message
            </a>
          ) : (
            row.code.url && (
              <a
                className="mt-1 inline-flex items-center gap-1 text-xs link"
                href={row.code.url}
                target="_blank"
                rel="noreferrer"
              >
                <GitBranch className="size-3" aria-hidden /> Open on {codeHost(row.code)}
              </a>
            )
          )}
        </TableCell>
      )}
      <TableCell className="align-top stacked:w-full">
        {change.task ? (
          <RowName onClick={() => onOpen(change.task!)}>{change.title}</RowName>
        ) : (
          <span className="font-medium break-words" dir="auto">
            {change.title}
          </span>
        )}
        {change.created && <p className="mt-0.5 text-xs text-muted-foreground">New task</p>}
      </TableCell>
      <TableCell className="align-top stacked:w-full">
        <p className="break-words" dir="auto">
          {words}
        </p>
        <p className="mt-0.5 text-xs break-words text-muted-foreground" dir="auto">
          {change.why}
        </p>
        {problem && <p className="mt-0.5 text-xs text-warning">{problem}</p>}
        {command.error && <p className="mt-1 text-xs text-destructive">{command.error}</p>}
      </TableCell>
      <TableCell className="align-top">
        {waiting ? (
          <div className="flex justify-end gap-1">
            <Button
              variant="outline"
              size="sm"
              disabled={command.busy}
              aria-label={`Apply the change to ${change.title}`}
              onClick={() => void answer('apply')}
            >
              <Check aria-hidden /> Apply
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={command.busy}
              aria-label={`Dismiss the change to ${change.title}`}
              onClick={() => void answer('dismiss')}
            >
              <X aria-hidden /> Dismiss
            </Button>
          </div>
        ) : (
          <div className="flex justify-end">
            {change.resolved === 'dismissed' ? (
              <Badge variant="secondary">Dismissed</Badge>
            ) : change.resolved === 'superseded' ? (
              <Badge variant="secondary">Replaced by a later {row.code ? 'update' : 'message'}</Badge>
            ) : change.resolved === 'applied' ? (
              <StatusBadge tone="good">Applied by you</StatusBadge>
            ) : (
              <StatusBadge tone="accent">By Nocheh</StatusBadge>
            )}
          </div>
        )}
      </TableCell>
    </TableRow>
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
 * History scans (ADR-0414): each one the owner approved, and how far it got, with Stop while it runs. What a scan finds
 * waits in the backlog; each change is in its task's history with Undo.
 */
function Scans({scope}: {scope: string}) {
  const list = useResource<{scans: Scan[]}>(`/tasks/scans?scope=${encodeURIComponent(scope)}`, 15000);
  const command = useCommand();
  const feedback = useFeedback();
  const scans = list.data?.scans ?? [];
  if (!scans.length) return null;
  return (
    <Section aria-label="History scans">
      <div className="px-4 py-3">
        <p className="font-medium">Reading past messages</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Ask Nocheh in your private chat to read a project’s past messages for tasks. What it finds waits in the
          backlog, and each change is in its task’s history with Undo.
        </p>
      </div>
      <ul className="divide-y border-t">
        {scans.map(scan => (
          <li key={scan.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium break-words" dir="auto">
                {scan.project_name ?? 'A project'}
                {looksAlone(scan) ? ' (open tasks looked at again)' : scan.rebuild ? ' (rebuild)' : ''}
              </p>
              <p
                className={
                  scan.state === 'failed' ? 'mt-0.5 text-xs text-warning' : 'mt-0.5 text-xs text-muted-foreground'
                }
              >
                {scanWords(scan)}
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
    </Section>
  );
}

export function Updates({
  on,
  scope,
  scopes,
  settings,
  show,
  onShow,
  placeName,
  onOpen,
}: {
  /** Auto update is on. Off, the list still shows what it read while it was on. */
  on: boolean;
  /** The list shown: 'all', or one project. */
  scope: string;
  scopes: Scope[];
  settings: TaskSettings | undefined;
  show: UpdateShow;
  onShow: (show: UpdateShow) => void;
  /** A group or topic by the name the chat directory holds. */
  placeName: (space: string) => string;
  onOpen: (task: string) => void;
}) {
  const list = useResource<UpdatePage>(`/tasks/updates?show=${show}&scope=${encodeURIComponent(scope)}`, 30000);
  const rows = list.data?.updates ?? [];
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {on ? (
            'Nocheh reads each message in your projects’ groups, and each push and pull request of their code when it is connected, and keeps their tasks current by itself. A change it made is undone from the task’s history; a guess is left out.'
          ) : (
            <>
              Updates from group messages are off, so nothing new comes here. Turn them on in{' '}
              <a className="link" href={href('settings', {view: 'tasks'})}>
                Settings › Tasks
              </a>
              .
            </>
          )}
        </p>
        <Segmented
          label="Show updates"
          size="sm"
          value={show}
          onChange={onShow}
          options={[
            {value: 'needs', label: 'Left out'},
            {value: 'all', label: 'All changes'},
          ]}
        />
      </div>
      <Scans scope={scope} />
      <Section>
        {!list.data ? (
          !list.error && (
            <div className="p-4">
              <LoadingRows rows={3} />
            </div>
          )
        ) : rows.length ? (
          <Table stack="wide" aria-label="Updates" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="w-52">
                  From
                </TableHead>
                <TableHead scope="col" className="w-64">
                  Task
                </TableHead>
                <TableHead scope="col">Change</TableHead>
                <TableHead scope="col" className="w-56">
                  <span className="sr-only">Answer</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(row => {
                const changes = [
                  ...row.unsure.filter(change => show === 'all' || !change.resolved),
                  ...(show === 'all' ? row.applied : []),
                ];
                const from = row.code && codeWords(row.code);
                // Each group of a project reads a push or a pull request with its own chat, so the group is named too.
                const place = [
                  from ? from[0]!.toUpperCase() + from.slice(1) : null,
                  row.group_id ? placeName(row.group_id) : null,
                  scope === 'all' ? scopeName(scopes.find(item => item.id === row.project_id)) : null,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return changes.map((change, position) => (
                  <ChangeRow
                    key={row.event + ':' + position}
                    row={row}
                    change={change}
                    waiting={'index' in change && !change.resolved}
                    first={position === 0}
                    span={changes.length}
                    place={place || 'A group'}
                    settings={settings}
                    onOpen={onOpen}
                  />
                ));
              })}
            </TableBody>
          </Table>
        ) : (
          <EmptyState icon={Sparkles} title={show === 'needs' ? 'Nothing left out' : 'Nothing has changed yet'}>
            {show === 'needs'
              ? 'Nocheh asks nobody: a change it is not sure of is left out and kept here. Apply one if it was right.'
              : 'When a message in a project’s group, or a push or pull request of its code, changes a task, the change shows here.'}
          </EmptyState>
        )}
      </Section>
    </>
  );
}
