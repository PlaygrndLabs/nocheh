/** "Allowed actions": standing permissions Nocheh may use here without asking again. */
import {actionKindLabel, formatDate, type Chat} from '../../lib/chats-model';
import {href} from '../../lib/routes';
import {Action} from '../../ui/action';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {useFeedback} from '../../ui/overlay';
import {ActionError, useAction} from './shared';
import type {ChatContext, Permission} from './detail';
import {List} from '../../ui/list';

/** `group`: the chat is a group or one of its topics, never the owner's private chat or one of its topics. */
export function AllowedActions({chat, group, context}: {chat: Chat; group: boolean; context: ChatContext | null}) {
  const action = useAction();
  const {confirm} = useFeedback();
  const now = Date.now();
  const permissions = (context?.external_actions?.permissions ?? []).filter(
    item => !item.revoked_at && item.remaining > 0 && new Date(item.expires_at).getTime() > now,
  );
  const revoke = async (permission: Permission) => {
    const ok = await confirm({
      title: 'Revoke this permission?',
      body: 'Nocheh will ask you again before doing this. Actions already done aren’t undone.',
      confirm: 'Revoke',
      danger: true,
    });
    if (ok)
      await action.run(
        permission.id,
        '/tools/revoke',
        {id: permission.id},
        {success: 'Permission revoked.', operation: false},
      );
  };
  return (
    <Section>
      <SectionHeader
        title="Allowed actions"
        description={
          chat.kind === 'topic'
            ? group
              ? 'Permissions belong to the whole group.'
              : 'Permissions belong to the whole private chat.'
            : undefined
        }
      />
      <SectionBody className="pt-3">
        {!context ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : permissions.length ? (
          <List bordered>
            {permissions.map(permission => (
              <li key={permission.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{actionKindLabel[permission.kind] ?? 'Other actions'}</p>
                  <p className="text-xs text-muted-foreground">
                    {permission.remaining} {permission.remaining === 1 ? 'use' : 'uses'} left · until{' '}
                    {formatDate(permission.expires_at)}
                  </p>
                </div>
                <Action
                  size="sm"
                  variant="destructive"
                  busy={action.busy === permission.id}
                  disabled={!!action.busy}
                  onClick={() => void revoke(permission)}
                >
                  Revoke
                </Action>
              </li>
            ))}
          </List>
        ) : (
          <p className="text-sm text-muted-foreground">
            {group
              ? 'Web pages and outside tools other than Notion run without a card when you ask here, or a member with “Web pages and outside tools” on asks, unless the model built an address or input that could carry data. A message for this chat asked for here goes out without one. Commands still wait for your approval in the '
              : 'Nothing without asking. Each action waits for your approval in the '}
            <a href={href('inbox')} className="link font-medium">
              Inbox
            </a>
            .
          </p>
        )}
        <ActionError text={action.error} />
      </SectionBody>
    </Section>
  );
}
