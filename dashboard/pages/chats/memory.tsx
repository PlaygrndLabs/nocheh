/** "Memory": what this chat can recall, and what other chats share into it. */
import {ArrowRight} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {useResource} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {type Chat} from '../../lib/chats-model';
import {Action} from '../../ui/action';
import {Details} from '../../ui/details';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {StatusBadge, type Tone} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {answersPrivately, useChatMember} from '../members/hooks';
import {ActionError, memoryRequestsHref, rulesHref, topicMemoryHref, useAction, type Telegram} from './shared';
import {OpenRule} from './sharing';
import {ChatSuggestions} from './suggestions';
import type {ChatContext} from './detail';
import {List} from '../../ui/list';

type Grant = {
  id: string;
  destination: string;
  mode: string;
  state: string;
  revision: number;
  wording: string | null;
  suspended_reason: string | null;
};
type Request = {id: string; state: string};

const availability: Record<string, {tone: Tone; label: string}> = {
  available: {tone: 'good', label: 'Long-term memory ready'},
  limited: {tone: 'warn', label: 'Long-term memory limited'},
  unavailable: {tone: 'neutral', label: 'Long-term memory off'},
};

function Subhead({children, action}: {children: React.ReactNode; action?: React.ReactNode}) {
  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{children}</h3>
      {action}
    </div>
  );
}

export function MemoryCard({chat, telegram, context}: {chat: Chat; telegram: Telegram; context: ChatContext | null}) {
  const space = chat.space_id;
  const owner = chat.kind === 'private' && chat.owner === true;
  const memberOf = useChatMember();
  const state = context?.memory?.availability;
  const badge = state ? availability[state] : null;

  let recall: string;
  if (owner) recall = 'Can recall everything Nocheh knows, from every chat.';
  else if (chat.kind === 'private')
    recall = answersPrivately(memberOf(chat))
      ? 'Can look up this chat, the groups they are in and the groups that share memory with those. Never your private chat.'
      : 'Nocheh doesn’t answer here, so nothing is recalled.';
  else
    recall =
      (telegram.topicMemory === 'topic'
        ? chat.kind === 'topic'
          ? 'Recalls only this topic’s messages. Assistant notes are shared across the group.'
          : 'Each topic recalls only its own messages. Assistant notes are shared across the group.'
        : 'The whole group shares one memory: its main chat and every topic.') +
      ' It sees the groups of its project that share memory with it, and never your private chat or any other group, except what you share below.';

  return (
    <Section>
      <SectionHeader title="Memory" action={badge && <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>} />
      <SectionBody className="space-y-5 pt-2">
        <p className="text-sm">
          {recall}{' '}
          {chat.kind !== 'private' && (
            <a href={topicMemoryHref} className="link font-medium">
              Change topic memory
            </a>
          )}
        </p>
        {!owner && (
          <>
            <SharedFacts space={space} />
            <RulesInto context={context} />
            <PendingRequests space={space} />
            <Details summary="Suggestion settings for this chat">
              <ChatSuggestions space={space} />
            </Details>
          </>
        )}
      </SectionBody>
    </Section>
  );
}

function SharedFacts({space}: {space: string}) {
  const resource = useResource<{grants: Grant[]; next: string | null}>(
    '/memory-access/grants?destination=' + encodeURIComponent(space),
  );
  const action = useAction();
  const {confirm} = useFeedback();
  const current = (resource.data?.grants ?? []).filter(grant => ['active', 'suspended'].includes(grant.state));
  const revoke = async (grant: Grant) => {
    const ok = await confirm({
      title: 'Stop sharing this fact here?',
      body: 'Nocheh can’t use it in this chat any more. Messages already sent stay as they are.',
      confirm: 'Revoke',
      danger: true,
    });
    if (ok)
      await action.run(
        grant.id,
        '/memory-access/grants/' + grant.id + '/revoke',
        {expected_revision: grant.revision},
        {
          success: 'Fact no longer shared here.',
        },
      );
  };
  return (
    <section>
      <Subhead>Facts shared into this chat</Subhead>
      {resource.error && !resource.data ? (
        <p className="text-sm text-warning">Shared facts couldn’t be loaded. Try again shortly.</p>
      ) : !resource.data ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : current.length ? (
        <List bordered>
          {current.map(grant => (
            <li key={grant.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm" dir="auto">
                  {grant.wording || 'The approved wording isn’t available.'}
                </p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <Badge variant="secondary">{grant.mode === 'one_time' ? 'Posts once' : 'Until revoked'}</Badge>
                  {grant.state === 'suspended' &&
                    (grant.suspended_reason === 'private_evidence_unconfirmed' ? (
                      <StatusBadge tone="warn">
                        Paused: it came from a private chat. Share it again to confirm.
                      </StatusBadge>
                    ) : (
                      <StatusBadge tone="warn">Paused until you approve its new wording</StatusBadge>
                    ))}
                </div>
              </div>
              <Action
                size="sm"
                variant="destructive"
                busy={action.busy === grant.id}
                disabled={!!action.busy}
                onClick={() => void revoke(grant)}
              >
                Revoke
              </Action>
            </li>
          ))}
        </List>
      ) : (
        <p className="text-sm text-muted-foreground">
          Nothing shared yet. Facts you approve from the Inbox, or share from Memory, appear here.
        </p>
      )}
      <ActionError text={action.error} />
    </section>
  );
}

function RulesInto({context}: {context: ChatContext | null}) {
  const rules = context?.knowledge_access?.sharing_rules ?? [];
  return (
    <section>
      <Subhead
        action={
          <a href={rulesHref()} className="text-sm link font-medium">
            Sharing rules
          </a>
        }
      >
        Chats that share into this one
      </Subhead>
      {!context ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : rules.length ? (
        <List bordered>
          {rules.map(rule => (
            <li key={rule.id}>
              {/* The rule opens over this chat, so closing it stays here. */}
              <button
                type="button"
                onClick={() => setParams({rule: rule.id})}
                className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <span className="min-w-0 flex-1 truncate text-sm font-medium" dir="auto">
                  {rule.name}
                </span>
                <span className="text-xs text-muted-foreground">
                  from {rule.sources.length} {rule.sources.length === 1 ? 'chat' : 'chats'}
                  {rule.through_group ? ' · through its group' : ''}
                </span>
                <StatusBadge tone={rule.enabled ? 'good' : 'neutral'}>{rule.enabled ? 'On' : 'Off'}</StatusBadge>
              </button>
            </li>
          ))}
        </List>
      ) : (
        <p className="text-sm text-muted-foreground">No other chat shares into this one.</p>
      )}
      <OpenRule />
    </section>
  );
}

function PendingRequests({space}: {space: string}) {
  const resource = useResource<{requests: Request[]; next: string | null}>(
    '/memory-access/requests?destination=' + encodeURIComponent(space),
    30000,
  );
  const pending = (resource.data?.requests ?? []).filter(request => request.state === 'pending').length;
  if (!resource.data || !pending) return null;
  return (
    <a
      href={memoryRequestsHref}
      className="flex items-center gap-3 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm hover:border-warning/60"
    >
      <span className="flex-1">
        <strong>
          {pending}
          {resource.data.next ? '+' : ''} {pending === 1 ? 'request' : 'requests'}
        </strong>{' '}
        to share a fact here {pending === 1 ? 'waits' : 'wait'} for you.
      </span>
      <span className="flex items-center gap-1 font-medium text-primary">
        Review in Inbox <ArrowRight className="size-4" aria-hidden />
      </span>
    </a>
  );
}
