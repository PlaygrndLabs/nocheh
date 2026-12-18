/**
 * How a group works (ADR-0413): a short note Nocheh learns from the group's own messages, which auto update reads with
 * every message of the group. The owner sees it on the group's page in Chats, can rewrite it (Nocheh then never
 * replaces it) or ask Nocheh to learn it again.
 */
import * as React from 'react';
import {useResource} from '../../lib/resource';
import {Button, Card, CardHeader, Textarea} from '../../ui/core';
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

const about =
  'A short note on how this team works here: who hands work to whom, what its signals mean, how it sets priority. Nocheh learns it from the group’s own messages, about once a week, and reads each new message with it when it updates tasks. Rewrite it if it is wrong: Nocheh then keeps your words.';

/** Where the note came from, in the owner's words. */
function origin(flow: Workflow): string {
  const day = flow.written_at ? new Date(flow.written_at).toLocaleDateString() : null;
  if (flow.written_by === 'owner')
    return day ? `Written by you on ${day}. Nocheh does not change it.` : 'Written by you.';
  if (!flow.note)
    return flow.problem
      ? 'Nocheh could not learn it yet. It tries again by itself.'
      : 'Not learned yet. Nocheh learns it once the group has at least 30 messages, within a few minutes of that.';
  return `Learned by Nocheh from ${flow.messages} messages${day ? ` on ${day}` : ''}. It learns it again about once a week.`;
}

/** The note of one group, on its own page in Chats: shown for a group of an active project. */
export function GroupWorkflow({chat}: {chat: string}) {
  const flow = useResource<Workflow>('/tasks/workflows?group=' + encodeURIComponent(chat), 30000).data;
  const command = useCommand();
  const feedback = useFeedback();
  const [draft, setDraft] = React.useState<string | null>(null);
  if (!flow) return null;
  const text = draft ?? flow.note;
  const changed = draft !== null && draft.trim() !== flow.note;
  const save = async (body: Record<string, unknown>, done: string) => {
    if (await command.run('/tasks/workflows', {group: flow.group, expected_revision: flow.revision, ...body})) {
      setDraft(null);
      feedback.toast(done);
    } else feedback.toast('That did not save. Reload the page and try again.');
  };
  return (
    <Card aria-label="How this group works">
      <CardHeader title="How this group works" description={about} />
      <div className="mt-3 space-y-3 border-t border-line px-5 py-3">
        <p className={flow.problem && !flow.note ? 'text-xs text-warn' : 'text-xs text-muted'}>{origin(flow)}</p>
        <Textarea
          aria-label="Workflow note"
          dir="auto"
          rows={7}
          maxLength={2000}
          value={text}
          placeholder="No note yet."
          onChange={event => setDraft(event.target.value)}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!changed || command.busy}
            onClick={() =>
              void save(
                {note: text},
                text.trim() ? 'Saved. Nocheh reads messages here with your note.' : 'Cleared. Nocheh learns it again.',
              )
            }
          >
            Save
          </Button>
          {changed && (
            <Button variant="ghost" disabled={command.busy} onClick={() => setDraft(null)}>
              Discard
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={command.busy}
            onClick={() => void save({learn: true}, 'Nocheh learns it again from the group’s messages now.')}
          >
            Learn again
          </Button>
        </div>
      </div>
    </Card>
  );
}
