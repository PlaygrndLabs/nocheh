/**
 * "Project": which project a group belongs to. A topic always follows its group's project. While the project shares its
 * group chats, an answer in any of its groups uses all of them (ADR-0267); otherwise only that group (ADR-0247).
 */
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Spinner} from '@/components/ui/spinner';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {chatName, parentOf, type Chat} from '../../lib/chats-model';
import {Action} from '../../ui/action';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {Notice} from '../../ui/states';
import {Dialog, useFeedback} from '../../ui/overlay';
import {
  leaveTasksText,
  MoveTasksChoice,
  otherGroupsText,
  projectNote,
  projectTasksWarning,
  relatedGroupsHint,
} from './rule-dialog';
import {ActionError, chatHref, useAction, useChatNames} from './shared';

export type Project = {
  id: string;
  name: string;
  state: string;
  /** The groups Nocheh serves that are in this project, as the server lists them. */
  groups?: string[];
  /** "Share group chats": its groups read each other (ADR-0267). */
  share_chats?: boolean;
  /** The groups left unticked in "Groups that share memory" (ADR-0287). */
  own_groups?: string[];
  revision?: number;
};
type Assignment = {
  space_id: string;
  project_id: string | null;
  mode: 'assigned' | 'none' | 'inherit';
  revision: number;
};
type Effective = {project: Project | null; inherited: boolean; own_assignment: Assignment | null};

const NONE = '__none';
const NEW = '__new';
const UNANSWERED = '';

/**
 * Whether a group has answered which project it joins: a project, or "None". A group with no row, or one that only
 * follows no project ('inherit', left by an older removal or an undo), has not.
 */
const answered = (own: Assignment | null | undefined) => !!own && own.mode !== 'inherit';

/**
 * What joining a project means, shown before a group joins one: the project's other groups first, that people in two
 * of them can get private answers that combine them, then its task list.
 */
export function JoinNotes({
  space,
  name,
  project,
  names,
}: {
  space: string;
  name: string;
  project: Project;
  names: (space: string) => string;
}) {
  const others = (project.groups ?? []).filter(group => group !== space).map(names);
  return (
    <div className="space-y-3">
      <p>{otherGroupsText(project.name, others)}</p>
      <Notice tone="warn">
        {others.length ? `${projectNote(project.share_chats)} ${relatedGroupsHint}` : relatedGroupsHint}
      </Notice>
      <p>{projectTasksWarning(name, [project.name])}</p>
    </div>
  );
}

/** The projects a group can join: active ones, plus the one it is in now. */
function useProjectChoices(current?: Project | null) {
  const projects = useResource<{projects: Project[]; next: string | null}>('/projects?after=');
  const choices = (projects.data?.projects ?? []).filter(project => project.state !== 'archived');
  if (current && !choices.some(project => project.id === current.id)) choices.push(current);
  return {projects, choices};
}

/**
 * Asks which project a group joins when the owner turns Nocheh on in it and it has no answer yet: one of the owner's
 * projects, a new one named after the group, or none. The answer and the switch go in one request (ADR-0253), so
 * nothing is turned on without an answer; Cancel leaves the group off.
 */
export function JoinProjectDialog({chat, open, onDone}: {chat: Chat; open: boolean; onDone: () => void}) {
  const {choices} = useProjectChoices();
  const names = useChatNames();
  const action = useAction();
  const [choice, setChoice] = useState(UNANSWERED);
  const group = chat.space_id,
    name = chatName(chat);
  // The server names a new project after the group's title, or "Group" when it has none.
  const fresh = chat.name?.trim() || 'Group';
  const project = choices.find(item => item.id === choice);
  const save = async () => {
    const result = await action.run(
      'join',
      '/chats/state',
      {
        chat_id: group,
        state: 'active',
        project: project ? {mode: 'assigned', project_id: project.id} : choice === NEW ? {mode: 'new'} : {mode: 'none'},
      },
      {
        success: project
          ? `${name} joins ${project.name}.`
          : choice === NEW
            ? `${name} joins its new project.`
            : `${name} joins no project.`,
      },
    );
    if (result) onDone();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onDone()}
      title="Which project does this group join?"
      description={`Choose before Nocheh answers in ${name}. A family group belongs in none.`}
      footer={
        <>
          <Button variant="outline" onClick={onDone}>
            Cancel
          </Button>
          <Action busy={action.busy === 'join'} disabled={choice === UNANSWERED} onClick={() => void save()}>
            Turn on
          </Action>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <label htmlFor="join-project" className="sr-only">
          Project for this group
        </label>
        <NativeSelect
          id="join-project"

          value={choice}
          onChange={event => setChoice(event.target.value)}
        >
          <NativeSelectOption value={UNANSWERED} disabled>
            Choose a project…
          </NativeSelectOption>
          <NativeSelectOption value={NEW}>New project “{fresh}”</NativeSelectOption>
          <NativeSelectOption value={NONE}>None</NativeSelectOption>
          {choices.map(item => (
            <NativeSelectOption key={item.id} value={item.id}>
              {item.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {project ? (
          <JoinNotes space={group} name={name} project={project} names={names} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {choice === NEW && 'A new project with only this group in it. You can rename it in Projects. '}
            {relatedGroupsHint}
          </p>
        )}
        <ActionError text={action.error} />
      </div>
    </Dialog>
  );
}

/**
 * What turning Nocheh on in a group first shows. `ask`: which project it joins, when the group has no answer yet.
 * `project`: the project it is already in, whose other groups and task list are named before it turns on, since it
 * then joins them. `settled` turns true once that is known, or once loading failed, when the group's card asks
 * instead.
 */
export function useJoinQuestion(group: string) {
  const effective = useResource<Effective>('/projects/effective?space=' + encodeURIComponent(group));
  const {projects} = useProjectChoices();
  const own = effective.data?.own_assignment ?? null;
  const placed =
    own?.mode === 'assigned'
      ? ((projects.data?.projects ?? []).find(project => project.id === own.project_id) ??
        effective.data?.project ??
        null)
      : null;
  return {
    settled: (!!effective.data && !!projects.data) || !!effective.error || !!projects.error,
    ask: !!effective.data && !!projects.data && !answered(own),
    project: effective.data && projects.data ? placed : null,
  };
}

/** True while a served group has not said which project it joins, which its Project card asks. */
export function useProjectUnanswered(chat: Chat, served: boolean): boolean {
  const asks = served && chat.kind === 'group';
  const effective = useResource<Effective>(
    asks ? '/projects/effective?space=' + encodeURIComponent(chat.space_id) : null,
  );
  const {choices} = useProjectChoices(effective.data?.project);
  return asks && !!effective.data && !answered(effective.data.own_assignment ?? null) && choices.length > 0;
}

export function ProjectCard({chat, served}: {chat: Chat; served: boolean}) {
  if (chat.kind === 'topic') return <TopicProject chat={chat} />;
  return <GroupProject chat={chat} served={served} />;
}

/** A topic always follows its group's project: its card only says which (ADR-0247). */
function TopicProject({chat}: {chat: Chat}) {
  const parent = parentOf(chat) ?? '';
  const group = useResource<Effective>('/projects/effective?space=' + encodeURIComponent(parent));
  const names = useChatNames();
  const project = group.data?.project ?? null;
  return (
    <Section>
      <SectionHeader title="Project" description="A topic always follows its group’s project." />
      <SectionBody className="pt-3 text-sm">
        {group.error && !group.data ? (
          <p className="text-warning">Projects couldn’t be loaded. Try again shortly.</p>
        ) : !group.data ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              Follows{' '}
              <a href={chatHref(parent)} className="link font-medium" dir="auto">
                {names(parent)}
              </a>
              ’s project: <strong dir="auto">{project ? project.name : 'none'}</strong>.
            </span>
            {project && (
              <a href={href('projects', {project: project.id})} className="link font-medium">
                Open project
              </a>
            )}
          </p>
        )}
      </SectionBody>
    </Section>
  );
}

function GroupProject({chat, served}: {chat: Chat; served: boolean}) {
  const space = chat.space_id;
  const effective = useResource<Effective>('/projects/effective?space=' + encodeURIComponent(space));
  const data = effective.data;
  const {projects, choices} = useProjectChoices(data?.project);
  const names = useChatNames();
  const action = useAction();
  const feedback = useFeedback();
  const own = data?.own_assignment ?? null;
  const name = names(space);
  // A served group with no answer yet asks which project it joins; "None" is an answer too.
  const unanswered = served && !!data && !answered(own) && choices.length > 0;
  const value = unanswered ? UNANSWERED : own?.mode === 'assigned' ? (own.project_id ?? NONE) : NONE;

  const save = (next: string, take = false) => {
    const target = choices.find(project => project.id === next);
    void action.run(
      'save',
      '/projects/assignments',
      {
        space_id: space,
        ...(target ? {mode: 'assigned', project_id: target.id} : {mode: 'none', project_id: null}),
        ...(take ? {tasks: 'move'} : {}),
        expected_revision: own?.revision ?? 0,
      },
      {success: target ? `Moved to ${target.name}.` : unanswered ? 'Joins no project.' : 'Removed from its project.'},
    );
  };
  const change = async (next: string) => {
    if (next === value) return;
    const target = choices.find(project => project.id === next),
      current = data?.project ?? null;
    // Joining a project is confirmed first, naming the groups already there; a move says its tasks stay behind
    // unless the owner takes them along.
    let take = false;
    if (
      target &&
      !(await feedback.confirm({
        title: (current ? `Move ${name} to ` : `Put ${name} in `) + target.name + '?',
        body: (
          <div className="space-y-3">
            <JoinNotes space={space} name={name} project={target} names={names} />
            {current && <MoveTasksChoice from={current.name} to={target.name} onChange={move => (take = move)} />}
          </div>
        ),
        confirm: current ? 'Move here' : 'Put it here',
      }))
    )
      return;
    // Leaving a project for none asks too: its tasks stay on that project's list, for that project's chats.
    if (
      !target &&
      current &&
      !(await feedback.confirm({
        title: `Remove ${name} from ${current.name}?`,
        body: <p>It then joins no project. {leaveTasksText(current.name)}</p>,
        confirm: 'Remove',
      }))
    )
      return;
    save(next, take);
  };

  const loading = !data || !projects.data;
  const failed = (effective.error && !data) || (projects.error && !projects.data);
  return (
    <Section>
      <SectionHeader
        title="Project"
        description="A project gives its groups a role, skills and a task list. While it shares its group chats, an answer in any of its groups can use all of them."
      />
      <SectionBody className="pt-3">
        {failed ? (
          <p className="text-sm text-warning">Projects couldn’t be loaded. Try again shortly.</p>
        ) : loading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="space-y-3">
            {unanswered && (
              <Notice
                tone="warn"
                title="Which project does this group join?"
                action={
                  <Action variant="outline" size="sm" busy={action.busy === 'save'} onClick={() => save(NONE)}>
                    None
                  </Action>
                }
              >
                Choose its project below, or None. {relatedGroupsHint}
              </Notice>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="chat-project" className="sr-only">
                Project for this group
              </label>
              <NativeSelect
                id="chat-project"
                className="sm:w-80"
                value={value}
                disabled={!!action.busy}
                onChange={event => void change(event.target.value)}
              >
                {unanswered && (
                  <NativeSelectOption value={UNANSWERED} disabled>
                    Choose a project…
                  </NativeSelectOption>
                )}
                <NativeSelectOption value={NONE}>No project</NativeSelectOption>
                {choices.map(project => (
                  <NativeSelectOption key={project.id} value={project.id}>
                    {project.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {action.busy && <Spinner />}
              {data.project && (
                <a href={href('projects', {project: data.project.id})} className="text-sm link font-medium">
                  Open project
                </a>
              )}
            </div>
            {data.project && (
              <p className="text-sm text-muted-foreground">
                {otherGroupsText(
                  data.project.name,
                  (choices.find(project => project.id === data.project!.id)?.groups ?? [])
                    .filter(group => group !== space)
                    .map(names),
                )}{' '}
                {projectNote(
                  ((found: Project) => found.share_chats !== false && !(found.own_groups ?? []).includes(space))(
                    choices.find(project => project.id === data.project!.id) ?? data.project,
                  ),
                )}
              </p>
            )}
          </div>
        )}
        {!loading && !failed && !choices.length && (
          <p className="mt-2 text-sm text-muted-foreground">
            No projects yet. Create one in{' '}
            <a href={href('projects')} className="link font-medium">
              Projects
            </a>
            .
          </p>
        )}
        <ActionError text={action.error} />
      </SectionBody>
    </Section>
  );
}

/**
 * A private chat never joins a project (ADR-0242). A setting saved before that rule may still name one: Nocheh
 * ignores it, and the owner removes it here, as a reset asks before it runs. A topic's row can only go back to
 * following its chat (ADR-0247).
 */
export function PrivateChatProject({chat, yours}: {chat: Chat; yours: boolean}) {
  const effective = useResource<Effective>('/projects/effective?space=' + encodeURIComponent(chat.space_id));
  const projects = useResource<{projects: Project[]; next: string | null}>('/projects?after=');
  const action = useAction();
  const own = effective.data?.own_assignment;
  const never = yours ? 'Your private chat never joins a project.' : 'A private chat never joins a project.';
  if (own?.mode !== 'assigned') return <p className="px-1 text-sm text-muted-foreground">{never}</p>;
  const name = projects.data?.projects.find(project => project.id === own.project_id)?.name;
  const topic = chat.kind === 'topic';
  return (
    <div>
      <Notice
        tone="warn"
        title="An older setting puts this chat in a project"
        action={
          <Action
            variant="outline"
            size="sm"
            busy={action.busy === 'remove'}
            onClick={() =>
              void action.run(
                'remove',
                '/projects/assignments',
                {
                  space_id: chat.space_id,
                  mode: topic ? 'inherit' : 'none',
                  project_id: null,
                  expected_revision: own.revision,
                },
                {success: 'Removed from its project.'},
              )
            }
          >
            Remove it
          </Action>
        }
      >
        {never} Nocheh ignores the setting that puts it in {name ?? 'a project'}. Remove it, also so a reset can run.
      </Notice>
      <ActionError text={action.error} />
    </div>
  );
}
