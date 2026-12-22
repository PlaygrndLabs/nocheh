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
import {useState} from 'react';
import {Copy, KeyRound, Plug, Unplug} from 'lucide-react';
import {refreshResources, useResource} from '../../lib/resource';
import {useSettings} from '../../lib/settings';
import {ago} from '../../lib/system-format';
import {
  Badge,
  Button,
  Card,
  CardHeader,
  Facts,
  LoadError,
  LoadingRows,
  Notice,
  SettingRow,
  Switch,
} from '../../ui/core';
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

/** One project's GitLab state for the Connections table. */
export function ProjectGitlab({project}: {project: string}) {
  const status = useResource<CodeConnection>('/tasks/code?scope=' + encodeURIComponent(project));
  if (status.error && !status.data) return <span className="text-muted">Couldn’t check</span>;
  if (!status.data) return <span className="text-muted">…</span>;
  if (!status.data.connected) return <span className="text-muted">None</span>;
  return status.data.received_at ? (
    <Badge tone="good" dot>
      On
    </Badge>
  ) : (
    <Badge tone="warn" dot>
      Waiting for GitLab
    </Badge>
  );
}

function CopyRow({label, value}: {label: string; value: string}) {
  const feedback = useFeedback();
  return (
    <div className="flex items-center gap-2">
      <code
        className="min-w-0 flex-1 rounded-md bg-subtle px-2 py-1.5 font-mono text-[12px] break-all"
        aria-label={label}
      >
        {value}
      </code>
      <Button
        variant="secondary"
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

/** The card on a project's page: turn the connection on, copy the address and the secret, see the last call. */
export function GitlabConnection({project}: {project: {id: string; name: string}}) {
  const status = useResource<CodeConnection>('/tasks/code?scope=' + encodeURIComponent(project.id), 15000);
  const settings = useSettings();
  const feedback = useFeedback();
  const command = useCommand();
  // The secret, from the moment it is made until the page is left: Nocheh keeps only its fingerprint.
  const [secret, setSecret] = useState<string | null>(null);
  const id = 'gitlab-' + project.id;

  const turn = async (on: boolean) => {
    const saved = await command.run<CodeConnection>('/tasks/code', {project: project.id, on});
    if (!saved) return;
    setSecret(saved.secret ?? null);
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
      <Card>
        <LoadingRows rows={2} />
      </Card>
    );
  const data = status.data;
  const miniApp = settings.saved('NOCHEH_MINI_APP_URL') ?? '';
  const address = hookAddress(miniApp, project.id);
  return (
    <Card aria-labelledby={id}>
      <CardHeader
        id={id}
        title="GitLab for this project"
        description="GitLab tells Nocheh about each push and merge request. Nocheh reads the branch, who it is by and each commit’s first line together with the chat of the project’s groups, and updates the tasks that work is for. A task can also name its branches, and then shows their last push and merge request. Nocheh reads no code and never calls GitLab."
        action={
          !data.connected ? (
            <Badge dot>Off</Badge>
          ) : data.received_at ? (
            <Badge tone="good" dot>
              Connected
            </Badge>
          ) : (
            <Badge tone="warn" dot>
              Waiting for GitLab
            </Badge>
          )
        }
      />
      <div className="mt-3 border-t border-line">
        {command.error && (
          <div className="px-5 pt-4">
            <Notice tone="bad">{command.error}</Notice>
          </div>
        )}
        {!address && (
          <div className="px-5 pt-4">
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
              <Button
                variant="primary"
                busy={command.busy}
                disabled={command.busy || !address}
                onClick={() => void turn(true)}
              >
                <Plug aria-hidden /> Turn on
              </Button>
            </div>
          </SettingRow>
        ) : (
          <>
            <div className="space-y-3 px-5 py-4">
              {secret && (
                <Notice tone="info" title="Copy the secret now">
                  It is shown only this once. If you lose it, make a new one.
                </Notice>
              )}
              <ol className="list-decimal space-y-2.5 pl-5 text-[13px]">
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
                    <p className="text-muted">No address yet.</p>
                  )}
                </li>
                <li className="space-y-1.5">
                  <span>
                    Paste this as the <strong>Secret token</strong>:
                  </span>
                  {secret ? (
                    <CopyRow label="Secret" value={secret} />
                  ) : (
                    <p className="text-muted">Hidden. It was shown once, when it was made.</p>
                  )}
                </li>
                <li>
                  Tick <strong>Push events</strong> and <strong>Merge request events</strong>, keep SSL verification on,
                  and press <strong>Add webhook</strong>.
                </li>
                <li>
                  Press <strong>Test › Push events</strong> on GitLab. This card then says when the call came in.
                </li>
                <li>
                  Is the code in more than one GitLab project, such as an app and its library? Do the same in each one,
                  with this same address and secret.
                </li>
              </ol>
            </div>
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
                <Button variant="secondary" disabled={command.busy} onClick={() => void renew()}>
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
                  onChange={on => void tell('merge', on)}
                  label="Tell the group about merge requests"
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
                  onChange={on => void tell('push', on)}
                  label="Tell the group about pushes"
                  disabled={command.busy}
                />
              </div>
            </SettingRow>
          </>
        )}
      </div>
    </Card>
  );
}
