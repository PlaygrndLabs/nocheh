/** A group in a tree, with its topics under it: the same row on the Projects page and on a project's own page. */
import {FolderKanban, FolderMinus, FolderPlus, Hash, MoreHorizontal, Users} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Switch} from '@/components/ui/switch';
import {useWholeDirectory} from '../../lib/chat-directory';
import {
  byTopicKey,
  chatName,
  chatStateLabels,
  hasTwin,
  isOn,
  shortIdLabel,
  switchable,
  type Chat,
} from '../../lib/chats-model';
import {useResource} from '../../lib/resource';
import {Dot} from '../../ui/status';
import {FEW_TOPICS, many, TreeLink, TreeRow} from '../../ui/tree';
import {ShortId} from '../chats/chat-list';
import {chatHref} from '../chats/shared';
import {taskQueries, type TaskPage} from '../tasks/model';
import {useGroupMoves} from './moves';
import {byName, sharingGroups, shares, useProjects, type Project} from './shared';

/** Every project with its groups, every group in none, and each group's topics. */
export function useProjectTree() {
  const {list, assignments, projects, own} = useProjects();
  const chats = useWholeDirectory();
  // Each list's open tasks come with any page of tasks.
  const tasks = useResource<TaskPage>(`/tasks?${taskQueries.open}&scope=all&limit=1`, 60000);
  const byChat = (a: Chat, b: Chat) => Number(isOn(b)) - Number(isOn(a)) || chatName(a).localeCompare(chatName(b));
  const chosen = new Map(own.filter(row => row.mode === 'assigned').map(row => [row.space_id, row.project_id]));
  const known = new Set(projects.map(project => project.id));
  // A private chat is in no project, even one an older setting still names (ADR-0242).
  const groupsOf = (project: string) =>
    [...chosen]
      .filter(([, id]) => id === project)
      .map(([group]) => chats.find(group))
      .filter((chat): chat is Chat => chat?.kind === 'group')
      .sort(byChat);
  // A group Nocheh left or only imported has nothing to join a project for; the Chats page still lists it.
  const loose = chats.items
    .filter(chat => chat.kind === 'group' && !known.has(chosen.get(chat.space_id) ?? '') && switchable(chat))
    .sort(byChat);
  const topicsOf = (group: string) =>
    chats.items.filter(chat => chat.kind === 'topic' && chat.parent_space === group).sort(byTopicKey);
  const sorted = [...projects].sort(byName);
  // Which group is where comes from three lists: a tree drawn before all of them are here would say "No groups yet".
  const parts = [list, assignments, chats.directory];
  return {
    list,
    chats,
    ready: parts.every(part => !!part.data),
    failed: parts.some(part => !!part.error),
    active: sorted.filter(project => project.state === 'active'),
    archived: sorted.filter(project => project.state === 'archived'),
    groupsOf,
    topicsOf,
    loose,
    /** Null until the lists are read; one that is not among them yet, as a new project's, has none open. */
    openTasks: (project: string) =>
      tasks.data ? (tasks.data.scopes.find(scope => scope.id === project)?.open ?? 0) : null,
  };
}
export type ProjectTree = ReturnType<typeof useProjectTree>;
type Moves = ReturnType<typeof useGroupMoves>;

/** `memory` gives each group the switch for sharing memory; without it only a group that keeps to itself says so. */
export function GroupRow({
  chat,
  project,
  tree,
  moves,
  memory,
}: {
  chat: Chat;
  project: Project | null;
  tree: ProjectTree;
  moves: Moves;
  memory?: boolean;
}) {
  const topics = tree.topicsOf(chat.space_id);
  const on = isOn(chat);
  // Only groups Nocheh answers in share memory, and only when there is another one to share with.
  const served = project?.groups ?? [];
  const choice = project && served.length > 1 && served.includes(chat.space_id);
  const share = choice && memory && project.state === 'active' && (
    <Switch
      size="sm"
      aria-label={`Share memory: ${chatName(chat)}`}
      checked={shares(project, chat.space_id)}
      disabled={moves.busy}
      onCheckedChange={on => void moves.share(chat.space_id, project, on)}
    />
  );
  return (
    <TreeRow
      id={chat.space_id}
      name={chatName(chat)}
      icon={Users}
      open={topics.length <= FEW_TOPICS}
      title={
        <>
          <TreeLink href={chatHref(chat.space_id)}>{chatName(chat)}</TreeLink>
          {hasTwin(chat, tree.chats.items) && <ShortId value={shortIdLabel(chat) ?? ''} />}
        </>
      }
      holds={topics.length > 0 && many(topics.length, 'topic')}
      // A phone has no room for the memory column.
      detail={share && <span className="hidden items-center gap-1.5 stacked:flex">{share} Shares memory</span>}
      cells={[
        <span className="inline-flex items-center gap-1.5">
          <Dot tone={on ? 'good' : 'neutral'} />
          <span className={on ? undefined : 'text-muted-foreground'}>{chat.state && chatStateLabels[chat.state]}</span>
          {!memory && choice && !sharingGroups(project, served).includes(chat.space_id) && (
            <span className="text-xs text-muted-foreground max-sm:hidden">· own memory only</span>
          )}
        </span>,
        share ? <span className="flex items-center stacked:hidden">{share}</span> : null,
      ]}
      actions={<GroupMenu {...{chat, project, tree, moves}} />}
    >
      {topics.map(topic => (
        <TreeRow
          key={topic.space_id}
          id={topic.space_id}
          name={chatName(topic)}
          icon={Hash}
          title={<TreeLink href={chatHref(topic.space_id)}>{chatName(topic)}</TreeLink>}
          holds={topic.closed && 'Closed'}
          cells={[null, null]}
        />
      ))}
    </TreeRow>
  );
}

/** What can be done with a group: put it in a project, move it to another, or take it out. */
function GroupMenu({
  chat,
  project,
  tree,
  moves,
}: {
  chat: Chat;
  project: Project | null;
  tree: ProjectTree;
  moves: Moves;
}) {
  const projects = tree.active.filter(item => item.id !== project?.id);
  if (!project && !projects.length) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {project ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            disabled={moves.busy}
            aria-label={`Move ${chatName(chat)}`}
            title="Move or remove"
          >
            <MoreHorizontal aria-hidden />
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            disabled={moves.busy}
            aria-label={`Add to a project: ${chatName(chat)}`}
          >
            <FolderPlus aria-hidden /> <span className="max-sm:hidden">Add to a project</span>
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-w-72">
        {projects.length > 0 && <DropdownMenuLabel>{project ? 'Move to' : 'Add to'}</DropdownMenuLabel>}
        {projects.map(item => (
          <DropdownMenuItem key={item.id} onSelect={() => void moves.put(chat.space_id, item)}>
            <FolderKanban aria-hidden />
            <span className="truncate" dir="auto">
              {item.name}
            </span>
          </DropdownMenuItem>
        ))}
        {project && (
          <>
            {projects.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onSelect={() => void moves.takeOut(chat.space_id, project)}>
              <FolderMinus aria-hidden /> Take out of {project.name}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Picks a group for the project, each with where it is now; `children` is the button that opens it. */
export function AddGroup({
  project,
  tree,
  moves,
  children,
}: {
  project: Project;
  tree: ProjectTree;
  moves: Moves;
  children: React.ReactNode;
}) {
  // A group left in an archived project can be brought here too.
  const others = [
    ...[...tree.active, ...tree.archived]
      .filter(item => item.id !== project.id)
      .flatMap(item => tree.groupsOf(item.id).filter(switchable)),
    ...tree.loose,
  ].sort((a, b) => chatName(a).localeCompare(chatName(b)));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 max-w-72">
        <DropdownMenuLabel>Add a group to {project.name}</DropdownMenuLabel>
        {others.map(chat => (
          <DropdownMenuItem key={chat.space_id} onSelect={() => void moves.put(chat.space_id, project)}>
            <span className="min-w-0 flex-1 truncate" dir="auto">
              {chatName(chat)}
            </span>
            {hasTwin(chat, tree.chats.items) && <ShortId value={shortIdLabel(chat) ?? ''} />}
            <span className="shrink-0 text-xs text-muted-foreground">
              {moves.projectOf(chat.space_id)?.name ?? 'No project'}
            </span>
          </DropdownMenuItem>
        ))}
        {!others.length && (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">Every group Nocheh is in is here already.</p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
