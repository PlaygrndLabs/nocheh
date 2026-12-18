/**
 * Updates: what Nocheh changed in the tasks from group messages, and the changes it was not sure of (ADR-0395). A
 * change it made is an ordinary change of its task, so it is undone from that task's history. One it was not sure of
 * waits here: Apply makes it as the owner's own change, Dismiss leaves the task as it is.
 */
import * as React from 'react';
import {Check, MessageSquare, Sparkles, X} from 'lucide-react';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {Badge, Button, Card, Empty, LoadingRows, Segmented, Table, Td, Th} from '../../ui/core';
import {useFeedback} from '../../ui/overlay';
import {useCommand, when} from '../memory/shared';
import {day, priorityOf, scopeName, statusOf, type Scope, type TaskSettings} from './model';

type Fields = Partial<{
  title: string;
  stage: string;
  priority: number;
  waits_on: string[];
  blocked_by: string[];
  due: string;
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
  resolved?: 'applied' | 'dismissed';
};
export type UpdateRow = {
  event: string;
  at: string;
  project_id: string | null;
  group_id: string | null;
  applied: UpdateChange[];
  unsure: (UpdateChange & {index: number})[];
};
export type UpdatePage = {updates: UpdateRow[]; needs: number};
export type UpdateShow = 'needs' | 'all';

/** Why a change Nocheh was sure of still waits. */
const problems: Record<string, string> = {
  sender_reads_only: 'Its sender may only read tasks.',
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
    <tr>
      {first && (
        <Td rowSpan={span} className="align-top">
          <p className="break-words" dir="auto">
            {place}
          </p>
          <p className="mt-0.5 text-xs whitespace-nowrap text-muted">{when(row.at)}</p>
          <a
            className="mt-1 inline-flex items-center gap-1 text-xs text-accent-text hover:underline"
            href={href('messages', {source: row.event})}
          >
            <MessageSquare className="size-3" aria-hidden /> Open the message
          </a>
        </Td>
      )}
      <Td className="align-top">
        {change.task ? (
          <button
            type="button"
            className="text-left font-medium break-words hover:underline"
            dir="auto"
            onClick={() => onOpen(change.task!)}
          >
            {change.title}
          </button>
        ) : (
          <span className="font-medium break-words" dir="auto">
            {change.title}
          </span>
        )}
        {change.created && <p className="mt-0.5 text-xs text-muted">New task</p>}
      </Td>
      <Td className="align-top">
        <p className="break-words" dir="auto">
          {words}
        </p>
        <p className="mt-0.5 text-xs break-words text-muted" dir="auto">
          {change.why}
        </p>
        {problem && <p className="mt-0.5 text-xs text-warn">{problem}</p>}
        {command.error && <p className="mt-1 text-xs text-bad">{command.error}</p>}
      </Td>
      <Td className="align-top">
        {waiting ? (
          <div className="flex justify-end gap-1">
            <Button
              size="sm"
              disabled={command.busy}
              aria-label={`Apply the change to ${change.title}`}
              onClick={() => void answer('apply')}
            >
              <Check aria-hidden /> Apply
            </Button>
            <Button
              size="sm"
              variant="secondary"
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
              <Badge>Dismissed</Badge>
            ) : change.resolved === 'applied' ? (
              <Badge tone="good">Applied by you</Badge>
            ) : (
              <Badge tone="accent">By Nocheh</Badge>
            )}
          </div>
        )}
      </Td>
    </tr>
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
        <p className="text-[13px] text-muted">
          {on ? (
            'Nocheh reads each message in your projects’ groups and keeps their tasks current. A change it made is undone from the task’s history.'
          ) : (
            <>
              Updates from group messages are off, so nothing new comes here. Turn them on in{' '}
              <a className="text-accent-text hover:underline" href={href('settings', {view: 'tasks'})}>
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
            {value: 'needs', label: 'Needs a look'},
            {value: 'all', label: 'All changes'},
          ]}
        />
      </div>
      <Card>
        {!list.data ? (
          !list.error && (
            <div className="p-5">
              <LoadingRows rows={3} />
            </div>
          )
        ) : rows.length ? (
          <Table aria-label="Updates" className="sm:table-fixed">
            <thead>
              <tr>
                <Th scope="col" className="w-52">
                  Message
                </Th>
                <Th scope="col" className="w-64">
                  Task
                </Th>
                <Th scope="col">Change</Th>
                <Th scope="col" className="w-56">
                  <span className="sr-only">Answer</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const changes = [
                  ...row.unsure.filter(change => show === 'all' || !change.resolved),
                  ...(show === 'all' ? row.applied : []),
                ];
                const place = [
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
            </tbody>
          </Table>
        ) : (
          <Empty icon={Sparkles} title={show === 'needs' ? 'Nothing needs a look' : 'Nothing has changed yet'}>
            {show === 'needs'
              ? 'A change Nocheh is not sure of waits here for you. The ones it made are under All changes.'
              : 'When a message in a project’s group changes a task, the change shows here.'}
          </Empty>
        )}
      </Card>
    </>
  );
}
