/**
 * Connections › GitHub app: Nocheh's own GitHub App and the repository copies that
 * background jobs approved in the private chat may read in their sealed box (ADR-0209, ADR-0210).
 * Each repository is the owner's own or linked to one project, whose groups may use it (ADR-0269).
 * Connect GitHub sends the owner to GitHub, which creates the app and then asks which repositories
 * it may read, and brings them back here. The app's key never comes back and never reaches a box.
 * A project's repositories show how the reads of their pull requests for its task lists stand (ADR-0450).
 * Every control acts at once. Copy has its own busy state, and Remove and Disconnect never wait
 * for a copy.
 */
import {useEffect, useRef, useState} from 'react';
import {Copy, ExternalLink, RefreshCw, Trash2, Unplug} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOptGroup, NativeSelectOption} from '@/components/ui/native-select';
import {apiPost, type ApiError} from '../../lib/api';
import {copyingRow, offersDisconnect, pullsLine, type PullReads} from '../../lib/github';
import {refreshResources, useResource} from '../../lib/resource';
import {ago, dateTime} from '../../lib/system-format';
import {Action, LinkButton} from '../../ui/action';
import {Details} from '../../ui/details';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Facts} from '../../ui/stat';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {errorWords} from '../memory/shared';

type Listed = {name: string; branch: string; private: boolean; size_kb: number};
type Copied = {
  repo: string;
  branch: string;
  commit: string;
  digest: string;
  bytes: number;
  need: number;
  files: number;
  previous_digest: string | null;
  copied_at: string;
  missing: boolean;
};
export type RepoLink = {repo: string; project_id: string; pulls?: PullReads | null};
type ProjectChoice = {id: string; name: string; state: string};
type GithubApp = {name: string; account: string; install_url: string; settings_url: string};
export type GithubStatus = {
  connected: boolean;
  app: GithubApp | null;
  connected_at: number | null;
  reconnect: boolean;
  listed: Listed[];
  listed_at: number | null;
  copies: Copied[] | null;
};

const failures: Record<string, string> = {
  github_app_refused: 'GitHub refused Nocheh’s app. It may have been deleted on GitHub. Connect GitHub again.',
  github_sign_in_expired: 'That GitHub sign-in took too long or was started elsewhere. Press Connect GitHub again.',
  invalid_github_sign_in: 'GitHub sent you back without what Nocheh needs. Press Connect GitHub again.',
  github_app_not_created: 'GitHub did not hand over the new app. Press Connect GitHub again.',
  invalid_github_redirect:
    'Open the dashboard on this computer (localhost) or at its https address, then connect GitHub.',
  invalid_github_organization: 'That is not a GitHub organization name.',
  github_rebuild_needed: 'Nocheh needs a rebuild of its images before it can use a GitHub app.',
  github_unavailable: 'Nocheh could not reach GitHub or its own store. Try again in a minute.',
  invalid_github_repo: 'Write it as owner/name.',
  github_repo_not_readable:
    'Nocheh’s GitHub app cannot read this repository. Add it with Choose repositories, or check the name.',
  github_repo_too_large:
    'This repository is too big for a job’s box. Its packed history and its files must fit in 256 MB, with at most 64 MB packed, 50,000 files, and about 64,000 files and folders together.',
  github_repo_limit: 'Nocheh keeps at most 10 copies. Remove one first.',
  github_copy_refused:
    'GitHub sent something Nocheh does not accept, or the history fails git’s strict check. Nothing was kept.',
  github_copy_cancelled:
    'This copy was removed, or its branch moved, while it was being made. Nothing was kept; copy it again.',
  github_not_connected: 'Connect GitHub first.',
  github_network_conflict: 'A Docker network named nocheh-repo-fetch exists that Nocheh did not make.',
  github_copy_unavailable: 'The sealed box image is missing; run ./bin/nocheh up.',
  github_connection_path_denied: 'The GitHub sign-in file is a link; Nocheh refuses it.',
  job_busy: 'GitHub is busy with another copy. Try again in a few minutes.',
  wait_for_active_jobs: 'Nocheh is backing up or restarting. Try again when it is done.',
};
const failureWords = (e: unknown) => failures[(e as ApiError)?.message ?? ''] ?? errorWords(e);

const connectHelp =
  'Nocheh makes its own GitHub app. GitHub asks you to create it, then which repositories it may read, and brings you back here. The app can only read code and pull requests, and its key stays with Nocheh.';
const reconnectHelp =
  'GitHub refused Nocheh’s app. It may have been deleted on GitHub, or this computer’s clock may be wrong. Nocheh tries it again every hour, and jobs keep the copies they have. Connect again to make a new app.';
const disconnectText =
  'Nocheh forgets its GitHub app and the app’s key, and deletes its copies on this computer. Cards still waiting for approval are withdrawn, jobs waiting to start are stopped, and running jobs lose their box within a minute. What jobs already read from a copy stays in their records, their history and backups; Disconnect does not erase it. Then delete the app on GitHub too.';
const removeText =
  'Cards still waiting for your approval are withdrawn and jobs waiting to start are stopped. Running jobs lose their box within a minute and go on without it. Copying it again later does not give it back to them. What jobs already read from it stays in their records, their history and backups; Remove does not erase it.';
const missingText =
  'Nocheh makes a new copy. Cards still waiting for the missing one are withdrawn, jobs waiting to start are stopped, and jobs that read it never get the new one.';

/** Every repository the app reads or keeps a copy of: its name by its lower-case name, as projects link it. */
export function repositoryNames(status: GithubStatus | null): Map<string, string> {
  const names = new Map<string, string>();
  for (const listed of status?.listed ?? []) names.set(listed.name.toLowerCase(), listed.name);
  for (const copy of status?.copies ?? []) names.set(copy.repo.toLowerCase(), copy.repo);
  return names;
}
/** The project that uses a repository, by name; an archived one says so. */
const projectLabel = (projects: ProjectChoice[], id: string) => {
  const project = projects.find(item => item.id === id);
  return project ? project.name + (project.state === 'active' ? '' : ', archived') : 'Another project';
};

/** A time github.py wrote, in epoch seconds. */
const isoOf = (value: number | null) => (value === null ? null : new Date(value * 1000).toISOString());
const megabytes = (bytes: number) => Math.max(1, Math.ceil(bytes / 1e6)).toLocaleString('en-US');

/** GitHub's form: it creates the app from Nocheh's manifest, then returns to /connect/github. */
function postToGithub(action: string, manifest: string) {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = action;
  const field = document.createElement('input');
  field.type = 'hidden';
  field.name = 'manifest';
  field.value = manifest;
  form.append(field);
  document.body.append(form);
  form.submit();
}

/**
 * GitHub sends the browser back to `/?connect=github…`: with a code once it created the app, which
 * is traded for the app and leads on to GitHub's page for picking repositories; then with the
 * installation, after which the list is read again. The address is cleaned, except when Nocheh was
 * busy or did not answer: the code still works then, and reloading the page finishes the sign-in.
 */
function useGithubReturn(onDone: (message: string, failed?: boolean) => void) {
  const handled = useRef(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (handled.current || params.get('connect') !== 'github') return;
    handled.current = true;
    const clean = () => window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    const code = params.get('code'),
      state = params.get('state'),
      setup = params.get('setup_action');
    if (code && state) {
      apiPost<{install_url: string}>('/connections/github/finish', {code, state}).then(
        ({install_url}) => {
          clean();
          window.location.assign(install_url);
        },
        e => {
          const error = e as ApiError;
          if (error?.message === 'wait_for_active_jobs' || error?.status === undefined) {
            onDone('Nocheh could not finish connecting GitHub yet. Reload this page in a minute to finish.', true);
            return;
          }
          clean();
          onDone(failureWords(e), true);
        },
      );
      return;
    }
    clean();
    if (setup === 'request') {
      onDone('GitHub asked the organization’s owners to approve Nocheh’s app. Refresh the list once they do.');
      return;
    }
    if (setup || params.get('installation_id')) {
      apiPost('/connections/github/list', {}).then(
        () => {
          onDone('GitHub is connected. Copy a repository below.');
          void refreshResources();
        },
        e => onDone(failureWords(e), true),
      );
      return;
    }
    onDone('GitHub sign-in did not finish. Press Connect GitHub again.', true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export function GithubConnection() {
  const status = useResource<GithubStatus>('/connections/github');
  const feedback = useFeedback();
  // A copy has its own busy state, so Remove and Disconnect stay usable while it runs.
  const [copying, setCopying] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [other, setOther] = useState('');
  const [organization, setOrganization] = useState('');
  // The app Disconnect forgot, so the card can point to where it is deleted on GitHub.
  const [forgotten, setForgotten] = useState<GithubApp | null>(null);
  useGithubReturn((message, failed) => (failed ? setProblem(message) : feedback.toast(message)));
  const links = useResource<{repos: RepoLink[]}>('/github-projects', 30000);
  const projects = useResource<{projects: ProjectChoice[]; next: string | null}>('/projects?after=', 30000);

  const act = async (name: string, work: () => Promise<void>) => {
    setBusy(name);
    setProblem(null);
    try {
      await work();
      return true;
    } catch (e) {
      setProblem(failureWords(e));
      return false;
    } finally {
      setBusy(current => (current === name ? null : current));
      await refreshResources().catch(() => {});
    }
  };
  const connect = () =>
    act('connect', async () => {
      const {action, manifest} = await apiPost<{action: string; manifest: string}>('/connections/github/start', {
        redirect: window.location.origin + '/connect/github',
        organization: organization.trim() || null,
      });
      postToGithub(action, manifest);
    });
  const copy = async (repo: string, missing = false) => {
    if (
      missing &&
      !(await feedback.confirm({title: 'Copy ' + repo + ' again?', body: missingText, confirm: 'Copy again'}))
    )
      return false;
    setCopying(repo);
    setProblem(null);
    try {
      const result = await apiPost<{state?: string}>('/connections/github/copy', {repo});
      feedback.toast(result?.state === 'current' ? repo + ' is already at its latest commit.' : repo + ' is copied.');
      return true;
    } catch (e) {
      setProblem(failureWords(e));
      return false;
    } finally {
      setCopying(null);
      await refreshResources().catch(() => {});
    }
  };
  const remove = async (repo: string) => {
    if (
      !(await feedback.confirm({
        title: 'Remove the copy of ' + repo + '?',
        body: removeText,
        confirm: 'Remove',
        danger: true,
      }))
    )
      return;
    await act('remove:' + repo, async () => {
      await apiPost('/connections/github/remove', {repo});
      feedback.toast('The copy of ' + repo + ' is removed.');
    });
  };
  const disconnect = async () => {
    if (
      !(await feedback.confirm({
        title: 'Disconnect GitHub?',
        body: disconnectText,
        confirm: 'Disconnect',
        danger: true,
      }))
    )
      return;
    // Kept first: Disconnect may forget the app and still fail afterwards. The notice shows only once the app is gone.
    setForgotten(status.data?.app ?? null);
    await act('disconnect', async () => {
      await apiPost('/connections/github/disconnect', {});
      feedback.toast('GitHub disconnected.');
    });
  };
  const refreshList = () =>
    act('list', async () => {
      await apiPost('/connections/github/list', {});
    });

  if (status.error && !status.data)
    return <LoadError what="the GitHub connection" onRetry={() => void refreshResources()} />;
  if (!status.data)
    return (
      <Section>
        <LoadingRows rows={3} />
      </Section>
    );
  const data = status.data;
  const copies = data.copies ?? [];
  const named = new Map<string, {name: string; listed?: Listed; copy?: Copied}>();
  for (const listed of data.listed) named.set(listed.name.toLowerCase(), {name: listed.name, listed});
  for (const copy of copies) {
    const key = copy.repo.toLowerCase();
    named.set(key, {...(named.get(key) ?? {name: copy.repo}), copy});
  }
  const linked = new Map((links.data?.repos ?? []).map(link => [link.repo, link.project_id]));
  const pullReads = new Map((links.data?.repos ?? []).map(link => [link.repo, link.pulls]));
  const everyProject = projects.data?.projects ?? [];
  const active = everyProject.filter(project => project.state === 'active');
  const link = (repo: string, project: string) =>
    act('link:' + repo, async () => {
      await apiPost('/github-projects', {repo, project: project || null});
      feedback.toast(
        project ? 'Linked to ' + (active.find(p => p.id === project)?.name ?? 'the project') : 'Yours only now',
      );
    });
  const rows = [...named.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  // A Copy of a name with no row yet shows its progress by the field it was typed in.
  const copyingName = copyingRow(
    copying,
    rows.map(row => row.name),
  );
  const copyingElsewhere = copying !== null && copyingName === null;
  const connectedAt = isoOf(data.connected_at);

  return (
    <Section aria-labelledby="github-title">
      <SectionHeader
        id="github-title"
        title="GitHub app"
        description="Nocheh’s own GitHub app. Each repository it reads is yours, used only in your private chat, or one project’s, used in that project’s groups too. Background jobs read a copy of a repository in their sealed box; no GitHub key ever goes there."
        action={
          data.reconnect ? (
            <StatusBadge tone="warn" dot>
              Connect again
            </StatusBadge>
          ) : data.connected ? (
            <StatusBadge tone="good" dot>
              Connected{data.app ? ' to ' + data.app.account : ''}
            </StatusBadge>
          ) : (
            <StatusBadge dot>Not connected</StatusBadge>
          )
        }
      />
      <div className="border-t">
        {problem && (
          <div className="px-4 pt-4">
            <Notice tone="bad">{problem}</Notice>
          </div>
        )}
        {forgotten && !data.app && (
          <div className="px-4 pt-4">
            <Notice tone="warn">
              Delete {forgotten.name} on GitHub too. Without its key it can do nothing, but it still has the
              repositories you gave it.{' '}
              <a className="underline" href={forgotten.settings_url} target="_blank" rel="noreferrer">
                Open it on GitHub
              </a>
            </Notice>
          </div>
        )}
        <SettingRow
          title="GitHub app"
          stack={!data.connected}
          description={
            data.connected && data.app ? (
              <>
                <Facts
                  rows={[
                    ['Account', data.app.account],
                    ['App', data.app.name],
                    ['Made', connectedAt ? dateTime(connectedAt) : ''],
                  ]}
                />
                <span className="mt-1.5 block">
                  Nocheh reads through this app. Choose which repositories it may read on GitHub.
                </span>
              </>
            ) : data.reconnect ? (
              reconnectHelp
            ) : (
              connectHelp
            )
          }
        >
          {data.connected && data.app ? (
            <div className="flex flex-wrap gap-2 sm:justify-end">
              <Button variant="outline" asChild>
                <a href={data.app.install_url}>
                  <ExternalLink aria-hidden /> Choose repositories
                </a>
              </Button>
              <Action variant="ghost" busy={busy === 'disconnect'} onClick={() => void disconnect()}>
                <Unplug aria-hidden /> Disconnect
              </Action>
            </div>
          ) : (
            <div className="grid gap-3">
              <div className="flex flex-wrap gap-2">
                <Action variant="outline" busy={busy === 'connect'} disabled={!!busy} onClick={() => void connect()}>
                  <ExternalLink aria-hidden /> Connect GitHub
                </Action>
                {data.reconnect && data.app && (
                  <Button variant="ghost" asChild>
                    <a href={data.app.settings_url} target="_blank" rel="noreferrer">
                      <ExternalLink aria-hidden /> Open {data.app.name} on GitHub
                    </a>
                  </Button>
                )}
                {offersDisconnect(data) && (
                  <Action variant="ghost" busy={busy === 'disconnect'} onClick={() => void disconnect()}>
                    <Unplug aria-hidden /> Disconnect
                  </Action>
                )}
              </div>
              <Details summary="Repositories in an organization you run">
                <label className="grid gap-1 text-sm text-muted-foreground">
                  GitHub makes the app for this organization instead of your own account. Leave it empty for your own
                  repositories.
                  <Input
                    aria-label="GitHub organization"
                    placeholder="organization-name"
                    autoComplete="off"
                    value={organization}
                    maxLength={39}
                    onChange={event => setOrganization(event.target.value)}
                  />
                </label>
              </Details>
            </div>
          )}
        </SettingRow>
        {/* Without the app there is nothing to list, unless copies or a failed read of them stayed. */}
        {(data.connected || rows.length > 0 || data.copies === null) && (
          <div className="border-t px-4 py-4">
            <h3 className="text-sm font-medium">Repositories</h3>
            {data.copies === null && (
              <Notice tone="warn" className="mt-3">
                Nocheh could not read its copies right now. Try again in a minute.
              </Notice>
            )}
            {!rows.length ? (
              data.connected && (
                <p className="mt-2 text-sm text-muted-foreground">
                  The app reads no repository yet. Choose repositories on GitHub, then refresh the list.
                </p>
              )
            ) : (
              <ul className="mt-2 divide-y" aria-label="Repositories">
                {rows.map(row => {
                  const saved = row.copy;
                  return (
                    <li key={row.name} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate font-medium">
                          {row.name}
                          {row.listed && (
                            <span className="ml-2 text-xs font-normal text-muted-foreground">
                              {row.listed.private ? 'Private' : 'Public'}
                            </span>
                          )}
                        </p>
                        <p className="text-sm text-muted-foreground">
                          {copyingName === row.name
                            ? 'Copying… this can take a few minutes'
                            : !saved
                              ? 'Not copied'
                              : saved.missing
                                ? 'The copy is missing on this computer'
                                : `${saved.branch} at ${saved.commit.slice(0, 7)}, copied ${ago(saved.copied_at)}, ${megabytes(saved.bytes)} MB, ${saved.files.toLocaleString('en-US')} files`}
                        </p>
                        {linked.has(row.name.toLowerCase()) && (
                          <PullsLine reads={pullReads.get(row.name.toLowerCase())} settings={data.app?.settings_url} />
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <NativeSelect
                          size="sm"
                          aria-label={'Who uses ' + row.name}
                          className="w-auto"
                          value={linked.get(row.name.toLowerCase()) ?? ''}
                          disabled={busy === 'link:' + row.name}
                          onChange={event => void link(row.name, event.target.value)}
                        >
                          <NativeSelectOption value="">You only</NativeSelectOption>
                          {active.map(project => (
                            <NativeSelectOption key={project.id} value={project.id}>
                              Project: {project.name}
                            </NativeSelectOption>
                          ))}
                          {(() => {
                            const id = linked.get(row.name.toLowerCase());
                            return id && !active.some(project => project.id === id) ? (
                              <NativeSelectOption value={id}>
                                Project: {projectLabel(everyProject, id)}
                              </NativeSelectOption>
                            ) : null;
                          })()}
                        </NativeSelect>
                        {data.connected && (
                          <Action
                            size="sm"
                            variant="outline"
                            busy={copyingName === row.name}
                            disabled={!!copying}
                            onClick={() => void copy(row.name, !!saved?.missing)}
                          >
                            <Copy aria-hidden /> {saved ? 'Copy again' : 'Copy'}
                          </Action>
                        )}
                        {saved && (
                          <Action
                            size="sm"
                            variant="ghost"
                            busy={busy === 'remove:' + row.name}
                            onClick={() => void remove(row.name)}
                          >
                            <Trash2 aria-hidden /> Remove
                          </Action>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {data.connected && (
              <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
                <Action variant="ghost" busy={busy === 'list'} onClick={() => void refreshList()}>
                  <RefreshCw aria-hidden /> Refresh list
                </Action>
                <form
                  className="flex min-w-0 flex-1 basis-64 flex-wrap justify-end gap-2"
                  onSubmit={event => {
                    event.preventDefault();
                    void copy(other.trim()).then(copied => copied && setOther(''));
                  }}
                >
                  <Input
                    aria-label="Repository to copy"
                    placeholder="owner/name"
                    autoComplete="off"
                    value={other}
                    maxLength={140}
                    className="min-w-0 flex-1 basis-48"
                    onChange={event => setOther(event.target.value)}
                  />
                  <Action type="submit" variant="outline" busy={copyingElsewhere} disabled={!other.trim() || !!copying}>
                    Copy
                  </Action>
                </form>
                {copyingElsewhere && (
                  <p className="basis-full text-right text-sm text-muted-foreground">
                    Copying… this can take a few minutes
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Section>
  );
}

/** How the reads of a linked repository's pull requests stand (ADR-0450); a refusal links to the app on GitHub. */
function PullsLine({reads, settings}: {reads: PullReads | null | undefined; settings: string | undefined}) {
  const line = pullsLine(reads, ago);
  return (
    <p className={'text-sm ' + (line.problem ? 'text-warning' : 'text-muted-foreground')}>
      {line.text}
      {reads?.problem === 'github_pulls_not_allowed' && settings && (
        <>
          {' '}
          <a className="underline" href={settings + '/permissions'} target="_blank" rel="noreferrer">
            Open the app’s permissions
          </a>
        </>
      )}
    </p>
  );
}

/** A project's GitHub repositories (ADR-0269): linked by name, used in its groups' code jobs and lookups. Each change
 *  saves at once. */
export function ProjectGithub({project}: {project: {id: string; name: string}}) {
  const status = useResource<GithubStatus>('/connections/github');
  const links = useResource<{repos: RepoLink[]}>('/github-projects', 30000);
  const projects = useResource<{projects: ProjectChoice[]; next: string | null}>('/projects?after=', 30000);
  const feedback = useFeedback();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const save = async (repo: string, linked: boolean) => {
    setBusy(repo);
    setProblem(null);
    try {
      await apiPost('/github-projects', {repo, project: linked ? project.id : null});
      feedback.toast(linked ? repo + ' is linked to this project' : repo + ' is yours only now');
      setChoice('');
    } catch (e) {
      setProblem(failureWords(e));
    } finally {
      setBusy(null);
      await refreshResources().catch(() => {});
    }
  };
  if ((status.error && !status.data) || (links.error && !links.data))
    return <LoadError what="this project’s GitHub" onRetry={() => void refreshResources()} />;
  if (!status.data || !links.data)
    return (
      <Section>
        <LoadingRows rows={2} />
      </Section>
    );
  const data = status.data;
  const mine = links.data.repos.filter(link => link.project_id === project.id);
  const users = new Map(links.data.repos.map(link => [link.repo, link.project_id]));
  const names = repositoryNames(data);
  const others = [...names.entries()]
    .filter(([key]) => users.get(key) !== project.id)
    .sort((a, b) => a[0].localeCompare(b[0]));
  const free = others.filter(([key]) => !users.has(key));
  const taken = others.filter(([key]) => users.has(key));
  const holder = (repo: string) => projectLabel(projects.data?.projects ?? [], users.get(repo.toLowerCase())!);
  const link = async (repo: string) => {
    if (
      users.has(repo.toLowerCase()) &&
      !(await feedback.confirm({
        title: `Move ${repo} to ${project.name}?`,
        body: `${holder(repo)} uses it now and loses it: a repository belongs to one project. Code jobs still waiting to start there with it are withdrawn.`,
        confirm: 'Move it here',
      }))
    )
      return;
    await save(repo, true);
  };
  return (
    <Section>
      {problem && (
        <div className="px-4 pt-4">
          <Notice tone="bad">{problem}</Notice>
        </div>
      )}
      {!data.connected && (
        <SettingRow
          title="GitHub app"
          description={
            data.reconnect
              ? 'GitHub refused Nocheh’s app. Connect GitHub again to read these repositories.'
              : 'Nocheh reads repositories through its own GitHub app. Connect it once, for every project.'
          }
        >
          <div className="flex sm:justify-end">
            <LinkButton size="default" variant="default" href="#connections?view=github">
              Connect GitHub
            </LinkButton>
          </div>
        </SettingRow>
      )}
      {(data.connected || mine.length > 0) && (
        <div className="grid gap-3 border-t px-4 py-4 first:border-t-0">
          {mine.length ? (
            <ul className="divide-y" aria-label="This project’s repositories">
              {mine.map(({repo, pulls}) => (
                <li key={repo} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{names.get(repo) ?? repo}</p>
                    <PullsLine reads={pulls} settings={data.app?.settings_url} />
                  </div>
                  <Action size="sm" variant="ghost" busy={busy === repo} onClick={() => void save(repo, false)}>
                    <Unplug aria-hidden /> Unlink
                  </Action>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No repository is linked to this project yet.</p>
          )}
          {!free.length && taken.length > 0 && (
            <p className="text-sm text-muted-foreground">
              Every other repository belongs to another project. Linking one moves it here.
            </p>
          )}
          {others.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                size="sm"
                aria-label="Repository to link"
                className="w-auto max-w-full"
                value={choice}
                onChange={event => setChoice(event.target.value)}
              >
                <NativeSelectOption value="">Choose a repository</NativeSelectOption>
                {free.map(([key, name]) => (
                  <NativeSelectOption key={key} value={name}>
                    {name}
                  </NativeSelectOption>
                ))}
                {taken.length > 0 && (
                  <NativeSelectOptGroup label="Used by another project">
                    {taken.map(([key, name]) => (
                      <NativeSelectOption key={key} value={name}>
                        {name} (now: {holder(name)})
                      </NativeSelectOption>
                    ))}
                  </NativeSelectOptGroup>
                )}
              </NativeSelect>
              <Action
                size="sm"
                variant="outline"
                disabled={!choice}
                busy={!!choice && busy === choice}
                onClick={() => void link(choice)}
              >
                Link
              </Action>
            </div>
          ) : (
            data.connected && (
              <p className="text-sm text-muted-foreground">
                The app reads no {names.size ? 'other ' : ''}repository. Add one on GitHub with{' '}
                <a className="underline" href={data.app?.install_url}>
                  Choose repositories
                </a>
                , then refresh the list in{' '}
                <a className="underline" href="#connections?view=github">
                  Connections › GitHub app
                </a>
                .
              </p>
            )
          )}
        </div>
      )}
    </Section>
  );
}
