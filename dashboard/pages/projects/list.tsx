/** The table of projects: what each is for, its groups and its open tasks. */
import {FolderKanban} from 'lucide-react';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {refreshResources, useResource} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows} from '../../ui/states';
import {useChats} from '../memory/shared';
import {taskQueries, type TaskPage} from '../tasks/model';
import {byName, useProjects} from './shared';
import {RowName} from '../../ui/list';

export function ProjectList() {
  const {list, projects, own} = useProjects();
  const chats = useChats();
  // Each list's open tasks come with any page of tasks.
  const tasks = useResource<TaskPage>(`/tasks?${taskQueries.open}&scope=all&limit=1`, 60000);
  const openTasks = (id: string) => tasks.data?.scopes.find(scope => scope.id === id)?.open ?? null;
  const sorted = [...projects].sort(byName);
  // The project each chat ends up in: a group's own choice; a topic always follows its group.
  const projectOf = (space: string, parent?: string | null): string | null => {
    if (parent) return projectOf(parent);
    const mine = own.find(row => row.space_id === space);
    return mine?.mode === 'assigned' ? mine.project_id : null;
  };
  // A private chat is in no project, even one an older setting still names (ADR-0242).
  const chatCount = (id: string) => {
    const spaces = new Set([...chats.items.map(chat => chat.space_id), ...own.map(row => row.space_id)]);
    return [...spaces].filter(space => chats.isGroup(space) && projectOf(space, chats.parentOf(space)) === id).length;
  };
  return (
    <Section>
      {list.error && <LoadError className="m-4" what="projects" onRetry={() => void refreshResources()} />}
      {!list.data ? (
        !list.error && <LoadingRows rows={3} />
      ) : sorted.length === 0 ? (
        <EmptyState icon={FolderKanban} title="No projects yet">
          Create a project, then add the chats that belong to it.
        </EmptyState>
      ) : (
        <Table stack aria-label="Projects">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Project</TableHead>
              <TableHead scope="col">What it is for</TableHead>
              <TableHead scope="col">Chats</TableHead>
              <TableHead scope="col">Open tasks</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map(project => {
              const count = chatCount(project.id);
              const archived = project.state === 'archived';
              const open = openTasks(project.id);
              return (
                <TableRow
                  key={project.id}
                  onClick={() => setParams({project: project.id})}
                  className={archived ? 'cursor-pointer text-muted-foreground' : 'cursor-pointer'}
                >
                  <TableCell className="sm:w-[26%] stacked:w-full">
                    <RowName>{project.name}</RowName>
                  </TableCell>
                  <TableCell
                    className="max-w-0 truncate text-muted-foreground stacked:w-full stacked:max-w-none"
                    dir="auto"
                  >
                    {project.description}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground sm:w-32">
                    {archived ? 'Archived' : count === 1 ? '1 chat' : `${count} chats`}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground tabular-nums sm:w-32">
                    {!archived && open !== null && (
                      <a
                        href={href('tasks', {list: project.id})}
                        className="underline-offset-4 hover:text-foreground hover:underline"
                        onClick={event => event.stopPropagation()}
                      >
                        {open}
                        <span className="sr-only stacked:not-sr-only"> open {open === 1 ? 'task' : 'tasks'}</span>
                      </a>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
