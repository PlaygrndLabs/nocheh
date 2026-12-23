/** The groups of a project: adding one, taking one out, and whether each shares its memory with the others. */
import {Button} from '@/components/ui/button';
import {List, ListRow} from '../../ui/list';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {ChatPicker} from '../chats/chat-picker';
import {JoinNotes} from '../chats/project';
import {leaveTasksText, MoveTasksChoice} from '../chats/rule-dialog';
import {chatHref} from '../chats/shared';
import {useChats, useCommand} from '../memory/shared';
import {sharingGroups, useProjects, type ContextChat, type Project, type ProjectContext} from './shared';

export function ProjectChats({project, context}: {project: Project; context: ProjectContext}) {
  const feedback = useFeedback();
  const command = useCommand();
  const chats = useChats();
  const {projects, own} = useProjects();
  const members = context.conversations;
  // The list row names the project's served groups; the context's own row does not.
  const listed = {...project, groups: projects.find(p => p.id === project.id)?.groups ?? []};
  const shared = sharingGroups(project, listed.groups);
  const ownOf = (space: string) => own.find(row => row.space_id === space);
  const elsewhere = (space: string) => {
    const assignment = ownOf(space);
    return assignment?.mode === 'assigned' && assignment.project_id !== project.id
      ? (projects.find(p => p.id === assignment.project_id)?.name ?? 'another project')
      : null;
  };

  // Adding a group is confirmed first: the groups already here, what that means for private answers, its task list.
  const add = async (adding: string) => {
    const other = elsewhere(adding),
      name = chats.name(adding);
    let take = false;
    if (
      !(await feedback.confirm({
        title: other ? `Move ${name}?` : `Add ${name} to ${project.name}?`,
        body: (
          <div className="space-y-3">
            {other && <p>It is in {other} now. A group belongs to one project at a time.</p>}
            <JoinNotes space={adding} name={name} project={listed} names={chats.name} />
            {other && <MoveTasksChoice from={other} to={project.name} onChange={move => (take = move)} />}
          </div>
        ),
        confirm: other ? 'Move here' : 'Add',
      }))
    )
      return;
    const result = await command.run('/projects/assignments', {
      space_id: adding,
      mode: 'assigned',
      project_id: project.id,
      ...(take ? {tasks: 'move'} : {}),
      expected_revision: ownOf(adding)?.revision ?? 0,
    });
    if (result) feedback.toast(`${chats.name(adding)} added.`);
  };

  // A group taken out of a project joins none, which answers "Which project does this group join?" too. It asks first:
  // the group's tasks stay on this project's list, which its other chats keep seeing (ADR-0276).
  const remove = async (chat: ContextChat) => {
    const name = chats.name(chat.space_id);
    if (
      !(await feedback.confirm({
        title: `Remove ${name} from ${project.name}?`,
        body: <p>It then joins no project. {leaveTasksText(project.name)}</p>,
        confirm: 'Remove',
      }))
    )
      return;
    const result = await command.run('/projects/assignments', {
      space_id: chat.space_id,
      mode: 'none',
      project_id: null,
      expected_revision: ownOf(chat.space_id)?.revision ?? chat.effective.own_assignment?.revision ?? 0,
    });
    if (result) feedback.toast(`${chats.name(chat.space_id)} removed.`);
  };

  return (
    <Section>
      <SectionHeader
        title="Groups in this project"
        description={
          members.length > 1
            ? 'They share one task list, whichever of them share memory. People in two of them can get private answers that combine them.'
            : undefined
        }
        className="border-b"
      />
      {members.length === 0 ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">No chats yet.</p>
      ) : (
        <List aria-label="Groups in this project">
          {members.map(chat => {
            const topic = !!chat.parent_space || chats.find(chat.space_id)?.kind === 'topic';
            return (
              <ListRow
                key={chat.space_id}
                title={
                  <a href={chatHref(chat.space_id)} className="underline-offset-4 hover:underline">
                    {chats.name(chat.space_id)}
                  </a>
                }
                detail={topic ? 'Through its group' : undefined}
                className="py-2.5"
                controls={
                  !topic && (
                    <>
                      {listed.groups.length > 1 && (
                        <StatusBadge dot tone={shared.includes(chat.space_id) ? 'good' : 'neutral'}>
                          {shared.includes(chat.space_id) ? 'Shares memory' : 'Own memory only'}
                        </StatusBadge>
                      )}
                      <Button size="sm" variant="ghost" disabled={command.busy} onClick={() => void remove(chat)}>
                        Remove
                      </Button>
                    </>
                  )
                }
              />
            );
          })}
        </List>
      )}
      {(project.state === 'active' || command.error || (chats.error && !chats.items.length)) && (
        <SectionBody className="space-y-3 border-t pt-4">
          {/* Picking a group asks first, in the dialog that explains what joining means; each row says where the group
              is now, so a move is never a surprise. */}
          {project.state === 'active' && (
            <ChatPicker
              label="Add a group"
              value={[]}
              onChange={() => undefined}
              onPick={space => void add(space)}
              detail={chat => {
                const other = elsewhere(chat.space_id);
                return other ? 'In ' + other : 'No project';
              }}
              exclude={members.map(member => member.space_id)}
              disabled={command.busy}
              wholeGroups
              compact
            />
          )}
          {command.error && <Notice tone="bad">{command.error}</Notice>}
          {chats.error && !chats.items.length && (
            <p className="text-xs text-muted-foreground">Couldn’t load the list of chats.</p>
          )}
        </SectionBody>
      )}
    </Section>
  );
}
