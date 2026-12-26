/**
 * The tree of projects: each with its groups under it, and each group with its topics. A name opens the thing itself: a
 * project its page, a group or topic its page in Chats. Groups in no project wait under their own heading, and archived
 * projects are folded away at the end, so what is in use is never mixed with what is not.
 */
import {useState} from 'react';
import {Archive, FolderKanban, FolderMinus, MoreHorizontal, Pencil, Plus} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {refreshResources} from '../../lib/resource';
import {href} from '../../lib/routes';
import {Action} from '../../ui/action';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {many, Tree, TreeLink, TreeNote, TreeRow} from '../../ui/tree';
import {ProjectDialog} from './edit';
import {useGroupMoves} from './moves';
import {AddGroup, GroupRow, useProjectTree} from './rows';
import {useProjectState, type Project} from './shared';

/** The page's first line: what there is, in one sentence. */
export function ProjectSummary() {
  const {ready, active, groupsOf, topicsOf, openTasks} = useProjectTree();
  if (!ready || !active.length)
    return 'A project gives related groups one role, skills, task list and connections. While it shares its group chats, an answer in any of its groups can use all of them.';
  const groups = active.flatMap(project => groupsOf(project.id));
  const topics = groups.flatMap(group => topicsOf(group.space_id));
  const open = active.map(project => openTasks(project.id));
  // Until the tasks are read nobody knows how many there are.
  const known = open.every(count => count !== null);
  return (
    `${many(active.length, 'project')} with ${many(groups.length, 'group')}` +
    (topics.length ? ` and ${many(topics.length, 'topic')}` : '') +
    '.' +
    (known
      ? ` ${many(
          open.reduce((sum, count) => sum + count, 0),
          'open task',
        )}.`
      : '')
  );
}

export function ProjectList() {
  const tree = useProjectTree();
  const {ready, failed, chats, active, archived, groupsOf, loose, openTasks} = tree;
  const moves = useGroupMoves();
  const change = useProjectState();
  const [editing, setEditing] = useState<Project | null>(null);

  const row = (project: Project) => {
    const groups = groupsOf(project.id);
    const open = openTasks(project.id);
    const kept = project.state === 'archived';
    return (
      <TreeRow
        key={project.id}
        id={project.id}
        name={project.name}
        icon={kept ? Archive : FolderKanban}
        quiet={kept}
        title={
          <TreeLink strong href={href('projects', {project: project.id})}>
            {project.name}
          </TreeLink>
        }
        holds={(groups.length > 0 || !kept) && many(groups.length, 'group')}
        detail={project.description}
        cells={[
          null,
          !kept && open !== null && (
            <a
              href={href('tasks', {list: project.id})}
              className="text-muted-foreground tabular-nums underline-offset-4 hover:text-foreground hover:underline"
            >
              {open}
              <span className="sr-only stacked:not-sr-only"> open</span>
              <span className="sr-only"> {open === 1 ? 'task' : 'tasks'}</span>
            </a>
          ),
        ]}
        actions={
          kept ? (
            <Action size="sm" variant="outline" busy={change.busy} onClick={() => void change.set(project, 'active')}>
              Restore<span className="sr-only"> {project.name}</span>
            </Action>
          ) : (
            <>
              <AddGroup project={project} tree={tree} moves={moves}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label={`Add a group to ${project.name}`}
                  title="Add a group"
                >
                  <Plus aria-hidden />
                </Button>
              </AddGroup>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label={`More for ${project.name}`}
                  >
                    <MoreHorizontal aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setEditing(project)}>
                    <Pencil aria-hidden /> Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void change.set(project, 'archived')}>
                    <Archive aria-hidden /> Archive
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )
        }
      >
        {groups.length > 0
          ? groups.map(chat => <GroupRow key={chat.space_id} {...{chat, project, tree, moves}} />)
          : !kept && (
              <TreeNote columns={3}>
                No groups yet.
                <AddGroup project={project} tree={tree} moves={moves}>
                  <Button variant="outline" size="sm">
                    <Plus aria-hidden /> Add a group
                  </Button>
                </AddGroup>
              </TreeNote>
            )}
      </TreeRow>
    );
  };

  if (!ready)
    return (
      <Section>
        {failed ? (
          <LoadError className="m-4" what="projects" onRetry={() => void refreshResources()} />
        ) : (
          <LoadingRows rows={4} />
        )}
      </Section>
    );
  return (
    <Section>
      {(failed || moves.error || change.error) && (
        <div className="space-y-3 border-b p-4">
          {failed && <LoadError what="projects" onRetry={() => void refreshResources()} />}
          {(moves.error || change.error) && <Notice tone="bad">{moves.error || change.error}</Notice>}
        </div>
      )}
      {!active.length && (
        <EmptyState icon={FolderKanban} title="No projects yet">
          Create a project, then add the groups that belong to it.
        </EmptyState>
      )}
      {(active.length > 0 || archived.length > 0 || loose.length > 0) && (
        <Tree label="Projects" columns={['Project, groups and topics', 'Nocheh here', 'Open tasks']}>
          {active.map(row)}
          {loose.length > 0 && (
            <TreeRow
              id="no-project"
              name="the groups in no project"
              icon={FolderMinus}
              title={<span className="font-medium text-muted-foreground">Not in a project</span>}
              holds={many(loose.length, 'group')}
              cells={[null, null]}
            >
              {loose.map(chat => (
                <GroupRow key={chat.space_id} project={null} {...{chat, tree, moves}} />
              ))}
            </TreeRow>
          )}
          {archived.length > 0 && (
            <TreeRow
              id="archived"
              name="the archived projects"
              icon={Archive}
              open={false}
              quiet
              title={<span className="font-medium">Archived</span>}
              holds={many(archived.length, 'project')}
              cells={[null, null]}
            >
              {archived.map(row)}
            </TreeRow>
          )}
        </Tree>
      )}
      {chats.more && (
        <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
          Not every chat could be loaded, so topics may be missing here.
        </p>
      )}
      {editing && <ProjectDialog project={editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}
