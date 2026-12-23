/** The dialog that makes a project or edits its name, what it is about, and which of its groups share memory. */
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {Action} from '../../ui/action';
import {FormField, TickLine} from '../../ui/form';
import {Dialog, useFeedback} from '../../ui/overlay';
import {Notice} from '../../ui/states';
import {relatedGroupsHint, sharedChatsNote} from '../chats/rule-dialog';
import {useChats, useCommand} from '../memory/shared';
import {sharingSummary, ticked, useProjects, type Project} from './shared';
import {List} from '../../ui/list';

export function ProjectDialog({project, onClose}: {project: Project | null; onClose: (created?: string) => void}) {
  const feedback = useFeedback();
  const command = useCommand();
  const [name, setName] = useState(project?.name ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const chats = useChats();
  const {projects} = useProjects();
  // The project's groups, from its list row: the context's own row does not name them.
  const groups = (project && projects.find(p => p.id === project.id)?.groups) ?? [];
  // Ticks start from the saved project; a group with no saved choice starts ticked while sharing is on.
  const [sharing, setSharing] = useState({
    share_chats: project?.share_chats !== false,
    own_groups: project?.own_groups ?? [],
  });
  const on = groups.filter(group => ticked(sharing, group));
  const tick = (group: string, value: boolean) =>
    setSharing(prior =>
      value
        ? // Ticking a group while none are ticked turns sharing back on for that group only.
          prior.share_chats
          ? {share_chats: true, own_groups: prior.own_groups.filter(other => other !== group)}
          : {share_chats: true, own_groups: groups.filter(other => other !== group)}
        : {...prior, own_groups: [...new Set([...prior.own_groups, group])]},
    );
  const save = async () => {
    // No group ticked turns sharing off; otherwise the unticked groups are kept as their own (ADR-0287).
    const none = groups.length > 0 && on.length === 0;
    const result = await command.run<Project>('/projects', {
      ...(project ? {id: project.id} : {}),
      name: name.trim(),
      description,
      ...(project
        ? {
            share_chats: !none && sharing.share_chats,
            own_groups: none ? [] : sharing.own_groups.filter(group => groups.includes(group)).sort(),
          }
        : {}),
      state: project?.state ?? 'active',
      expected_revision: project?.revision ?? 0,
    });
    if (result) {
      feedback.toast(project ? 'Project saved.' : 'Project created.');
      onClose(project ? undefined : result.id);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={open => !open && onClose()}
      title={project ? 'Edit project' : 'New project'}
      footer={
        <>
          <Button variant="outline" onClick={() => onClose()} disabled={command.busy}>
            Cancel
          </Button>
          <Action busy={command.busy} disabled={!name.trim()} onClick={() => void save()}>
            {project ? 'Save' : 'Create project'}
          </Action>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={event => {
          event.preventDefault();
          if (name.trim()) void save();
        }}
      >
        <FormField label="Name" htmlFor="project-name">
          <Input
            id="project-name"
            value={name}
            maxLength={200}
            autoFocus
            onChange={event => setName(event.target.value)}
          />
        </FormField>
        <FormField
          label="What it is about"
          htmlFor="project-description"
          hint="Optional. Helps Nocheh recognise chats that belong here."
        >
          <Textarea
            id="project-description"
            rows={4}
            maxLength={4000}
            value={description}
            onChange={event => setDescription(event.target.value)}
          />
        </FormField>
        {project && groups.length > 1 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Groups that share memory</legend>
            <p className="text-xs text-muted-foreground">
              Ticked groups read each other’s chats and memory. An unticked group reads only its own. Tasks stay one
              list for all groups either way. A group added later starts ticked.
            </p>
            <List bordered>
              {groups.map(group => (
                <li key={group}>
                  <TickLine className="px-3 py-2" checked={on.includes(group)} onChange={ticked => tick(group, ticked)}>
                    <span className="block truncate" dir="auto">
                      {chats.name(group)}
                    </span>
                  </TickLine>
                </li>
              ))}
            </List>
            <div className="flex flex-wrap gap-1">
              <Button size="sm" variant="ghost" onClick={() => setSharing({share_chats: true, own_groups: []})}>
                Tick all
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setSharing({share_chats: false, own_groups: []})}>
                Clear
              </Button>
            </div>
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {sharingSummary(groups, on.length > 1 ? on : [], chats.name)}{' '}
              {on.length > 1 && `${sharedChatsNote} ${relatedGroupsHint}`}
            </p>
          </fieldset>
        )}
        {command.error && <Notice tone="bad">{command.error}</Notice>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
