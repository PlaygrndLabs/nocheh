/** Standing permissions: exact actions, and sites or commands allowed in one chat, that Nocheh may run without asking; and revoking them. */
import {useState} from 'react';
import {ShieldCheck} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {refreshResources, useResource} from '../../lib/resource';
import {useChatDirectory} from '../../lib/chat-directory';
import {href} from '../../lib/routes';
import {Action} from '../../ui/action';
import {Details} from '../../ui/details';
import {Section, SectionHeader} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {
  actionName,
  fromNow,
  fullTime,
  useChatNames,
  useCommand,
  type ActionQueue,
  permissionSummary,
  type Permission,
} from './shared';
import {List} from '../../ui/list';

const isActive = (p: Permission) => !p.revoked_at && p.remaining > 0 && new Date(p.expires_at).getTime() > Date.now();

export function Allowed() {
  const queue = useResource<ActionQueue>('/tools/actions', 15000);
  const permissions = queue.data?.permissions ?? [];
  const active = permissions.filter(isActive);
  const ended = permissions.filter(p => !isActive(p));
  return (
    <div className="space-y-4">
      {queue.error && <LoadError what="allowed actions" onRetry={() => void refreshResources()} />}
      <Section>
        <SectionHeader
          title="Allowed actions"
          description="Nocheh may run these without asking until they run out or end: exact actions, and sites or commands you allowed in one chat or topic from a Telegram card, for you and every member there."
        />
        <div className="pt-3">
          {!queue.data ? (
            queue.error ? (
              <EmptyState title="Allowed actions are unavailable">
                Nocheh didn’t answer. Try again in a moment.
              </EmptyState>
            ) : (
              <LoadingRows rows={2} />
            )
          ) : active.length === 0 ? (
            <EmptyState icon={ShieldCheck} title="Every action asks you first">
              Except web pages and outside tools other than Notion asked for in a group, by you or by a member with “Web
              pages and outside tools” on: they run without a card, unless the model built an address or input that
              could carry data. To skip asking for one exact action, turn on “Allow this exact action again” when you
              approve it. On a Telegram card, “Allow where asked” and “Always allow” do the same for a site or command
              in that chat or topic, for you and every member there.
            </EmptyState>
          ) : (
            <ul className="divide-y border-t">
              {active.map(p => (
                <PermissionRow key={p.id} permission={p} disabled={!!queue.error} />
              ))}
            </ul>
          )}
        </div>
        {ended.length > 0 && (
          <div className="border-t px-4 py-4">
            <Details summary={`Ended or revoked (${ended.length})`}>
              <List bordered>
                {ended.map(p => (
                  <PermissionRow key={p.id} permission={p} />
                ))}
              </List>
            </Details>
          </div>
        )}
      </Section>
    </div>
  );
}

function PermissionRow({permission: p, disabled}: {permission: Permission; disabled?: boolean}) {
  const {toast, confirm} = useFeedback();
  const chat = useChatNames();
  const chats = useChatDirectory(60000);
  const place = chats.find(p.scope);
  const command = useCommand();
  const [done, setDone] = useState(false);
  const active = isActive(p) && !done;
  const revoke = async () => {
    const ok = await confirm({
      title: 'Revoke this permission?',
      body: 'Nocheh will ask you again next time. Anything already started keeps running.',
      confirm: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    const body: Record<string, unknown> = {id: p.id};
    if (typeof p.revision === 'number') body.expected_revision = p.revision;
    if (await command.run('/tools/revoke', body, 'revoke')) {
      setDone(true);
      toast('Revoked. Nocheh will ask next time.');
    }
  };
  const ended = p.revoked_at
    ? 'Revoked ' + fromNow(p.revoked_at)
    : p.remaining <= 0
      ? 'Used up'
      : new Date(p.expires_at).getTime() <= Date.now()
        ? 'Ended ' + fromNow(p.expires_at)
        : 'Ends ' + fromNow(p.expires_at);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{actionName(p.kind)}</p>
        <p
          className="mt-1 line-clamp-2 rounded bg-muted px-2 py-1 font-mono text-xs break-all"
          title={permissionSummary(p)}
        >
          {permissionSummary(p) || 'Exact details unavailable'}
        </p>
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>
            In{' '}
            {place ? (
              <a href={href('chats', {chat: p.scope})} className="underline-offset-4 hover:underline" dir="auto">
                {chat(p.scope)}
              </a>
            ) : (
              chat(p.scope)
            )}
            {p.grain === 'chat' && chats.find(p.space_id)?.kind === 'topic' ? ', in one topic' : ''}
          </span>
          {p.grain === 'chat' && <Badge variant="secondary">Chat rule</Badge>}
          {active && (
            <StatusBadge tone="good">{p.remaining === 1 ? '1 use left' : `${p.remaining} uses left`}</StatusBadge>
          )}
          <span title={fullTime(p.revoked_at ?? p.expires_at)}>{done ? 'Revoked just now' : ended}</span>
        </p>
        {command.error && (
          <Notice tone="bad" className="mt-2">
            {command.error}
          </Notice>
        )}
      </div>
      {active && (
        <Action
          size="sm"
          variant="destructive"
          busy={command.busy === 'revoke'}
          disabled={disabled}
          onClick={() => void revoke()}
          aria-label={`Revoke permission to ${actionName(p.kind).toLowerCase()}`}
        >
          Revoke
        </Action>
      )}
    </li>
  );
}
