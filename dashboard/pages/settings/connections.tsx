/**
 * A Notion connection: your own, used only in your private chat (ADR-0271), or a project's, used in its groups and your
 * private chat (ADR-0268). The owner signs in to Notion here, then turns it on and chooses which Notion calls ask first.
 * The sign-in stays with the other keys and is never shown again. Every control acts at once.
 */
import {useState} from 'react';
import {ExternalLink, Unplug} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Switch} from '@/components/ui/switch';
import {apiPost, type ApiError} from '../../lib/api';
import {refreshResources, useResource} from '../../lib/resource';
import {Action} from '../../ui/action';
import {Details} from '../../ui/details';
import {Section} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Facts} from '../../ui/stat';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {leaveToSignIn} from '../connections/sign-in';
import {errorWords, when} from '../memory/shared';

type Approval = 'changes' | 'everything' | 'nothing';
export type NotionSettings = {enabled: boolean; approval: Approval; revision: number};
export type NotionSignIn = {
  connected: boolean;
  method: 'oauth' | 'token' | null;
  workspace: string | null;
  /** The Notion account signed in, as Notion's own notion-get-self tool names it; null until Notion says. */
  account_name: string | null;
  account_email: string | null;
  connected_at: number | null;
  reconnect: boolean;
};

const approvals: {value: Approval; label: string}[] = [
  {value: 'changes', label: 'Reads run, changes ask me'},
  {value: 'everything', label: 'Everything asks me'},
  {value: 'nothing', label: 'Nothing asks me'},
];
/** Said before Nothing asks me is picked and while it is: under it, Notion's page tools run in your private chat without a card (ADR-0251, ADR-0263). */
const nothingAsksWarning =
  'With this on, text Nocheh reads, like a forwarded message, a file or a Notion page, can also make it save, change or delete your Notion pages without asking. It still asks before it reads a page outside your Notion that you didn’t send it, adds an image, embed or file from outside, or uses calendar, Notion AI agents, uploads or a tool Notion adds later.';
const signInErrors: Record<string, string> = {
  notion_sign_in_expired: 'That Notion sign-in took too long or was started elsewhere. Press Connect Notion again.',
  notion_sign_in_refused: 'Notion did not accept the sign-in. Press Connect Notion again.',
  notion_token_refused: 'Notion refused that token. Check it in Notion’s developer portal and paste it again.',
  invalid_notion_token: 'That doesn’t look like a Notion token.',
  notion_unavailable: 'Notion could not be reached. Try again in a minute.',
  notion_registration_failed: 'Notion did not register Nocheh. Try again in a minute.',
};
export const signInWords = (e: unknown) => signInErrors[(e as ApiError)?.message ?? ''] ?? errorWords(e);
/** Which Notion account a sign-in belongs to: `Name (email)`, either one alone, or empty when Notion has not said. */
export const notionAccount = (status: Pick<NotionSignIn, 'account_name' | 'account_email'>) =>
  status.account_name && status.account_email
    ? `${status.account_name} (${status.account_email})`
    : (status.account_name ?? status.account_email ?? '');

export function NotionConnection({project}: {project?: {id: string; name: string}}) {
  const query = project ? '?project=' + encodeURIComponent(project.id) : '';
  const signIn = useResource<NotionSignIn>('/connections/notion' + query);
  const saved = useResource<NotionSettings>('/notion' + query);
  const feedback = useFeedback();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const target = project ? {project: project.id} : {};
  const data = saved.data;

  const run = async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    setProblem(null);
    try {
      await work();
    } catch (e) {
      setProblem(signInWords(e));
    } finally {
      setBusy(null);
      await refreshResources().catch(() => {});
    }
  };
  const save = async (next: Partial<Pick<NotionSettings, 'enabled' | 'approval'>>) => {
    if (
      next.approval === 'nothing' &&
      !(await feedback.confirm({
        title: 'Let Nocheh use your Notion without asking?',
        body: nothingAsksWarning,
        confirm: 'Nothing asks me',
      }))
    )
      return;
    await run('setting', async () => {
      await apiPost('/notion', {...target, expected_revision: data?.revision, ...next});
    });
  };
  const connect = () =>
    run('connect', async () => {
      const {url} = await apiPost<{url: string}>('/connections/notion/start', {
        ...target,
        redirect: window.location.origin + '/?connect=notion',
      });
      leaveToSignIn({service: 'notion', project: project?.id}, url);
    });
  const saveToken = () =>
    run('token', async () => {
      await apiPost('/connections/notion/token', {...target, token});
      setToken('');
      feedback.toast('Notion token saved. Now turn it on.');
    });
  const disconnect = async () => {
    const ok = await feedback.confirm({
      title: project ? `Disconnect ${project.name}’s Notion?` : 'Disconnect Notion?',
      body: 'Nocheh forgets this Notion sign-in and stops using it. The Notion pages stay as they are.',
      confirm: 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    await run('disconnect', async () => {
      await apiPost('/connections/notion/disconnect', target);
      if (data?.enabled) await apiPost('/notion', {...target, expected_revision: data.revision, enabled: false});
      feedback.toast('Notion disconnected.');
    });
  };

  if ((signIn.error && !signIn.data) || (saved.error && !data))
    return <LoadError what="Notion" onRetry={() => void refreshResources()} />;
  if (!signIn.data || !data)
    return (
      <Section>
        <LoadingRows rows={3} />
      </Section>
    );
  const status = signIn.data;
  const suffix = project ? '-' + project.id.slice(0, 8) : '',
    enabledId = 'notion-enabled' + suffix,
    approvalId = 'notion-approval' + suffix;
  return (
    <Section>
      {problem && (
        <div className="px-4 pt-4">
          <Notice tone="bad">{problem}</Notice>
        </div>
      )}
      {/* Nothing to turn on before the sign-in; one left on when Notion ended it can still be turned off. */}
      {(status.connected || data.enabled) && (
        <SettingRow
          title={project ? 'Use this project’s Notion' : 'Use Notion'}
          htmlFor={enabledId}
          description={data.enabled ? undefined : 'Off: Nocheh keeps the sign-in but makes no Notion calls.'}
        >
          <div className="flex sm:justify-end">
            <Switch
              id={enabledId}
              checked={data.enabled}
              disabled={!!busy}
              onCheckedChange={enabled => void save({enabled})}
            />
          </div>
        </SettingRow>
      )}
      {data.enabled && (
        <SettingRow
          title="Ask me first"
          htmlFor={approvalId}
          description={
            <>
              Which Notion calls wait for your yes in your private chat and the Inbox.
              {data.approval === 'nothing' && <span className="mt-1 block text-warning">{nothingAsksWarning}</span>}
            </>
          }
          more={
            project ? (
              <>
                <p>
                  Anyone who talks to Nocheh in this project’s groups can ask for a call, so Nothing asks me isn’t
                  offered here.
                </p>
                <p>A read of a page outside Notion asks like a change. Deny rules still win.</p>
              </>
            ) : (
              <>
                <p>
                  A read of a page outside your Notion, such as a public notion.site page, asks like a change. With
                  Nothing asks me, it asks only when you didn’t send that address yourself, and always in a background
                  job.
                </p>
                <p>
                  A background job reads without asking only if its card said so and this setting allows it. Its changes
                  always ask.
                </p>
                <p>Scheduled tasks always ask. Deny rules still win.</p>
              </>
            )
          }
        >
          <NativeSelect
            id={approvalId}
            value={data.approval}
            disabled={!!busy}
            onChange={event => void save({approval: event.target.value as Approval})}
          >
            {approvals
              .filter(item => !project || item.value !== 'nothing')
              .map(item => (
                <NativeSelectOption key={item.value} value={item.value}>
                  {item.label}
                </NativeSelectOption>
              ))}
          </NativeSelect>
        </SettingRow>
      )}
      <SettingRow
        title="Notion sign-in"
        description={
          status.connected ? (
            <>
              <Facts
                rows={[
                  ['Account', status.account_name],
                  ['Email', status.account_email],
                  ['Workspace', status.workspace],
                  [
                    'Signed in',
                    (status.connected_at ? when(new Date(status.connected_at * 1000).toISOString()) : '') +
                      (status.method === 'token' ? ' with an MCP token' : ''),
                  ],
                ]}
              />
              <span className="mt-1.5 block">Notion decides which pages Nocheh can see.</span>
            </>
          ) : status.reconnect ? (
            'Notion ended the sign-in. Connect again to keep using it.'
          ) : (
            'Notion opens in this tab. Pick the workspace and pages Nocheh may use, then press Allow.'
          )
        }
      >
        <div className="flex flex-wrap gap-2 sm:justify-end">
          <Action
            variant={status.connected ? 'outline' : 'default'}
            busy={busy === 'connect'}
            disabled={!!busy}
            onClick={() => void connect()}
          >
            <ExternalLink aria-hidden /> {status.connected ? 'Connect again' : 'Connect Notion'}
          </Action>
          {(status.connected || status.reconnect) && (
            <Action variant="ghost" busy={busy === 'disconnect'} disabled={!!busy} onClick={() => void disconnect()}>
              <Unplug aria-hidden /> Disconnect
            </Action>
          )}
        </div>
      </SettingRow>
      {!status.connected && (
        <div className="border-t px-4 py-4">
          <Details summary="On a Notion Business plan? Paste an MCP token instead">
            <form
              className="flex flex-wrap gap-2"
              onSubmit={event => {
                event.preventDefault();
                void saveToken();
              }}
            >
              <Input
                type="password"
                aria-label="Notion MCP token"
                autoComplete="off"
                placeholder="Token from Notion’s developer portal"
                value={token}
                maxLength={4096}
                className="min-w-0 flex-1 basis-64"
                onChange={event => setToken(event.target.value)}
              />
              <Action variant="outline" type="submit" busy={busy === 'token'} disabled={!token.trim() || !!busy}>
                Save token
              </Action>
            </form>
          </Details>
        </div>
      )}
    </Section>
  );
}
