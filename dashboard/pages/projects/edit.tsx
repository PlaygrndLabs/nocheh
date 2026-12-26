/** The dialog that makes a project or edits its name and what it is about. */
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {Action} from '../../ui/action';
import {FormField} from '../../ui/form';
import {Dialog, useFeedback} from '../../ui/overlay';
import {Notice} from '../../ui/states';
import {useCommand} from '../memory/shared';
import type {Project} from './shared';

export function ProjectDialog({project, onClose}: {project: Project | null; onClose: (created?: string) => void}) {
  const feedback = useFeedback();
  const command = useCommand();
  const [name, setName] = useState(project?.name ?? '');
  const [description, setDescription] = useState(project?.description ?? '');
  const save = async () => {
    const result = await command.run<Project>('/projects', {
      ...(project ? {id: project.id} : {}),
      name: name.trim(),
      description,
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
        {command.error && <Notice tone="bad">{command.error}</Notice>}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
