/**
 * A project's GitLab repositories (ADR-0400): GitLab calls Nocheh when something is pushed or a merge request changes,
 * so the project's tasks show the last push and the merge request of the branches they name, and move by themselves
 * (ADR-0458). The owner turns it on here, then pastes one address and one secret into the webhook settings of each
 * GitLab project that holds the project's code. The secret is shown once. Nocheh keeps no key of GitLab's and never
 * calls it.
 *
 * Two switches, both off until the owner turns one on, let Nocheh post a short message in a task's group or topic when
 * a merge request of one of its branches changes, or on each push (ADR-0401).
 */
import {Copy, KeyRound, Plug, Unplug} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {refreshResources, useResource} from '../../lib/resource';
import {useSettings} from '../../lib/settings';
import {ago} from '../../lib/system-format';
import {Action} from '../../ui/action';
import {Details} from '../../ui/details';
import {Section} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Facts} from '../../ui/stat';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {useCommand, when} from '../memory/shared';

export type CodeConnection = {
  connected: boolean;
  connected_at: string | null;
  received_at: string | null;
  /** The GitLab projects that called, the latest first. */
  repos: {name: string; at: string}[];
  /** What the project's groups are told about (ADR-0401); both off until the owner turns one on. */
  notices: {push: boolean; merge: boolean};
  secret?: string;
};

/** Where GitLab calls for a project: the mini app's public address, then a fixed path and the project's id. */
export function hookAddress(miniApp: string, project: string): string | null {
  try {
    const url = new URL(miniApp);
    if (url.protocol !== 'https:') return null;
    return url.origin + url.pathname.replace(/\/+$/, '') + '/hooks/gitlab/' + project;
  } catch {
    return null;
  }
}

function CopyRow({label, value}: {label: string; value: string}) {
  const feedback = useFeedback();
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all" aria-label={label}>
        {value}
      </code>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          void navigator.clipboard.writeText(value).then(
            () => feedback.toast(label + ' copied.'),
            () => feedback.toast('Couldn’t copy. Select the text and copy it.'),
          )
        }
      >
        <Copy aria-hidden /> Copy<span className="sr-only"> {label.toLowerCase()}</span>
      </Button>
    </div>
  );
}

/**
 * Turn the connection on, copy the address and the secret, see the last call. `secret` is the one made since the page
 * was opened, kept by the page so that closing the panel does not lose it: Nocheh keeps only its fingerprint.
 */
export function GitlabConnection({
  project,
  secret,
  onSecret,
}: {
  project: {id: string; name: string};
  secret: string | null;
  onSecret: (secret: string | null) => void;
}) {
  const status = useResource<CodeConnection>('/tasks/code?scope=' + encodeURIComponent(project.id), 15000);
  const settings = useSettings();
  const feedback = useFeedback();
  const command = useCommand();

  const turn = async (on: boolean) => {
    const saved = await command.run<CodeConnection>('/tasks/code', {project: project.id, on});
    if (!saved) return;
    onSecret(saved.secret ?? null);
    feedback.toast(on ? 'New secret made. Paste it into GitLab now.' : 'GitLab disconnected.');
  };
  const tell = async (kind: 'push' | 'merge', on: boolean) => {
    if (await command.run<CodeConnection>('/tasks/code', {project: project.id, notices: {[kind]: on}}))
      feedback.toast('Saved.');
  };
  const disconnect = async () => {
    if (
      await feedback.confirm({
        title: 'Disconnect GitLab?',
        body: 'Nocheh forgets the secret and what the repositories said, and refuses GitLab’s calls for this project. Tasks stay as they are and keep the branch names people gave them. Remove the webhook on GitLab too.',
        confirm: 'Disconnect',
        danger: true,
      })
    )
      await turn(false);
  };
  const renew = async () => {
    if (
      await feedback.confirm({
        title: 'Make a new secret?',
        body: 'The secret in GitLab stops working at once. Paste the new one into each webhook on GitLab to keep receiving its calls.',
        confirm: 'Make a new secret',
      })
    )
      await turn(true);
  };

  if (status.error && !status.data)
    return <LoadError what="this project’s GitLab" onRetry={() => void refreshResources()} />;
  if (!status.data)
    return (
      <Section>
        <LoadingRows rows={2} />
      </Section>
    );
  const data = status.data;
  const miniApp = settings.saved('NOCHEH_MINI_APP_URL') ?? '';
  const address = hookAddress(miniApp, project.id);
  // The steps lead until GitLab has called, and again while a new secret waits to be pasted; then they are out of the way.
  const settingUp = !data.received_at || !!secret;
  const steps = (
    <ol className="list-decimal space-y-2.5 pl-4 text-sm">
      <li>
        On GitLab, open the project, then <strong>Settings › Webhooks › Add new webhook</strong>.
      </li>
      <li className="space-y-1.5">
        <span>
          Paste this as the <strong>URL</strong>:
        </span>
        {address ? (
          <CopyRow label="Webhook address" value={address} />
        ) : (
          <p className="text-muted-foreground">No address yet.</p>
        )}
      </li>
      <li className="space-y-1.5">
        <span>
          Paste this as the <strong>Secret token</strong>:
        </span>
        {secret ? (
          <CopyRow label="Secret" value={secret} />
        ) : (
          <p className="text-muted-foreground">Hidden. It was shown once, when it was made.</p>
        )}
      </li>
      <li>
        Tick <strong>Push events</strong> and <strong>Merge request events</strong>, keep SSL verification on, and press{' '}
        <strong>Add webhook</strong>.
      </li>
      <li>
        Press <strong>Test › Push events</strong> on GitLab. This panel then says when the call came in.
      </li>
      <li>
        Is the code in more than one GitLab project, such as an app and its library? Do the same in each one, with this
        same address and secret.
      </li>
    </ol>
  );
  return (
    <Section>
      {command.error && (
        <div className="px-4 pt-4">
          <Notice tone="bad">{command.error}</Notice>
        </div>
      )}
      {!address && (
        <div className="p-4">
          <Notice tone="warn">
            GitLab reaches Nocheh on the mini app’s public address, and none is saved yet. Set it in{' '}
            <a className="underline" href="#settings?view=telegram&tab=miniapp">
              Settings › Telegram › Mini app
            </a>{' '}
            first.
          </Notice>
        </div>
      )}
      {!data.connected ? (
        <SettingRow
          title="Webhook"
          description="Turning it on makes an address and a secret for this project. You paste both into the webhook settings of each GitLab project that holds its code."
        >
          <div className="flex sm:justify-end">
            <Action busy={command.busy} disabled={command.busy || !address} onClick={() => void turn(true)}>
              <Plug aria-hidden /> Turn on
            </Action>
          </div>
        </SettingRow>
      ) : (
        <>
          {settingUp && (
            <div className="space-y-3 px-4 py-4">
              {secret && (
                <Notice tone="info" title="Copy the secret now">
                  It is shown only this once. If you lose it, make a new one.
                </Notice>
              )}
              {steps}
            </div>
          )}
          <SettingRow
            title="Connection"
            description={
              <Facts
                rows={[
                  ['Turned on', data.connected_at ? when(data.connected_at) : ''],
                  ['Last call from GitLab', data.received_at ? ago(data.received_at) : 'None yet'],
                  ['GitLab projects heard from', data.repos.map(repo => `${repo.name} (${ago(repo.at)})`).join(', ')],
                ]}
              />
            }
          >
            <div className="flex flex-wrap gap-2 sm:justify-end">
              <Button variant="outline" disabled={command.busy} onClick={() => void renew()}>
                <KeyRound aria-hidden /> New secret
              </Button>
              <Button variant="ghost" disabled={command.busy} onClick={() => void disconnect()}>
                <Unplug aria-hidden /> Disconnect
              </Button>
            </div>
          </SettingRow>
          <SettingRow
            title="Tell the group about merge requests"
            description={
              (data.notices.merge ? 'On. ' : 'Off. ') +
              'When a merge request of a branch is opened, merged or closed, Nocheh posts one short message in the group or topic of the task that names the branch. A branch no task names tells nobody.'
            }
          >
            <div className="flex sm:justify-end">
              <Switch
                checked={data.notices.merge}
                onCheckedChange={on => void tell('merge', on)}
                aria-label="Tell the group about merge requests"
                disabled={command.busy}
              />
            </div>
          </SettingRow>
          <SettingRow
            title="Tell the group about pushes"
            description={
              (data.notices.push ? 'On. ' : 'Off. ') +
              'The same for each push to a branch a task names. Pushes come often, so this is one message per push.'
            }
          >
            <div className="flex sm:justify-end">
              <Switch
                checked={data.notices.push}
                onCheckedChange={on => void tell('push', on)}
                aria-label="Tell the group about pushes"
                disabled={command.busy}
              />
            </div>
          </SettingRow>
          {!settingUp && (
            <div className="border-t px-4 py-3.5">
              <Details summary="Add it to a GitLab project">{steps}</Details>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
