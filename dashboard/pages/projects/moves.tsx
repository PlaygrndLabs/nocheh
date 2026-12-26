/**
 * What the owner does with a project's groups. Moving one, into a project, on to another or out of every one, asks first,
 * with what it means for the groups already there, for private answers and for the group's tasks (ADR-0247, ADR-0276); a
 * topic always follows its group. Letting one share memory with the project's others asks too (ADR-0287).
 */
import {useCommand} from '../memory/shared';
import {useFeedback} from '../../ui/overlay';
import {JoinNotes} from '../chats/project';
import {leaveTasksText, MoveTasksChoice, relatedGroupsHint, sharedChatsNote} from '../chats/rule-dialog';
import {useChatNames} from '../chats/shared';
import {shares, useProjects, type Project} from './shared';

export function useGroupMoves() {
  const feedback = useFeedback();
  const command = useCommand();
  const name = useChatNames();
  const {projects, own} = useProjects();
  const row = (group: string) => own.find(item => item.space_id === group);
  /** The project a group is in by its own choice. */
  const projectOf = (group: string): Project | null => {
    const mine = row(group);
    return mine?.mode === 'assigned' ? (projects.find(project => project.id === mine.project_id) ?? null) : null;
  };

  /** Puts a group in a project; one that is in another says so, and may take its tasks along. */
  const put = async (group: string, project: Project) => {
    const from = projectOf(group);
    let take = false;
    if (
      !(await feedback.confirm({
        title: from ? `Move ${name(group)} to ${project.name}?` : `Add ${name(group)} to ${project.name}?`,
        body: (
          <div className="space-y-3">
            {from && <p>It is in {from.name} now. A group belongs to one project at a time.</p>}
            <JoinNotes space={group} name={name(group)} project={project} names={name} />
            {from && <MoveTasksChoice from={from.name} to={project.name} onChange={move => (take = move)} />}
          </div>
        ),
        confirm: from ? 'Move here' : 'Add',
      }))
    )
      return;
    const result = await command.run('/projects/assignments', {
      space_id: group,
      mode: 'assigned',
      project_id: project.id,
      ...(take ? {tasks: 'move'} : {}),
      expected_revision: row(group)?.revision ?? 0,
    });
    if (result) feedback.toast(`${name(group)} is in ${project.name} now.`);
  };

  // A group taken out of a project joins none, which answers "Which project does this group join?" too. Its tasks stay
  // on that project's list, which its other groups keep seeing.
  const takeOut = async (group: string, project: Project) => {
    if (
      !(await feedback.confirm({
        title: `Remove ${name(group)} from ${project.name}?`,
        body: <p>It then joins no project. {leaveTasksText(project.name)}</p>,
        confirm: 'Remove',
      }))
    )
      return;
    const result = await command.run('/projects/assignments', {
      space_id: group,
      mode: 'none',
      project_id: null,
      expected_revision: row(group)?.revision ?? 0,
    });
    if (result) feedback.toast(`${name(group)} is in no project now.`);
  };

  /** Whether a group reads the project's other groups and they read it: its "Shares memory" switch (ADR-0287). */
  const share = async (group: string, project: Project, on: boolean) => {
    const groups = project.groups ?? [];
    // Also those Nocheh is off in: what the owner chose for one still holds once Nocheh is on there again.
    const all = [
      ...new Set([
        ...groups,
        ...own.filter(item => item.mode === 'assigned' && item.project_id === project.id).map(item => item.space_id),
      ]),
    ];
    const sharing = project.share_chats !== false;
    // Turning one group on while the project shares nothing starts sharing with that group alone.
    const alone = !on
      ? [...new Set([...(project.own_groups ?? []), group])]
      : (sharing ? (project.own_groups ?? []) : all).filter(other => other !== group);
    const with_ = groups.filter(other => other !== group && sharing && shares(project, other));
    if (
      on &&
      with_.length > 0 &&
      !(await feedback.confirm({
        title: `Let ${name(group)} share memory with ${with_.map(name).join(' and ')}?`,
        body: (
          <p>
            Each then reads the others’ chats and memory. {sharedChatsNote} {relatedGroupsHint}
          </p>
        ),
        confirm: 'Share memory',
      }))
    )
      return;
    // A group no longer in the project keeps no choice there; when every group is left out, sharing itself is off.
    const apart = alone.filter(other => all.includes(other)).sort();
    const none = groups.every(other => apart.includes(other));
    const result = await command.run('/projects', {
      id: project.id,
      name: project.name,
      description: project.description,
      state: project.state,
      share_chats: !none,
      own_groups: none ? [] : apart,
      expected_revision: project.revision,
    });
    if (result)
      feedback.toast(
        !on
          ? `${name(group)} reads only its own now.`
          : with_.length
            ? `${name(group)} shares memory now.`
            : 'Turn on one more group: they then share memory.',
      );
  };
  return {busy: command.busy, error: command.error, name, projectOf, put, takeOut, share};
}
