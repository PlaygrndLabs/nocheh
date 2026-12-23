/** Nocheh noticed a name: remember it as a person or project, or link an account to someone known. */
import {useId, useState} from 'react';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOptGroup, NativeSelectOption} from '@/components/ui/native-select';
import {useResource} from '../../lib/resource';
import {decisionLink} from '../../lib/supervision';
import {Action} from '../../ui/action';
import {Details, Technical} from '../../ui/details';
import {FormField} from '../../ui/form';
import {Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {EvidenceLinks, ReviewDrawer, type ReviewState} from './review-drawer';
import {identityTitle} from './decision-lines';
import {stateLabel, useCommand} from './shared';
import {List} from '../../ui/list';

/** Another name for the same person or project, waiting on this card. */
type FoldedName = {id: string; name: string; reason?: string; revision: number; source_reference?: {id: string} | null};
type Suggestion = {
  id: string;
  kind: 'person' | 'project' | 'binding' | string;
  name: string;
  reason?: string;
  candidate_entity_id?: string | null;
  /** The People name of the person this name may be. */
  candidate_name?: string;
  source_reference?: {id: string} | null;
  status?: string;
  revision: number;
  /** Set when this name was folded into another card; that card answers for it. */
  merged_into?: string | null;
  also_called?: FoldedName[];
};
type Known = {id: string; name: string; kind: string};

const ENTITY_ID = /^[a-f0-9]{64}$/;

export function IdentityReview({
  suggestion,
  review,
  onClose,
}: {
  suggestion: Suggestion;
  review: ReviewState;
  onClose: () => void;
}) {
  const {toast} = useFeedback();
  const command = useCommand();
  const id = useId();
  const [target, setTarget] = useState(suggestion.candidate_entity_id ?? '');
  const pending = (suggestion.status ?? 'pending') === 'pending';
  const binding = suggestion.kind === 'binding';
  // A name that may be someone Nocheh already knows: the owner says whether it is them.
  const maybe = suggestion.kind === 'person' && !!suggestion.candidate_entity_id;
  const known = suggestion.candidate_name || 'someone you already know';
  const folded = pending && !!suggestion.merged_into;
  const also = suggestion.also_called ?? [];
  const locked = !!(review.changed || review.unavailable) || !!command.busy;
  const targetError =
    binding && target && !ENTITY_ID.test(target.trim()) ? 'A person ID is 64 letters and digits.' : '';
  const [label, tone] = stateLabel(suggestion.status ?? 'pending');

  /** `link` is the person or project the name belongs to; none remembers someone or something new. */
  const decide = async (decision: 'confirm' | 'reject', link = '', tag: string = decision) => {
    const body: Record<string, unknown> = {decision, expected_revision: suggestion.revision};
    if (decision === 'confirm' && link) body.entity_id = link;
    const done = await command.run('/entities/' + encodeURIComponent(suggestion.id) + '/decide', body, tag);
    if (!done) return;
    toast(
      decision === 'reject'
        ? 'Dismissed.'
        : binding
          ? 'Linked.'
          : link
            ? `Nocheh will remember “${suggestion.name}” as ${known}.`
            : `Nocheh will remember “${suggestion.name}”.`,
    );
    onClose();
  };
  /** Take a folded name back out, so it waits as its own card. */
  const split = async (name: {id: string; name: string; revision: number}) => {
    const done = await command.run(
      '/entities/' + encodeURIComponent(name.id) + '/split',
      {expected_revision: name.revision},
      'split:' + name.id,
    );
    if (!done) return;
    toast(`“${name.name}” waits as its own card again.`);
    onClose();
  };

  const explanation =
    suggestion.kind === 'project'
      ? 'Nocheh noticed what looks like a project. Confirm to keep track of it under Memory.'
      : binding
        ? 'Nocheh thinks this Telegram account belongs to a person you already know.'
        : maybe
          ? 'Nocheh noticed a name that may be someone you already know.'
          : 'Nocheh noticed someone new. Confirm to remember them as a person under Memory.';

  return (
    <ReviewDrawer
      title={identityTitle(suggestion.kind, suggestion.name)}
      onClose={onClose}
      review={review}
      error={command.error}
      footer={
        pending && !folded && maybe ? (
          <>
            <Action
              busy={command.busy === 'same'}
              disabled={locked || review.stale}
              onClick={() => void decide('confirm', suggestion.candidate_entity_id!, 'same')}
            >
              Same person
            </Action>
            <Action
              variant="outline"
              busy={command.busy === 'new'}
              disabled={locked || review.stale}
              onClick={() => void decide('confirm', '', 'new')}
            >
              Someone new
            </Action>
            <Action
              variant="outline"
              busy={command.busy === 'reject'}
              disabled={locked}
              onClick={() => void decide('reject')}
            >
              Dismiss
            </Action>
          </>
        ) : pending && !folded ? (
          <>
            <Action
              busy={command.busy === 'confirm'}
              disabled={locked || review.stale || (binding && (!target.trim() || !!targetError))}
              onClick={() => void decide('confirm', target.trim())}
            >
              {binding ? 'Link' : 'Remember'}
            </Action>
            <Action
              variant="outline"
              busy={command.busy === 'reject'}
              disabled={locked}
              onClick={() => void decide('reject')}
            >
              Dismiss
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
      {folded && (
        <Notice
          tone="info"
          title="This name waits on another card"
          action={
            <Action
              variant="outline"
              size="sm"
              busy={command.busy === 'split:' + suggestion.id}
              disabled={locked}
              onClick={() => void split(suggestion)}
            >
              Not the same
            </Action>
          }
        >
          Nocheh thinks it is the same {suggestion.kind === 'project' ? 'project' : 'person'}.{' '}
          <a className="link" href={decisionLink('entity', suggestion.merged_into!)}>
            Open that card
          </a>{' '}
          to answer for every name at once.
        </Notice>
      )}
      <p className="text-sm">{explanation}</p>
      {pending && !folded && maybe && (
        <Notice tone="info" title={'Maybe ' + known}>
          “{suggestion.name}” may be {known}, who is already in People. Same person keeps “{suggestion.name}” as another
          name for them. Someone new remembers a new person.
        </Notice>
      )}
      {suggestion.reason && (
        <blockquote dir="auto" className="border-l-2 border-input pl-3 text-sm text-foreground/80">
          {suggestion.reason}
        </blockquote>
      )}
      {pending && also.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-muted-foreground">Also called</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Remember keeps every name below for this one {suggestion.kind}.
          </p>
          <List bordered aria-label="Also called" className="mt-2">
            {also.map(name => (
              <li key={name.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span dir="auto" className="min-w-0 text-sm break-words">
                  {name.name}
                </span>
                <Action
                  variant="outline"
                  size="sm"
                  busy={command.busy === 'split:' + name.id}
                  disabled={locked}
                  onClick={() => void split(name)}
                >
                  Not the same
                </Action>
              </li>
            ))}
          </List>
        </div>
      )}
      {binding && pending && (
        <FormField
          label="Person to link to"
          htmlFor={id + '-target'}
          error={targetError}
          hint="Nocheh filled in its best guess. Change it only if you know the person’s ID."
        >
          <Input
            id={id + '-target'}
            value={target}
            spellCheck={false}
            className="font-mono text-xs"
            disabled={!!command.busy}
            onChange={event => setTarget(event.target.value)}
          />
        </FormField>
      )}
      {pending && !folded && !binding && (
        <SameAs suggestion={suggestion} locked={locked || !!review.stale} onClose={onClose} />
      )}
      <EvidenceLinks ids={[suggestion.source_reference?.id, ...also.map(name => name.source_reference?.id)]} />
      <Technical value={suggestion} />
    </ReviewDrawer>
  );
}

/** Says this card is the same person or project as another waiting card, or as one Nocheh already knows. */
function SameAs({suggestion, locked, onClose}: {suggestion: Suggestion; locked: boolean; onClose: () => void}) {
  const {toast} = useFeedback();
  const command = useCommand();
  const id = useId();
  const [choice, setChoice] = useState('');
  const kind = suggestion.kind === 'project' ? 'project' : 'person';
  const cards = useResource<{suggestions: Suggestion[]}>('/entities/suggestions?after=', 30000);
  const known = useResource<{entities: Known[]}>(
    '/entities?' + new URLSearchParams({kind, q: '', after: '', state: 'active'}),
    60000,
  );
  const waiting = (cards.data?.suggestions ?? []).filter(card => card.id !== suggestion.id && card.kind === kind);
  const remembered = known.data?.entities ?? [];
  if (!waiting.length && !remembered.length) return null;
  const [type, targetId] = choice.split(':') as ['card' | 'entity' | '', string | undefined];
  const chosen =
    type === 'card'
      ? waiting.find(card => card.id === targetId)?.name
      : remembered.find(entity => entity.id === targetId)?.name;

  const apply = async () => {
    if (!targetId || !chosen) return;
    const done =
      type === 'card'
        ? await command.run('/entities/' + encodeURIComponent(suggestion.id) + '/fold', {
            target_id: targetId,
            expected_revision: suggestion.revision,
          })
        : await command.run('/entities/' + encodeURIComponent(suggestion.id) + '/decide', {
            decision: 'confirm',
            entity_id: targetId,
            expected_revision: suggestion.revision,
          });
    if (!done) return;
    toast(
      type === 'card'
        ? `“${suggestion.name}” now waits on “${chosen}”.`
        : `Nocheh will remember “${suggestion.name}” as ${chosen}.`,
    );
    onClose();
  };

  return (
    <Details summary="Same as…">
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Is this the same {kind} as another name? Pick it. A waiting card then answers for both names, and a {kind}{' '}
          Nocheh knows gets this name too.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <FormField label="Same as" htmlFor={id + '-same'} className="min-w-48 flex-1">
            <NativeSelect id={id + '-same'} value={choice} onChange={event => setChoice(event.target.value)}>
              <NativeSelectOption value="">Choose…</NativeSelectOption>
              {waiting.length > 0 && (
                <NativeSelectOptGroup label="Waiting for you">
                  {waiting.map(card => (
                    <NativeSelectOption key={card.id} value={'card:' + card.id}>
                      {card.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelectOptGroup>
              )}
              {remembered.length > 0 && (
                <NativeSelectOptGroup label={kind === 'project' ? 'Projects Nocheh knows' : 'People Nocheh knows'}>
                  {remembered.map(entity => (
                    <NativeSelectOption key={entity.id} value={'entity:' + entity.id}>
                      {entity.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelectOptGroup>
              )}
            </NativeSelect>
          </FormField>
          <Action variant="outline" busy={!!command.busy} disabled={locked || !chosen} onClick={() => void apply()}>
            {type === 'entity' ? 'Remember as this' : 'Move to that card'}
          </Action>
        </div>
        {command.error && <p className="text-xs text-destructive">{command.error}</p>}
      </div>
    </Details>
  );
}
