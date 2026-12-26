/**
 * How a team works, as auto update reads it with every message. A group's note (ADR-0413) is learned by Nocheh from the
 * group's own messages: the owner sees it on the group's page in Chats, can rewrite it (Nocheh then never replaces it) or
 * ask Nocheh to learn it again. A project's text (ADR-0459) is the owner's alone, on the project's page, and holds for all
 * its groups; a note the owner wrote for one group goes before it.
 */
import * as React from 'react';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {useDraftSource} from '../../lib/drafts';
import {useResource} from '../../lib/resource';
import {Section, SectionHeader} from '../../ui/section';
import {useFeedback} from '../../ui/overlay';
import {useCommand} from '../memory/shared';

type Workflow = {
  group: string;
  note: string;
  written_by: 'nocheh' | 'owner';
  messages: number;
  written_at: string | null;
  problem: string | null;
  learning: boolean;
  revision: number;
};
type ProjectText = {project: string; note: string; written_at: string | null; revision: number};

const aboutGroup =
  'A short note on how this team works here: who hands work to whom, what its signals mean, how it sets priority. Nocheh learns it from the group’s own messages, about once a week, and reads each new message, push and pull request with it when it updates tasks. Rewrite it if it is wrong: Nocheh then keeps your words. What is the same in all groups of a project goes in “How this project works”, on the project’s page.';
const aboutProject =
  'In your own words, how work usually goes: when a task is done, what a tick means, who reviews and merges. A few general lines are enough: Nocheh finds the rest in the messages, and what your team writes later goes first. It reads each new message in the project’s groups, and each push and pull request, with your text when it updates tasks. Only you change it. What is different in one group goes in that group’s own note, “How this group works”, on its page in Chats.';

/** Where the note came from, in the owner's words. */
function origin(flow: Workflow): string {
  const day = flow.written_at ? new Date(flow.written_at).toLocaleDateString() : null;
  if (flow.written_by === 'owner')
    return day ? `Written by you on ${day}. Nocheh does not change it.` : 'Written by you.';
  if (!flow.note)
    return flow.problem
      ? 'Nocheh could not learn it yet. It tries again by itself.'
      : day
        ? `Nocheh read ${flow.messages} messages on ${day}. They add nothing to “How this project works”. It looks again about once a week.`
        : 'Not learned yet. Nocheh learns it once the group has at least 30 messages, within a few minutes of that.';
  return `Learned by Nocheh from ${flow.messages} messages${day ? ` on ${day}` : ''}. It learns it again about once a week.`;
}

/** The text of a group or a project. Its edits are saved with the page's own Save; `more` is a button under it. */
function Editor({
  of,
  text,
  label,
  what,
  placeholder,
  more,
}: {
  of: {group: string} | {project: string};
  text: {note: string; revision: number};
  label: string;
  /** What the Save bar calls it. */
  what: string;
  placeholder: string;
  more?: {label: string; body: Record<string, unknown>; done: string};
}) {
  const command = useCommand();
  const feedback = useFeedback();
  const [draft, setDraft] = React.useState<string | null>(null);
  const shown = draft ?? text.note;
  const changed = draft !== null && draft.trim() !== text.note;
  const send = async (body: Record<string, unknown>) => {
    const saved = await command.run('/tasks/workflows', {...of, expected_revision: text.revision, ...body});
    if (saved) setDraft(null);
    return !!saved;
  };
  useDraftSource({
    id: 'workflow:' + Object.values(of)[0],
    labels: changed ? [what] : [],
    save: async () => {
      if (!(await send({note: shown}))) throw new Error('The note did not save. Reload the page and try again.');
    },
    discard: () => setDraft(null),
  });
  return (
    <>
      <Textarea
        aria-label={label}
        dir="auto"
        rows={7}
        maxLength={2000}
        value={shown}
        placeholder={placeholder}
        onChange={event => setDraft(event.target.value)}
      />
      {more && (
        <Button
          variant="outline"
          size="sm"
          disabled={command.busy}
          onClick={() =>
            void send(more.body).then(done =>
              feedback.toast(done ? more.done : 'That did not work. Reload the page and try again.'),
            )
          }
        >
          {more.label}
        </Button>
      )}
    </>
  );
}

/** The note of one group, on its own page in Chats: shown for a group of an active project. */
export function GroupWorkflow({chat}: {chat: string}) {
  const flow = useResource<Workflow>('/tasks/workflows?group=' + encodeURIComponent(chat), 30000).data;
  if (!flow) return null;
  return (
    <Section aria-label="How this group works">
      <SectionHeader title="How this group works" description={aboutGroup} />
      <div className="mt-3 space-y-3 border-t px-4 py-3">
        <p className={flow.problem && !flow.note ? 'text-xs text-warning' : 'text-xs text-muted-foreground'}>
          {origin(flow)}
        </p>
        <Editor
          of={{group: flow.group}}
          text={flow}
          label="Workflow note"
          what="How this group works"
          placeholder="No note yet. If you clear it, Nocheh learns it again."
          more={{
            label: 'Learn again',
            body: {learn: true},
            done: 'Nocheh learns it again from the group’s messages now.',
          }}
        />
      </div>
    </Section>
  );
}

/** The owner's text on one active project, on its page in Projects. */
export function ProjectWorkflow({project}: {project: string}) {
  const flow = useResource<ProjectText>('/tasks/workflows?project=' + encodeURIComponent(project), 30000).data;
  if (!flow) return null;
  return (
    <Section aria-label="How this project works">
      <SectionHeader title="How this project works" description={aboutProject} />
      <div className="mt-3 space-y-3 border-t px-4 py-3">
        {flow.note && flow.written_at && (
          <p className="text-xs text-muted-foreground">
            Written by you on {new Date(flow.written_at).toLocaleDateString()}.
          </p>
        )}
        <Editor
          of={{project: flow.project}}
          text={flow}
          label="How this project works"
          what="How this project works"
          placeholder="Empty: Nocheh goes by each group’s own note."
        />
      </div>
    </Section>
  );
}
