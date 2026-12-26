/** What the Projects pages share: a project as the server lists it, which groups are in it, and which of them share memory. */
import {useResource} from '../../lib/resource';
import type {DecisionKind} from '../../lib/supervision';
import {useFeedback} from '../../ui/overlay';
import {useCommand, type Conversation} from '../memory/shared';

export type Project = {
  id: string;
  name: string;
  description: string;
  state: 'active' | 'archived';
  /** The groups Nocheh serves that are in this project, as the server lists them. */
  groups?: string[];
  /** "Share group chats": its groups read each other (ADR-0267). On unless turned off. */
  share_chats?: boolean;
  /** The groups whose "Shares memory" switch is off: each reads only its own (ADR-0287). */
  own_groups?: string[];
  revision: number;
};

/** Whether a group's "Shares memory" switch in the project is on: sharing on and the group not left out. */
export const shares = (project: Pick<Project, 'share_chats' | 'own_groups'>, group: string) =>
  project.share_chats !== false && !(project.own_groups ?? []).includes(group);
/** The project's groups that share, when at least two do: they read each other. Fewer means no group shares. */
export const sharingGroups = (project: Pick<Project, 'share_chats' | 'own_groups'>, groups: string[]) => {
  const on = groups.filter(group => shares(project, group));
  return on.length > 1 ? on : [];
};
/** One line on who reads what, under the switches. */
export function sharingSummary(groups: string[], on: string[], name: (id: string) => string): string {
  if (on.length < 2) return 'No groups share. Each group reads only its own chat.';
  const off = groups.filter(group => !on.includes(group));
  const shared = on.map(name).join(' + ') + ' share one memory.';
  if (!off.length) return shared;
  return `${shared} ${off.map(name).join(' and ')} ${off.length > 1 ? 'read only their own' : 'reads only its own'}.`;
}
export type Assignment = {
  space_id: string;
  project_id: string | null;
  mode: 'assigned' | 'none' | 'inherit';
  revision: number;
};
export type ContextChat = Conversation & {
  effective: {project: Project | null; inherited: boolean; own_assignment: Assignment | null};
};
export type Knowledge = {
  type: 'claim' | 'learned';
  id: string;
  subject: string;
  content: string | null;
  uncertainty: string | null;
  evidence?: {id: string}[];
};
export type ProjectContext = {
  project: Project;
  conversations: ContextChat[];
  knowledge: {items: Knowledge[]; total: number; next_cursor: string | null};
  decisions: {
    items: {kind: DecisionKind; id: string; title: string; state: string}[];
    total: number;
    next_cursor: string | null;
  };
};
export function useProjects() {
  const list = useResource<{projects: Project[]; next: string | null}>('/projects?after=', 30000);
  const assignments = useResource<{assignments: Assignment[]; next: string | null}>(
    '/projects/assignments?after=',
    30000,
  );
  return {list, assignments, projects: list.data?.projects ?? [], own: assignments.data?.assignments ?? []};
}

/** Active projects first, each part by name. */
export const byName = (a: Project, b: Project) =>
  a.state === b.state ? a.name.localeCompare(b.name) : a.state === 'active' ? -1 : 1;

/** Archiving a project, which asks first, and bringing one back. */
export function useProjectState() {
  const feedback = useFeedback();
  const command = useCommand();
  const set = async (project: Project, state: Project['state']) => {
    if (
      state === 'archived' &&
      !(await feedback.confirm({
        title: `Archive ${project.name}?`,
        body:
          'It moves to Archived with its history.' +
          (project.groups?.length
            ? ` ${project.groups.length === 1 ? 'Its group has' : `Its ${project.groups.length} groups have`} no task list and share no memory until you move them or restore it.`
            : ' No group can be added until you restore it.'),
        confirm: 'Archive',
        danger: true,
      }))
    )
      return;
    const result = await command.run('/projects', {
      id: project.id,
      name: project.name,
      description: project.description,
      state,
      expected_revision: project.revision,
    });
    if (result) feedback.toast(state === 'archived' ? 'Project archived.' : 'Project restored.');
  };
  return {busy: command.busy, error: command.error, set};
}
