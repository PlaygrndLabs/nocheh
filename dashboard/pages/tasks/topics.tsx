/**
 * Topics: every group of a project with its topics, and where the work of each tracked one stands (ADR-0393): its
 * stage, who it waits on and its priority. The stage changes right in the row; the task behind it opens for the rest. A
 * topic is tracked with one press, which gives it a task named after it at the project's first stage; that task is an
 * ordinary one, so its history, undo and reminders work as on any other. A group can be tracked itself too.
 */
import {CheckCheck, FolderKanban, Hash, MoreHorizontal, Pencil, Plus, Users, X} from 'lucide-react';
import {Button} from '@/components/ui/button';
import type {ChatDirectoryView} from '../../lib/chat-directory';
import {byTopicKey, type Chat} from '../../lib/chats-model';
import {href} from '../../lib/routes';
import {Action} from '../../ui/action';
import {Details} from '../../ui/details';
import {RowName} from '../../ui/list';
import {Section} from '../../ui/section';
import {EmptyState} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {many, Tree, TreeLink, TreeNote, TreeRow} from '../../ui/tree';
import {chatHref} from '../chats/shared';
import {useCommand, when} from '../memory/shared';
import {aboutPinned, PinSwitch, usePinned} from './status-messages';
import {day, liveScopes, localDay, scopeName, type Scope, type Task, type TaskSettings} from './model';
import {bySpot, spotOf, type Spot} from './places';
import {PriorityCell, StageSelect, useTaskActions} from './row';

/** A topic or group by its own name; the group a topic is in shows beside it, not in it. */
const ownName = (chat: Chat | null) => chat?.name?.trim() || (chat?.kind === 'topic' ? 'Topic' : 'Group');

const columns: [string, ...string[]] = ['Topic', 'Stage', 'Waits on', 'Priority', 'Changed'];
const none = [null, null, null, null];

/** A group or topic that a task tracks. Its sign opens the chat, its name the task, as in the Open tab. */
function TrackedRow({
  task,
  spot,
  icon: Icon,
  settings,
  holds,
  aside,
  onOpen,
  children,
}: {
  task: Task;
  spot: Spot;
  icon: typeof Hash;
  settings: TaskSettings | undefined;
  holds?: React.ReactNode;
  aside?: React.ReactNode;
  onOpen: () => void;
  children?: React.ReactNode;
}) {
  const actions = useTaskActions(task);
  const {name} = spot;
  const done = task.state !== 'open';
  return (
    <TreeRow
      id={spot.id}
      name={name}
      below
      quiet={done}
      lead={
        <a
          href={chatHref(spot.id)}
          aria-label={`Open the chat ${name}`}
          title={`Open the chat ${name}`}
          className="shrink-0 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <Icon aria-hidden className="size-4" />
        </a>
      }
      title={
        <RowName onClick={onOpen} className="font-normal">
          {name}
        </RowName>
      }
      holds={holds}
      detail={
        (task.title !== name || task.topic_problem || actions.command.error) && (
          <>
            {task.title !== name && task.title}
            {task.topic_problem && (
              <span className="block whitespace-normal text-warning">
                {task.topic_problem === 'no_permission'
                  ? 'Telegram didn’t let Nocheh put the stage in this topic’s name. Make Nocheh an admin of the group that can manage topics; it tries again on its own.'
                  : 'Telegram refused to rename this topic, so its name has no stage. Nocheh tries again on its own.'}
              </span>
            )}
            {actions.command.error && (
              <span className="block whitespace-normal text-destructive">{actions.command.error}</span>
            )}
          </>
        )
      }
      cells={[
        <StageSelect key="stage" task={task} settings={settings} actions={actions} />,
        task.assignees.length > 0 && <span dir="auto">{task.assignees.map(person => person.name).join(', ')}</span>,
        <PriorityCell key="priority" task={task} settings={settings} />,
        <span key="changed" className="text-muted-foreground stacked:hidden" title={when(task.updated_at)}>
          {day(localDay(task.updated_at))}
        </span>,
      ]}
      actions={
        <>
          {aside}
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground stacked:hidden"
            aria-label={`Edit ${name}`}
            onClick={onOpen}
          >
            <Pencil aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label={`Stop tracking ${name}`}
            title="Stop tracking. The task stays in its list."
            disabled={actions.command.busy}
            onClick={() =>
              void actions.change({tracks_topic: false}, `${name} is no longer tracked. Its task stays in its list.`)
            }
          >
            <X aria-hidden />
          </Button>
        </>
      }
    >
      {children}
    </TreeRow>
  );
}

/** Tracks a group or topic with one press. Its project is the group's, so it can't end up in another one. */
function Track({spot, project}: {spot: Spot; project: string}) {
  const command = useCommand();
  const feedback = useFeedback();
  const track = async () => {
    const name = ownName(spot.chat);
    if (await command.run('/tasks', {title: name.slice(0, 300), scope: project, group: spot.id, tracks_topic: true}))
      feedback.toast(`${name} is tracked.`);
  };
  return (
    <>
      {command.error && (
        <span className="mr-2 inline-block w-52 text-xs whitespace-normal text-destructive">{command.error}</span>
      )}
      <Action variant="outline" size="xs" className="rounded-full" busy={command.busy} onClick={() => void track()}>
        {!command.busy && <Plus aria-hidden />} Track<span className="sr-only"> {spot.name}</span>
      </Action>
    </>
  );
}

/** One group of a project: its tracked topics, then a fold of the others, and one of those that are finished. */
function GroupRows({
  group,
  project,
  tasks,
  topics,
  found,
  settings,
  pinned,
  onOpen,
}: {
  group: Spot;
  project: string;
  /** The tasks of the project that track this group or one of its topics. */
  tasks: Task[];
  topics: Spot[];
  /** Whether a name is what the search looks for. */
  found: (...names: string[]) => boolean;
  settings: TaskSettings | undefined;
  pinned: ReturnType<typeof usePinned>;
  onOpen: (task: Task) => void;
}) {
  const all = found(group.name);
  const own = tasks.find(task => task.group_id === group.id);
  const tracked = new Set(tasks.map(task => task.group_id));
  const others = topics.filter(topic => !tracked.has(topic.id) && !topic.chat?.closed && (all || found(topic.name)));
  const rows = (open: boolean) =>
    tasks
      .filter(task => task !== own && (task.state === 'open') === open)
      .map(task => ({task, spot: topics.find(topic => topic.id === task.group_id)!}))
      .filter(({task, spot}) => all || found(spot.name, task.title))
      .map(({task, spot}) => (
        <TrackedRow key={task.id} task={task} spot={spot} icon={Hash} settings={settings} onOpen={() => onOpen(task)} />
      ));
  const live = rows(true),
    finished = rows(false);
  if (!all && !live.length && !finished.length && !others.length && !(own && found(own.title))) return null;
  const parts = {
    spot: group,
    icon: Users,
    holds: topics.length > 0 && many(topics.length, 'topic'),
    children: (
      <>
        {live}
        {others.length > 0 && (
          <TreeRow
            id={`others:${group.id}`}
            name={`the topics of ${group.name} that are not tracked`}
            icon={MoreHorizontal}
            open={false}
            title={<span className="text-muted-foreground">{many(others.length, 'topic')} not tracked</span>}
            cells={none}
          >
            {others.map(topic => (
              <TreeRow
                key={topic.id}
                id={topic.id}
                name={topic.name}
                icon={Hash}
                title={<TreeLink href={chatHref(topic.id)}>{topic.name}</TreeLink>}
                cells={none}
                actions={<Track spot={topic} project={project} />}
              />
            ))}
          </TreeRow>
        )}
        {finished.length > 0 && (
          <TreeRow
            id={`finished:${group.id}`}
            name={`the finished topics of ${group.name}`}
            icon={CheckCheck}
            open={false}
            quiet
            title={<span>{many(finished.length, 'finished topic')}</span>}
            cells={none}
          >
            {finished}
          </TreeRow>
        )}
      </>
    ),
  };
  const inside = live.length + others.length + finished.length > 0 ? parts.children : null;
  const pin = <PinSwitch group={group.id} pinned={pinned} />;
  if (own)
    return (
      <TrackedRow {...parts} task={own} settings={settings} aside={pin} onOpen={() => onOpen(own)}>
        {inside}
      </TrackedRow>
    );
  return (
    <TreeRow
      id={group.id}
      name={group.name}
      icon={Users}
      title={<TreeLink href={chatHref(group.id)}>{group.name}</TreeLink>}
      holds={parts.holds}
      cells={none}
      actions={
        <>
          {pin}
          <Track spot={group} project={project} />
        </>
      }
    >
      {inside}
    </TreeRow>
  );
}

/** The groups of one project: those in it now, and any other that one of its tasks still tracks. */
function ProjectTopics({
  project,
  tasks,
  chats,
  only,
  ...shared
}: {
  project: Scope;
  tasks: Task[];
  chats: ChatDirectoryView;
  /** The one group or topic to show, or null. */
  only: string | null;
} & Pick<Parameters<typeof GroupRows>[0], 'found' | 'settings' | 'onOpen'>) {
  const pinned = usePinned(project.id);
  const spots = [...(project.chats ?? []), ...tasks.map(task => task.group_id!)].map(space =>
    spotOf(chats.find, space),
  );
  const groups = [...new Map(spots.map(({group}) => [group.id, group])).values()].sort(bySpot);
  const shown = only ? spotOf(chats.find, only).group.id : null;
  if (!groups.length)
    return (
      <TreeNote columns={columns.length}>
        No group in it yet.
        <a className="link" href={href('projects', {project: project.id})}>
          Add one
        </a>
      </TreeNote>
    );
  return groups
    .filter(group => !shown || group.id === shown)
    .map(group => {
      // A tracked topic that the first chats don't hold is still one of the group's.
      const topics = new Map(
        chats.items
          .filter(chat => chat.kind === 'topic' && chat.parent_space === group.id)
          .sort(byTopicKey)
          .map(chat => [chat.space_id, spotOf(chats.find, chat.space_id).topic!]),
      );
      for (const {group: own, topic} of spots) if (topic && own.id === group.id) topics.set(topic.id, topic);
      return (
        <GroupRows
          key={group.id}
          group={group}
          project={project.id}
          tasks={tasks.filter(task => task.group_id === group.id || topics.has(task.group_id!))}
          topics={[...topics.values()]}
          pinned={pinned}
          {...shared}
        />
      );
    });
}

export function Topics({
  tasks,
  settings,
  scopes,
  scope,
  group,
  query,
  chats,
  onOpen,
}: {
  tasks: Task[];
  settings: TaskSettings | undefined;
  scopes: Scope[];
  /** The list shown: 'all', or one project, which is then not a level of its own. */
  scope: string;
  group: string | null;
  query: string;
  chats: ChatDirectoryView;
  onOpen: (task: Task) => void;
}) {
  const one = scopes.find(item => item.id === scope);
  const words = query.toLocaleLowerCase();
  const found = (...names: string[]) => !words || names.some(name => name.toLocaleLowerCase().includes(words));
  /** Whether a search finds something in a project: a group, a topic, or the title of a task that tracks one. */
  const holds = (project: Scope) => {
    const within = (chat: Chat) =>
      project.chats?.includes(chat.space_id) || (!!chat.parent_space && project.chats?.includes(chat.parent_space));
    return (
      !words ||
      chats.items.some(chat => within(chat) && found(ownName(chat))) ||
      tasks.some(task => task.project_id === project.id && found(task.title))
    );
  };
  const projects = one ? [one] : liveScopes(scopes).filter(item => item.id !== 'personal');
  const shown = projects.filter(holds);
  const inside = (project: Scope) => (
    <ProjectTopics
      key={project.id}
      project={project}
      tasks={tasks.filter(task => task.project_id === project.id)}
      chats={chats}
      only={group}
      found={found}
      settings={settings}
      onOpen={onOpen}
    />
  );
  if (!projects.length)
    return (
      <Section>
        <EmptyState icon={Hash} title="No project yet">
          A tracked topic belongs to a project. Add one in{' '}
          <a className="link" href={href('projects')}>
            Projects
          </a>
          , put its groups in it, and their topics show here.
        </EmptyState>
      </Section>
    );
  if (!shown.length)
    return (
      <Section>
        <EmptyState icon={Hash} title="No topics match" />
      </Section>
    );
  return (
    <>
      <Section>
        <Tree label="Topics" columns={columns} openAll={!!words} wide>
          {one
            ? inside(one)
            : shown.map(project => (
                <TreeRow
                  key={project.id}
                  id={project.id}
                  name={scopeName(project)}
                  icon={FolderKanban}
                  title={
                    <TreeLink strong href={href('projects', {project: project.id})}>
                      {scopeName(project)}
                    </TreeLink>
                  }
                  holds={!!project.chats?.length && many(project.chats.length, 'group')}
                  cells={none}
                >
                  {inside(project)}
                </TreeRow>
              ))}
        </Tree>
      </Section>
      <div className="space-y-2 text-xs text-muted-foreground">
        <p>
          {chats.more && 'Topics of the first 100 chats show here. '}A group has to be in a project first.{' '}
          <a className="link" href={href('projects')}>
            Open Projects
          </a>
        </p>
        <Details summary="About the pinned list">
          <p className="max-w-3xl">{aboutPinned}</p>
        </Details>
      </div>
    </>
  );
}
