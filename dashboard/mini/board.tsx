/**
 * Board in the mini app: the tracked topics of the dashboard's Tasks › Topics tab (ADR-0393), laid out for a phone.
 * One line for each topic says where its work stands: its stage, who it waits on and its priority. The stage changes
 * from the line; the task behind it opens for the rest. One project shows its topics by stage, every project together
 * shows them by project.
 *
 * A project that tracks no topic shows its open tasks the same way (ADR-0402), so a group without topics has a board
 * too, and a group's "Open board" button always has something to open.
 */
import * as React from 'react';
import {useRef, useState} from 'react';
import {ChevronDown, Flag, Folder, Hash, Plus} from 'lucide-react';
import {useChatDirectory} from '../lib/chat-directory';
import {chatName} from '../lib/chats-model';
import {useParam} from '../lib/navigation';
import {refreshResources, useResource} from '../lib/resource';
import {setParams} from '../lib/routes';
import {cn} from '../lib/utils';
import {Button, Card, Dot, Empty, LoadError, LoadingRows, type Tone} from '../ui/core';
import {useFeedback} from '../ui/overlay';
import {ChoiceChips, ChoiceRow, LineGroup, PickerButton, Sheet, TaskLine} from '../ui/phone';
import {useCommand} from '../pages/memory/shared';
import {priorityOf, scopeName, statusOf, statusesOf, taskQueries, type Task, type TaskPage} from '../pages/tasks/model';
import {ownName, TrackTopic} from '../pages/tasks/topics';
import {OpenTask} from './tasks';

/** The most the owner API lists at once. */
const LIMIT = 200;

const toneText: Record<Tone, string> = {
  neutral: 'text-muted',
  good: 'text-good',
  warn: 'text-warn',
  bad: 'text-bad',
  info: 'text-info',
  accent: 'text-accent-text',
};

type Group = {title: string; tone?: Tone; tasks: Task[]};

/** One tracked topic: its name, who it waits on, its priority, and its stage as a button that changes it. */
function TopicLine({
  task,
  page,
  topic,
  detail,
  onOpen,
  onStage,
}: {
  task: Task;
  page: TaskPage;
  topic: string;
  /** Under the name: the topic's group and the task's title when it differs. */
  detail: string[];
  onOpen: () => void;
  onStage: () => void;
}) {
  const stage = statusOf(page.settings, task.status, task.project_id);
  const priority = priorityOf(page.settings, task.priority);
  const waits = task.assignees.map(person => person.name).join(', ');
  return (
    <TaskLine
      title={topic}
      meta={[
        waits ? `waits on ${waits}` : 'waits on nobody',
        // The priority in words too, not only as a flag's color.
        !!task.priority && priority?.name,
        ...detail,
      ]
        .filter(Boolean)
        .join(' · ')}
      faded={task.state === 'dropped'}
      aside={
        !!task.priority &&
        priority && <Flag className={cn('size-4 shrink-0', toneText[priority.color])} aria-label={priority.name} />
      }
      actions={
        <button
          type="button"
          onClick={onStage}
          aria-label={`Stage of ${topic}: ${stage?.name ?? task.status}. Change stage`}
          className="inline-flex h-9 max-w-36 items-center gap-1.5 rounded-full border border-line-strong bg-surface pr-2 pl-2.5 text-[13px] font-medium"
        >
          {stage && <Dot tone={stage.color} />}
          <span className="truncate" dir="auto">
            {stage?.name ?? task.status}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden />
        </button>
      }
      onOpen={onOpen}
    />
  );
}

export function PhoneBoard() {
  const scope = useParam('list') || 'all';
  const [sheet, setSheet] = useState<'list' | 'track' | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const command = useCommand();
  const feedback = useFeedback();
  const list = useResource<TaskPage>(`/tasks?${taskQueries.topics}&scope=${encodeURIComponent(scope)}&limit=${LIMIT}`);
  // The projects and stages stay on screen while another project's topics load.
  const known = useRef<TaskPage | null>(null);
  if (list.data) known.current = list.data;
  const page = list.data ?? known.current;
  // A project with no tracked topic: its open tasks stand in (ADR-0402), so its board is never empty while it has work.
  const single = scope !== 'all';
  const open = useResource<TaskPage>(
    `/tasks?${taskQueries.open}&sort=priority&scope=${encodeURIComponent(scope)}&limit=${LIMIT}`,
  );
  const topics = list.data?.tasks ?? [];
  const tracking = new Set(topics.map(task => task.project_id));
  const standIns = list.data
    ? (open.data?.tasks ?? []).filter(task => !!task.project_id && !tracking.has(task.project_id))
    : [];
  const plain = single && !topics.length && standIns.length > 0;
  const chats = useChatDirectory(60000);
  const scopes = page?.scopes ?? [];
  const projects = scopes.filter(row => row.id !== 'personal');
  const tasks = [...topics, ...standIns];
  /** A line's name: the topic's own name in Telegram, or the task's title where the task tracks none. */
  const lineName = (task: Task) => (task.tracks_topic ? ownName(chats.find(task.group_id!)) : task.title);
  const groupName = (space: string) => {
    // What a chat is comes from the chat directory, never from its id (ADR-0252).
    const chat = chats.find(space);
    if (!chat) return 'A group';
    return chat.kind === 'topic' && chat.parent_name ? `${chatName(chat)} · ${chat.parent_name}` : chatName(chat);
  };
  const listName = scope === 'all' ? 'All projects' : scopeName(scopes.find(row => row.id === scope));
  const choose = (next: string | null) => {
    setParams({list: next}, true);
    setSheet(null);
  };

  let groups: Group[] = [];
  if (list.data && scope === 'all')
    groups = projects.map(project => ({
      title: scopeName(project),
      tasks: tasks.filter(task => task.project_id === project.id),
    }));
  else if (list.data) {
    const stages = statusesOf(list.data.settings, scope);
    groups = stages.map(stage => ({
      title: stage.name,
      tone: stage.color,
      tasks: tasks.filter(task => task.status === stage.id),
    }));
    const other = tasks.filter(task => !stages.some(stage => stage.id === task.status));
    if (other.length) groups.push({title: 'Other', tasks: other});
  }
  groups = groups.filter(group => group.tasks.length);

  const moved = tasks.find(task => task.id === moving);
  const movedName = moved ? lineName(moved) : '';
  const stages = moved && page ? statusesOf(page.settings, moved.project_id) : [];
  const move = async (stage: string) => {
    if (!moved || stage === moved.status) return setMoving(null);
    const name = stages.find(item => item.id === stage)?.name ?? stage;
    if (await command.run('/tasks/' + moved.id, {expected_revision: moved.revision, status: stage})) {
      feedback.toast(`${movedName} is now at ${name}.`);
      setMoving(null);
    }
  };

  const stop = async () => {
    if (!moved) return;
    if (await command.run('/tasks/' + moved.id, {expected_revision: moved.revision, tracks_topic: false})) {
      feedback.toast(`${movedName} is no longer tracked. Its task stays in its list.`);
      setMoving(null);
    }
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-xl flex-col">
      <header className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2 pb-2.5 pl-4.5">
        <PickerButton
          label={`Project: ${listName}. Change project`}
          note={
            list.data &&
            [
              (topics.length || !standIns.length) && `${topics.length} ${topics.length === 1 ? 'topic' : 'topics'}`,
              standIns.length && `${standIns.length} ${standIns.length === 1 ? 'task' : 'tasks'}`,
            ]
              .filter(Boolean)
              .join(' · ')
          }
          onClick={() => setSheet('list')}
        >
          {listName}
        </PickerButton>
        {!!projects.length && (
          <Button
            variant="ghost"
            size="icon"
            className="size-11 shrink-0"
            aria-label="Track a topic"
            onClick={() => setSheet('track')}
          >
            <Plus aria-hidden />
          </Button>
        )}
      </header>

      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-3 pb-3">
        {list.error && <LoadError what="topics" onRetry={() => void refreshResources()} />}
        {plain && (
          <p className="px-1.5 text-[13px] text-muted">
            No topic is tracked in this project, so its open tasks are shown, by stage.
          </p>
        )}
        {!single && standIns.length > 0 && (
          <p className="px-1.5 text-[13px] text-muted">A project that tracks no topic shows its open tasks.</p>
        )}
        {!list.data || (!open.data && !open.error) ? (
          !list.error && (
            <Card>
              <div className="p-5">
                <LoadingRows rows={4} />
              </div>
            </Card>
          )
        ) : !groups.length ? (
          <Card>
            <Empty icon={Hash} title="Nothing on the board yet">
              {projects.length
                ? 'A project’s open tasks show here by stage. Tap + to track a group or a topic as one line instead.'
                : 'A tracked topic belongs to a project. Add a project on the dashboard, then track a topic here.'}
            </Empty>
          </Card>
        ) : (
          groups.map(group => (
            <LineGroup
              key={group.title}
              title={group.title}
              count={group.tasks.length}
              {...(group.tone ? {tone: group.tone} : {})}
            >
              {group.tasks.map(task => {
                const chat = task.group_id ? chats.find(task.group_id) : null;
                const topic = lineName(task);
                return (
                  <TopicLine
                    key={task.id}
                    task={task}
                    page={list.data!}
                    topic={topic}
                    detail={[
                      task.tracks_topic
                        ? chat?.kind === 'topic'
                          ? chat.parent_name?.trim()
                          : null
                        : task.group_id && groupName(task.group_id),
                      task.title !== topic ? task.title : null,
                    ].filter((item): item is string => !!item)}
                    onOpen={() => setParams({task: task.id})}
                    onStage={() => {
                      command.clear();
                      setMoving(task.id);
                    }}
                  />
                );
              })}
            </LineGroup>
          ))
        )}
        {list.data?.next && (
          <p className="px-1.5 text-[13px] text-muted">These are the first {LIMIT}. Pick a project to see the rest.</p>
        )}
      </div>

      <Sheet open={sheet === 'list'} onOpenChange={() => setSheet(null)} title="Show topics of">
        <div role="radiogroup" aria-label="Project" className="space-y-0.5">
          <ChoiceRow chosen={scope === 'all'} onChoose={() => choose(null)}>
            All projects
          </ChoiceRow>
          {projects.map(row => (
            <ChoiceRow key={row.id} chosen={scope === row.id} onChoose={() => choose(row.id)}>
              <Folder className="size-4 shrink-0 text-muted" aria-hidden />
              {scopeName(row)}
            </ChoiceRow>
          ))}
        </div>
      </Sheet>
      <Sheet open={sheet === 'track'} onOpenChange={() => setSheet(null)} title="Track a topic">
        {/* The picker's list opens downward, so the sheet keeps room for it. */}
        <div className="min-h-72">
          <TrackTopic key={scope} scopes={scopes} scope={scope} tracked={topics} find={chats.find} />
        </div>
      </Sheet>
      <Sheet open={!!moved} onOpenChange={() => setMoving(null)} title={moved ? `Stage of ${movedName}` : 'Stage'}>
        {moved && (
          <div className="space-y-2">
            <ChoiceChips
              label="Stage"
              value={moved.status}
              disabled={command.busy}
              options={stages.map(stage => ({value: stage.id, label: stage.name, tone: stage.color}))}
              onChange={stage => void move(stage)}
            />
            {command.error && <p className="text-xs text-bad">{command.error}</p>}
            {moved.tracks_topic && (
              <div className="pt-2">
                <Button variant="ghost" size="sm" disabled={command.busy} onClick={() => void stop()}>
                  Stop tracking
                </Button>
              </div>
            )}
          </div>
        )}
      </Sheet>

      <OpenTask
        scopes={scopes}
        tags={(page?.tags ?? []).map(row => row.name)}
        settings={page?.settings}
        groupName={groupName}
      />
    </div>
  );
}
