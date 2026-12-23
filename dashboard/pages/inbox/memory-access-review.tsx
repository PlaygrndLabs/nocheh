/** A chat asked to use something from your memory: see where it came from and who will see it, edit the wording,
 * choose how long, approve or not. */
import {useId, useState} from 'react';
import {Textarea} from '@/components/ui/textarea';
import {Action} from '../../ui/action';
import {Details, Technical} from '../../ui/details';
import {FormField, Segmented, TickLine} from '../../ui/form';
import {Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {useChatDirectory} from '../../lib/chat-directory';
import {EvidenceLinks, Fact, Facts, ReviewDrawer, type ReviewState} from './review-drawer';
import {fromNow, fullTime, stateLabel, useChatNames, useCommand} from './shared';
import {Quote} from '../../ui/quote';

type Request = {
  id: string;
  destination: string;
  state: string;
  revision: number;
  expires_at: string;
  created_at?: string;
  wording: string | null;
  relationship_path?: string[];
  evidence?: {id: string}[];
  provenance?: unknown;
  /** The chats the fact came from; null is a source Nocheh can no longer place. */
  source_spaces?: (string | null)[];
  /** Where Nocheh may reuse a lasting share: the destination, or every chat of its group when topics share memory. */
  audience?: {space: string; group: string | null};
  /** Whether "Until I revoke it" also posts the wording now, unless the owner changes it. */
  post_default?: boolean;
};

export function MemoryAccessReview({
  request,
  review,
  onClose,
}: {
  request: Request;
  review: ReviewState;
  onClose: () => void;
}) {
  const {toast} = useFeedback();
  const chat = useChatNames();
  const chats = useChatDirectory(60000);
  const command = useCommand();
  const id = useId();
  const [wording, setWording] = useState(request.wording ?? '');
  const [mode, setMode] = useState<'one_time' | 'persistent'>('one_time');
  const [post, setPost] = useState(!!request.post_default);
  const pending = request.state === 'pending';
  const locked = !!(review.changed || review.unavailable) || !!command.busy;
  const where = chat(request.destination);
  // Every member of a group can read all of its topics, so whatever is posted or answered there is seen by the whole group.
  const readers = chat(chats.parentOf(request.destination) ?? request.destination);
  const sources = request.source_spaces ?? [];
  const [label, tone] = stateLabel(request.state);

  const decide = async (decision: 'one_time' | 'persistent' | 'reject') => {
    const done = await command.run(
      '/memory-access/requests/' + encodeURIComponent(request.id) + '/decide',
      {
        decision,
        expected_revision: request.revision,
        ...(decision === 'reject' ? {} : {wording}),
        ...(decision === 'persistent' ? {post} : {}),
      },
      decision === 'reject' ? 'reject' : 'approve',
    );
    if (!done) return;
    toast(
      decision === 'reject'
        ? 'Not shared.'
        : decision === 'one_time'
          ? `Posted once in ${where}.`
          : `${where} can use this until you revoke it.` + (post ? ' Nocheh posts it there now.' : ''),
    );
    onClose();
  };

  return (
    <ReviewDrawer
      title={`Share a fact with ${where}?`}
      description={pending ? 'Only the wording below is shared. Where it came from stays private.' : undefined}
      onClose={onClose}
      review={review}
      error={command.error}
      footer={
        pending ? (
          <>
            <Action
              busy={command.busy === 'approve'}
              disabled={locked || review.stale || !wording.trim()}
              onClick={() => void decide(mode)}
            >
              {mode === 'one_time' ? `Post it once in ${where}` : 'Share until I revoke it'}
            </Action>
            <Action
              variant="outline"
              busy={command.busy === 'reject'}
              disabled={locked}
              onClick={() => void decide('reject')}
            >
              Don’t share
            </Action>
          </>
        ) : undefined
      }
    >
      {!pending && (
        <StatusBadge tone={tone} dot>
          {label}
        </StatusBadge>
      )}
      {review.stale && pending && (
        <Notice tone="warn" title="Can’t be shared in this form">
          The fact changed or the request ran out of time after it was suggested. You can still say no.
        </Notice>
      )}
      <Facts>
        <Fact label="Chat">{where}</Fact>
        <Fact label="Came from">
          {sources.length
            ? sources.map(space => (space ? chat(space) : 'A chat Nocheh can’t place')).join(', ')
            : 'Unknown'}
        </Fact>
        <Fact label="Who will see it">Everyone in {readers}</Fact>
        <Fact label="Answer needed">
          <span title={fullTime(request.expires_at)}>
            {new Date(request.expires_at).getTime() > Date.now() ? 'Ends ' + fromNow(request.expires_at) : 'Expired'}
          </span>
        </Fact>
      </Facts>
      {pending ? (
        <>
          <FormField
            label="Wording the chat may see"
            htmlFor={id + '-wording'}
            hint="You can shorten or soften it before sharing."
            aside={`${wording.length} / 12000`}
          >
            <Textarea
              id={id + '-wording'}
              rows={5}
              dir="auto"
              maxLength={12000}
              value={wording}
              disabled={!!command.busy}
              onChange={event => setWording(event.target.value)}
            />
          </FormField>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">How long</p>
            <Segmented
              label="How long"
              value={mode}
              onChange={setMode}
              disabled={!!command.busy}
              options={[
                {value: 'one_time', label: 'Just this once'},
                {value: 'persistent', label: 'Until I revoke it'},
              ]}
            />
            <p className="text-xs text-muted-foreground">
              {mode === 'one_time'
                ? 'Nocheh posts this exact wording there now.'
                : request.audience?.group
                  ? `Nocheh may use it when it answers in ${chat(request.audience.group)} and all its topics, until you revoke it under Chats.`
                  : `Nocheh may use it when it answers in ${where} only, until you revoke it under Chats.`}
            </p>
            {mode === 'persistent' && (
              <TickLine checked={post} disabled={!!command.busy} onChange={setPost}>
                Also post it in {where} now
              </TickLine>
            )}
          </div>
        </>
      ) : (
        <Quote>{request.wording || 'The wording couldn’t be read.'}</Quote>
      )}
      <Details summary="Why Nocheh suggested this">
        <div className="space-y-3 text-sm">
          <p>
            {request.relationship_path?.length
              ? 'It is connected through ' + request.relationship_path.join(' → ') + '.'
              : 'It is connected through confirmed messages.'}
          </p>
          <EvidenceLinks ids={(request.evidence ?? []).map(item => item.id)} />
          <Technical value={request.provenance ?? null} summary="Where it came from (only you see this)" />
        </div>
      </Details>
    </ReviewDrawer>
  );
}
