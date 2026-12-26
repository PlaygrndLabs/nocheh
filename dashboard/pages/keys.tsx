/**
 * Keys (ADR-0307): each person's keys, the owner first and then each member, on or paused, with how many are open and
 * when one was last used, by the names the Members page shows; and "Stop everything now", which ends every key and everything waiting on one, then gives the
 * agent a new login. A member's pause stays on the Members page, which their name opens.
 */
import {useEffect, useState, useSyncExternalStore} from 'react';
import {KeyRound, OctagonX} from 'lucide-react';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import type {KeyList, KeyPerson, KeyStopCounts, KeyStopResult} from '../../src/key-wire';
import {apiGet, apiPost, type ApiError} from '../lib/api';
import {refreshResources, useResource} from '../lib/resource';
import {followJob, type ApplyJob, type ApplyOutcome} from '../lib/settings';
import {ago, dateTime} from '../lib/system-format';
import {Action} from '../ui/action';
import {Section} from '../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../ui/states';
import {Dot} from '../ui/status';
import {useFeedback} from '../ui/overlay';
import {Page, Tabs} from '../ui/page';
import {useView} from '../lib/navigation';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {SavedSecrets} from './keys/secrets';
import {elapsed} from '../ui/save-bar';
import {personName} from './members/model';
import {memberHref, useKnownPeople, useMembers} from './members/hooks';

/** What a person shows by: "You" for the owner, and for a member the name the Members page shows. */
function useKeyNames() {
  const members = useMembers();
  const known = useKnownPeople();
  return {
    settled: !!members.data || !!members.error,
    name: (person: KeyPerson): string =>
      person.person === 'owner'
        ? 'You'
        : personName(
            members.data?.members.find(member => member.id === person.person) ?? {...person, telegram_id: null},
            known,
          ),
  };
}

const plural = (count: number, one: string, many = one + 's') =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** "Last stopped 5 min ago: 3 keys, 1 card, 2 runs ended." Keys always show; other parts only when some ended. */
export function lastStopLine(stopped: {at: string} & KeyStopCounts): string {
  const parts = [
    plural(stopped.keys, 'key'),
    stopped.cards && plural(stopped.cards, 'card'),
    stopped.follow_ups && plural(stopped.follow_ups, 'follow-up'),
    stopped.jobs && plural(stopped.jobs, 'job'),
    stopped.runs && plural(stopped.runs, 'run'),
  ].filter(Boolean);
  return `Last stopped ${ago(stopped.at)}: ${parts.join(', ')} ended.`;
}

function People({list, loading}: {list: KeyList | null; loading: boolean}) {
  const names = useKeyNames();
  const people = names.settled ? (list?.people ?? []) : [];
  return (
    <Section>
      {(loading || (list && !names.settled)) && <LoadingRows rows={2} />}
      {list && !list.people.length && <EmptyState icon={KeyRound} title="No one has keys yet" />}
      {people.length > 0 && (
        <Table stack aria-label="People and their keys">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Person</TableHead>
              <TableHead scope="col">State</TableHead>
              <TableHead scope="col">Open keys</TableHead>
              <TableHead scope="col">Last used</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {people.map(person => {
              const name = names.name(person);
              return (
                <TableRow key={person.person}>
                  <TableCell className="max-w-0 sm:w-[35%] stacked:w-full stacked:max-w-none">
                    {person.person === 'owner' ? (
                      <span className="block truncate font-medium">{name}</span>
                    ) : (
                      <a
                        href={memberHref(person.person)}
                        className="block truncate font-medium hover:underline"
                        dir="auto"
                      >
                        {name}
                      </a>
                    )}
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5">
                      <Dot tone={person.state === 'paused' ? 'warn' : 'good'} />
                      {person.state === 'paused' ? 'Paused' : 'On'}
                    </span>
                  </TableCell>
                  <TableCell className="tabular text-sm whitespace-nowrap">
                    {person.open.toLocaleString()}
                    <span className="sm:hidden"> open</span>
                  </TableCell>
                  <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                    {person.last_use ? (
                      <time dateTime={person.last_use} title={dateTime(person.last_use)}>
                        <span className="sm:hidden">Used </span>
                        {ago(person.last_use)}
                      </time>
                    ) : (
                      'Not in 30 days'
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

type Progress = {step: 'stopping' | 'login'; job?: string; started: number};

/** What a finished new login says: nothing when it worked, else a plain line. */
function loginProblem({job, ended}: ApplyOutcome): string | null {
  if (ended === 'finished' && job.state === 'complete') {
    if (job.result?.status === 'settings_pending_apply')
      return 'Keys were ended, but saved settings are waiting to be applied, so the agent login didn’t change. Apply or discard them in Settings, then stop again.';
    if (job.result?.keys_closed === false)
      return 'The agent has a new login, but ending the keys again after the restart didn’t go through. Stop again to be sure.';
    return null;
  }
  if (ended === 'finished' && job.result?.status === 'apply_failed' && job.result?.rolled_back)
    return 'Keys were ended, but the services didn’t start with the new login, so the old login is back. Try again.';
  return 'Keys were ended, but the new login didn’t finish. Check System, then try again.';
}

/** A new agent login still running, for example after a reload or a lost answer; null when there is none. */
async function runningLogin(): Promise<ApplyJob | null> {
  try {
    const jobs = await apiGet<(ApplyJob & {kind?: string})[]>('/jobs');
    return jobs.find(job => job.kind === 'settings.agent_login' && ['running', 'queued'].includes(job.state)) ?? null;
  } catch {
    return null;
  }
}

// The stop in progress and how the last one ended, kept outside the page so leaving Keys and coming back still shows it.
type StopState = {progress: Progress | null; problem: string};
let stopState: StopState = {progress: null, problem: ''};
const stopListeners = new Set<() => void>();
function setStop(next: Partial<StopState>) {
  stopState = {...stopState, ...next};
  for (const listener of stopListeners) listener();
}
function subscribeStop(listener: () => void) {
  stopListeners.add(listener);
  return () => void stopListeners.delete(listener);
}
// The login being followed, so it is followed once however often the page mounts or Stop is pressed.
let followingLogin: string | null = null;

/** Follows a new login to its end and says how it went. */
async function followLogin(job: ApplyJob, toast: (text: string) => void) {
  if (followingLogin === job.id) return;
  followingLogin = job.id;
  try {
    const started = Date.parse(job.created_at ?? '') || Date.now();
    setStop({problem: '', progress: {step: 'login', job: job.step, started}});
    const outcome = await followJob(job, started, step => setStop({progress: {step: 'login', job: step, started}}));
    const failed = loginProblem(outcome);
    if (failed) setStop({problem: failed});
    else toast('Everything stopped. The agent has a new login.');
  } finally {
    followingLogin = null;
    setStop({progress: null});
    void refreshResources();
  }
}

/** Ends every key, then starts the new agent login and follows it. */
async function stopEverything(toast: (text: string) => void) {
  if (stopState.progress) return;
  setStop({problem: '', progress: {step: 'stopping', started: Date.now()}});
  let job: ApplyJob | null = null;
  try {
    try {
      await apiPost<KeyStopResult>('/keys/stop', {operation_id: crypto.randomUUID()});
    } catch {
      setStop({problem: 'Stopping didn’t go through. Try again.'});
      return;
    }
    try {
      job = await apiPost<ApplyJob>('/keys/agent-login', {});
    } catch (error) {
      // The login may have started although its answer was lost, or another tab may have started one.
      job = await runningLogin();
      if (!job) {
        const code = (error as ApiError).message;
        setStop({
          problem:
            code === 'wait_for_active_jobs' || code === 'job_busy'
              ? 'Keys were ended, but another task, such as a backup, is running. Try again when it finishes.'
              : 'Keys were ended, but the new login didn’t start. Check System, then try again.',
        });
      }
    }
  } finally {
    if (!job) {
      setStop({progress: null});
      void refreshResources();
    }
  }
  if (job) {
    // A login another press or tab already follows shows here through the shared state.
    if (followingLogin !== job.id) await followLogin(job, toast);
  }
}

function StopEverything({stopped}: {stopped: KeyList['stopped']}) {
  const {confirm, toast} = useFeedback();
  const {progress, problem} = useSyncExternalStore(subscribeStop, () => stopState);
  const [, tick] = useState(0);
  // The elapsed time counts up while the services restart, so the page visibly keeps working.
  useEffect(() => {
    if (progress?.step !== 'login') return;
    const timer = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [progress?.step]);
  // A login started before a reload keeps showing until it ends.
  useEffect(() => {
    let live = true;
    void runningLogin().then(job => {
      if (live && job && followingLogin !== job.id) void followLogin(job, toast);
    });
    return () => {
      live = false;
    };
  }, [toast]);

  const stop = async () => {
    const ok = await confirm({
      title: 'Stop everything now?',
      body: 'Every key ends, and waiting cards, follow-ups, jobs and runs are cancelled. The agent then gets a new login, and services restart for about a minute.',
      confirm: 'Stop everything',
      danger: true,
    });
    if (ok) await stopEverything(toast);
  };

  const busy = progress !== null;
  const line =
    progress?.step === 'stopping'
      ? 'Ending keys…'
      : progress?.job === 'rolling_back'
        ? `Going back to the old login… ${elapsed(progress.started)}`
        : progress?.job === 'closing_keys'
          ? 'Ending keys made during the restart…'
          : progress
            ? `Restarting services… ${elapsed(progress.started)}`
            : '';
  return (
    <Section className="border-destructive/40 px-4 py-4">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-80">
          <h2 className="text-sm font-semibold">Stop everything now</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Ends every key in use, cancels waiting approval cards, follow-ups, jobs and runs, then gives the agent a new
            login. Services restart for about a minute; new messages work again after that.
          </p>
        </div>
        <Action variant="destructive" busy={busy} disabled={busy} onClick={() => void stop()}>
          <OctagonX aria-hidden /> Stop everything now
        </Action>
      </div>
      {line && (
        <p role="status" className="tabular mt-3 text-sm text-muted-foreground">
          {line}
        </p>
      )}
      {problem && !busy && (
        <Notice tone="bad" className="mt-3">
          {problem}
        </Notice>
      )}
      {stopped && (
        <p className="mt-3 text-xs text-muted-foreground" data-testid="keys-last-stop">
          <span title={dateTime(stopped.at)}>{lastStopLine(stopped)}</span>
        </p>
      )}
    </Section>
  );
}

const views = tabIds('keys');

function AccessKeys() {
  const list = useResource<KeyList>('/keys', 30000);
  return (
    <>
      {list.error && !list.data && <LoadError what="keys" onRetry={() => void refreshResources()} />}
      <People list={list.data} loading={!list.data && !list.error} />
      <StopEverything stopped={list.data?.stopped ?? null} />
    </>
  );
}

/** Access keys, and Saved secrets (ADR-0526): the passwords and keys Nocheh keeps and where each may be used. */
export default function KeysPage() {
  const [view, setView] = useView(views);
  return (
    <Page
      title="Keys"
      description={
        view === 'keys'
          ? 'Each reply or run gets its own key, which ends when it is done. Pausing a member, on their own page, ends their keys.'
          : undefined
      }
      tabs={
        <Tabs
          label="Keys sections"
          value={view}
          onChange={setView}
          tabs={views.map(id => ({id, label: pageTabs.keys[id]}))}
        />
      }
    >
      {view === 'keys' ? <AccessKeys /> : <SavedSecrets />}
    </Page>
  );
}
