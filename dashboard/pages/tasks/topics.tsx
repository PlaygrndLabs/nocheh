/**
 * Topics: one row for each topic or group a task tracks (ADR-0393). The row says where that topic's work stands: its
 * stage, who it waits on and its priority. The stage changes right in the row; the task behind it opens for the rest.
 * A topic is tracked by picking it here; the row is an ordinary task, so its history, undo and reminders work as on
 * any other.
 */
import {useState} from 'react';
import {AlertCircle, Hash, Pencil, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {cn} from '../../lib/utils';
import type {Chat} from '../../lib/chats-model';
import {Section} from '../../ui/section';
import {EmptyState} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {ChatPicker} from '../chats/chat-picker';
import {useCommand, when} from '../memory/shared';
import {ListField} from './fields';
import {StatusMessages} from './status-messages';
import {priorityOf, scopeName, statusOf, statusesOf, type Scope, type Task, type TaskSettings} from './model';
import {RowName} from '../../ui/list';

/** A topic or group by its own name; the group a topic is in shows beside it, not in it. */
export const ownName = (chat: Chat | null) => chat?.name?.trim() || (chat?.kind === 'topic' ? 'Topic' : 'Group');

/** One tracked topic: its name, the task behind it, and its stage as a control. */
function TopicRow({
  task,
  settings,
  topic,
  detail,
  onOpen,
}: {
  task: Task;
  settings: TaskSettings | undefined;
  topic: string;
  /** Under the name: the task's title when it differs, the topic's group, and the list when every list shows. */
  detail: string;
  onOpen: () => void;
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const stages = statusesOf(settings, task.project_id);
  const priority = priorityOf(settings, task.priority);
  const change = async (body: Record<string, unknown>, done: string) => {
    if (await command.run('/tasks/' + task.id, {expected_revision: task.revision, ...body})) feedback.toast(done);
  };
  return (
    <TableRow className={cn(task.state === 'dropped' && 'text-muted-foreground')}>
      <TableCell>
        <RowName onClick={onOpen}>{topic}</RowName>
        {detail && (
          <p className="mt-0.5 text-xs break-words text-muted-foreground" dir="auto">
            {detail}
          </p>
        )}
        {task.topic_problem && (
          <p className="mt-1 text-xs text-warning">
            {task.topic_problem === 'no_permission'
              ? 'Telegram didn’t let Nocheh put the stage in this topic’s name. Make Nocheh an admin of the group that can manage topics; it tries again on its own.'
              : 'Telegram refused to rename this topic, so its name has no stage. Nocheh tries again on its own.'}
          </p>
        )}
        {command.error && <p className="mt-1 text-xs text-destructive">{command.error}</p>}
      </TableCell>
      <TableCell>
        <NativeSelect
          size="sm"
          aria-label={`Stage of ${topic}`}

          value={task.status}
          disabled={command.busy}
          onChange={event => {
            const stage = stages.find(item => item.id === event.target.value);
            if (stage) void change({status: stage.id}, `${topic} is now at ${stage.name}.`);
          }}
        >
          {/* A stage its list no longer names still shows, so the row never claims another one. */}
          {!stages.some(item => item.id === task.status) && (
            <NativeSelectOption value={task.status}>
              {statusOf(settings, task.status, task.project_id)?.name ?? task.status}
            </NativeSelectOption>
          )}
          {stages.map(item => (
            <NativeSelectOption key={item.id} value={item.id}>
              {item.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </TableCell>
      <TableCell dir="auto">
        {task.assignees.length ? (
          task.assignees.map(person => person.name).join(', ')
        ) : (
          <span className="text-muted-foreground">Nobody</span>
        )}
      </TableCell>
      <TableCell>
        {!!task.priority && priority ? (
          <StatusBadge tone={priority.color}>
            <AlertCircle className="size-3" aria-hidden /> {priority.name}
          </StatusBadge>
        ) : (
          <span className="text-muted-foreground">None</span>
        )}
      </TableCell>
      <TableCell className="text-sm whitespace-nowrap text-muted-foreground">{when(task.updated_at)}</TableCell>
      <TableCell>
        <div className="flex justify-end gap-1">
          <Button variant="ghost" size="icon-sm" aria-label={`Edit ${topic}`} onClick={onOpen}>
            <Pencil aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Stop tracking ${topic}`}
            title="Stop tracking. The task stays in its list."
            disabled={command.busy}
            onClick={() =>
              void change({tracks_topic: false}, `${topic} is no longer tracked. Its task stays in its list.`)
            }
          >
            <X aria-hidden />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

/** Start tracking a topic: pick the project, then the group or topic. It gets a task named after it, at the first stage. */
export function TrackTopic({
  scopes,
  scope: initial,
  tracked,
  find,
}: {
  scopes: Scope[];
  scope: string;
  tracked: Task[];
  find: (space: string) => Chat | null;
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const projects = scopes.filter(row => row.id !== 'personal');
  const [scope, setScope] = useState(projects.some(row => row.id === initial) ? initial : (projects[0]?.id ?? ''));
  if (!projects.length) return null;
  const track = async (space: string) => {
    const name = ownName(find(space));
    if (await command.run('/tasks', {title: name.slice(0, 300), scope, group: space, tracks_topic: true}))
      feedback.toast(`${name} is tracked.`);
  };
  return (
    <div className="flex flex-wrap items-start gap-2">
      <ListField id="topic" scopes={projects} scope={scope} onScope={setScope} />
      <div className="min-w-0 flex-1 basis-64">
        <ChatPicker
          label="Track a topic"
          value={[]}
          onChange={() => {}}
          groupsOnly
          compact
          disabled={command.busy}
          exclude={tracked.filter(task => task.project_id === scope).map(task => task.group_id!)}
          onPick={space => void track(space)}
          hint="Pick a group or one of its topics. It gets one row here, at the project’s first stage."
        />
        {command.error && <p className="mt-1 text-xs text-destructive">{command.error}</p>}
      </div>
    </div>
  );
}

export function Topics({
  tasks,
  settings,
  scopes,
  scope,
  find,
  onOpen,
}: {
  tasks: Task[];
  settings: TaskSettings | undefined;
  scopes: Scope[];
  /** The list shown: 'all', or one project. */
  scope: string;
  find: (space: string) => Chat | null;
  onOpen: (task: Task) => void;
}) {
  const projects = scopes.filter(row => row.id !== 'personal');
  return (
    <>
      <TrackTopic key={scope} scopes={scopes} scope={scope} tracked={tasks} find={find} />
      <Section>
        {tasks.length ? (
          <Table aria-label="Topics" className="sm:table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Topic</TableHead>
                <TableHead scope="col" className="w-44">
                  Stage
                </TableHead>
                <TableHead scope="col" className="w-44">
                  Waits on
                </TableHead>
                <TableHead scope="col" className="w-24">
                  Priority
                </TableHead>
                <TableHead scope="col" className="w-44">
                  Changed
                </TableHead>
                <TableHead scope="col" className="w-[5.5rem]">
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map(task => {
                const chat = find(task.group_id!);
                const topic = ownName(chat);
                return (
                  <TopicRow
                    key={task.id}
                    task={task}
                    settings={settings}
                    topic={topic}
                    detail={[
                      task.title !== topic ? task.title : null,
                      chat?.kind === 'topic' ? chat.parent_name?.trim() : null,
                      scope === 'all' ? scopeName(scopes.find(row => row.id === task.project_id)) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                    onOpen={() => onOpen(task)}
                  />
                );
              })}
            </TableBody>
          </Table>
        ) : (
          <EmptyState icon={Hash} title="No topic is tracked">
            {projects.length
              ? 'Pick a group or a topic above. Its row shows the stage its work is at, who it waits on and its priority.'
              : 'A tracked topic belongs to a project. Add a project in Projects, then pick a topic here.'}
          </EmptyState>
        )}
      </Section>
      {/* A status message belongs to one project's group, so the switches show on a project's list. */}
      {/^[a-f0-9]{64}$/.test(scope) && <StatusMessages key={'status:' + scope} scope={scope} />}
    </>
  );
}
