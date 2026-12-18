/**
 * The Telegram Mini App: Tasks, Inbox, Schedules and More on the owner's phone, inside Telegram. It opens on Tasks,
 * laid out for a phone (dashboard/mini); More holds Health, the backlog, the archive and trash, the look and sign-out. It uses the
 * same owner API as the dashboard; Settings and the rest of System stay on the dashboard at home. Each phone signs in
 * once with the owner's Nocheh password, the same as the dashboard's.
 *
 * Board lists the tracked topics of each project with their stage (ADR-0393).
 */
import * as React from 'react';
import {createRoot} from 'react-dom/client';
import {
  Activity,
  Archive,
  ArrowLeft,
  CalendarClock,
  ChevronRight,
  Inbox as InboxIcon,
  ListChecks,
  LockKeyhole,
  LogOut,
  Monitor,
  MoreHorizontal,
  SquareKanban,
} from 'lucide-react';
import {useHash, useParam} from './lib/navigation';
import {useInboxCount} from './lib/inbox';
import {apiPost, authedFetch} from './lib/api';
import {refreshResources, useResource} from './lib/resource';
import {issues, workCounts} from './lib/system-health';
import {setParams} from './lib/routes';
import {decisionLabels, type DecisionKind} from './lib/supervision';
import {applyLook, lookNames, looks, toLook, type Look} from './lib/look';
import {cn} from './lib/utils';
import {readBoardStart} from '../src/board-link';
import {
  Badge,
  Button,
  Card,
  CardBody,
  Dot,
  Field,
  Input,
  LoadError,
  LoadingRows,
  Notice,
  Segmented,
  Skeleton,
} from './ui/core';
import {FeedbackProvider, useFeedback} from './ui/overlay';
import {Page} from './ui/page';
import {ActionDrawer, DecisionDrawer} from './pages/inbox/drawers';
import {Waiting} from './pages/inbox/waiting';
import {PhoneBoard} from './mini/board';
import {PhoneTasks} from './mini/tasks';
import Schedules from './pages/schedules';
import {LogoMark} from './ui/logo';

/** Health is a page of More: its address stays `#problems`, which a problem notice's Open button asks for. */
type MiniPage = 'tasks' | 'board' | 'inbox' | 'schedules' | 'more' | 'problems';
const tabs: {id: MiniPage; title: string; Icon: React.ComponentType<{className?: string}>}[] = [
  {id: 'tasks', title: 'Tasks', Icon: ListChecks},
  {id: 'board', title: 'Board', Icon: SquareKanban},
  {id: 'inbox', title: 'Inbox', Icon: InboxIcon},
  {id: 'schedules', title: 'Schedules', Icon: CalendarClock},
  {id: 'more', title: 'More', Icon: MoreHorizontal},
];

/** The address Telegram opened this page with, kept only to hand a launch that is not the owner's on (ADR-0403). */
let launchAddress = '';
const HANDED_KEY = 'nocheh.mini-handed';
/**
 * This page is the owner's. When Telegram opens it for someone else, as a group's "Open board" button does when the
 * bot's main Mini App is this address, the launch Telegram just gave is handed to the members' page, one folder down,
 * which checks it itself: a member gets their app, anyone else its closed page. Each launch is handed on once, so two
 * pages that disagree about who the owner is can never pass it back and forth. This page keeps none of it.
 */
function openMembersPage(): boolean {
  if (!launchAddress) return false;
  try {
    if (sessionStorage.getItem(HANDED_KEY) === launchAddress) return false;
    sessionStorage.setItem(HANDED_KEY, launchAddress);
    sessionStorage.removeItem('nocheh.telegram-launch');
  } catch {
    return false;
  }
  location.replace(new URL('m/', location.href).pathname + '#' + launchAddress);
  return true;
}

/**
 * Telegram hands the signed launch data to the page in the address. Keep it
 * for this visit only, then leave the address to the mini app's own pages.
 */
function launchData(): string {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  const fresh = params.get('tgWebAppData');
  if (fresh) launchAddress = location.hash.replace(/^#/, '');
  try {
    if (fresh) sessionStorage.setItem('nocheh.telegram-launch', fresh);
    const theme = JSON.parse(params.get('tgWebAppThemeParams') || 'null');
    if (theme?.bg_color) sessionStorage.setItem('nocheh.telegram-theme', theme.bg_color);
  } catch {}
  // A group's "Open board" button (ADR-0398) asks for one project's board or tasks; Telegram signs what it asks into
  // the launch, and the members' page hands that launch on when the owner pressed it.
  const board = fresh ? readBoardStart(new URLSearchParams(fresh).get('start_param')) : null;
  // A problem notice's Open button asks for the Health page.
  const start =
    new URLSearchParams(location.search).get('page') === 'problems'
      ? '#problems'
      : board
        ? `#${board.tab}?list=${board.project}`
        : '#tasks';
  if (fresh) history.replaceState(null, '', location.pathname + start);
  try {
    return fresh || sessionStorage.getItem('nocheh.telegram-launch') || '';
  } catch {
    return fresh || '';
  }
}

const telegramWeb = ['https://web.telegram.org', 'https://webk.telegram.org', 'https://webz.telegram.org'];
/** Tells Telegram something: that the page is ready, to take the full height, or which colours to draw around it. */
function telegramEvent(type: string, data: Record<string, string> = {}) {
  try {
    const proxy = (window as any).TelegramWebviewProxy;
    if (proxy?.postEvent) proxy.postEvent(type, JSON.stringify(data));
    else if (window.parent !== window) {
      const web = telegramWeb.find(origin => document.referrer.startsWith(origin + '/')) ?? 'https://web.telegram.org';
      window.parent.postMessage(JSON.stringify({eventType: type, eventData: data}), web);
    }
  } catch {}
}

const LOOK_KEY = 'nocheh.mini-look';
/** The look chosen on this phone: light until the owner picks dark or Telegram's own. */
function savedLook(): Look {
  try {
    return toLook(localStorage.getItem(LOOK_KEY));
  } catch {
    return 'light';
  }
}
function showLook(look: Look) {
  let background: string | null = null;
  try {
    background = sessionStorage.getItem('nocheh.telegram-theme');
  } catch {}
  applyLook(look, background, telegramEvent);
}

const SESSION_KEY = 'nocheh.mini-session';
type LockState = 'checking' | 'signed_in' | 'signed_out' | 'no_password' | 'unavailable' | 'not_owner';

/** Keeps this phone's mini app sign-in, so the password is asked once per phone. */
function rememberSession(token: string | null) {
  window.__NOCHEH_MINI_SESSION__ = token ?? undefined;
  try {
    if (token) localStorage.setItem(SESSION_KEY, token);
    else localStorage.removeItem(SESSION_KEY);
  } catch {}
}

async function miniCall(path: string, body?: unknown): Promise<{status: number; value: any}> {
  const response = await authedFetch(
    '/api/mini/' + path,
    body === undefined
      ? {}
      : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)},
  );
  return {status: response.status, value: await response.json().catch(() => ({}))};
}

function minutes(until: number): string {
  const left = Math.max(1, Math.ceil((until - Date.now()) / 60000));
  return left >= 120 ? `${Math.round(left / 60)} hours` : `${left} ${left === 1 ? 'minute' : 'minutes'}`;
}

/** Asks for the owner's Nocheh password once on this phone. */
function SignIn({onSignedIn}: {onSignedIn: () => void}) {
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const {status, value} = await miniCall('sign-in', {password});
      if (status === 200 && value.token) {
        rememberSession(value.token);
        onSignedIn();
        return;
      }
      setPassword('');
      setProblem(
        value.error === 'wrong_password'
          ? value.tries_left > 0 && value.tries_left <= 2
            ? `Wrong password. ${value.tries_left} ${value.tries_left === 1 ? 'try' : 'tries'} left before a pause.`
            : 'Wrong password.'
          : value.error === 'sign_in_paused'
            ? `Too many wrong passwords. Try again in ${minutes(Number(value.until))}.`
            : value.error === 'owner_password_not_set'
              ? 'No password is set yet. Open the dashboard once to create it.'
              : 'Nocheh could not be reached. Try again in a minute.',
      );
    } catch {
      setProblem('Nocheh could not be reached. Try again in a minute.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mx-auto flex max-w-sm flex-col gap-5 p-6 pt-16">
      <div className="flex items-center gap-2.5 text-lg font-semibold">
        <LogoMark className="w-8" /> Nocheh
      </div>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Password" htmlFor="mini-password" error={problem}>
          <Input
            id="mini-password"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            disabled={busy}
            onChange={e => setPassword(e.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary" className="w-full" busy={busy} disabled={!password}>
          <LockKeyhole aria-hidden /> Sign in
        </Button>
      </form>
      <p className="text-[13px] text-muted">
        Your Nocheh password, the same one as the dashboard. This phone stays signed in until you sign out or don’t open
        the mini app for 30 days.
      </p>
    </div>
  );
}

/** Shows the mini app only to a phone signed in with the password. */
function Locked({children}: {children: React.ReactNode}) {
  const [state, setState] = React.useState<LockState>('checking');
  const check = React.useCallback(async () => {
    setState('checking');
    try {
      const {status, value} = await miniCall('session');
      // Someone else's launch: their own page takes it, or this one says whose it is.
      if (status === 403 && value.error === 'owner_required') {
        if (!openMembersPage()) setState('not_owner');
        return;
      }
      if (status !== 200) throw new Error(value.error);
      if (value.state !== 'signed_in') rememberSession(null);
      setState(value.state === 'signed_in' || value.state === 'no_password' ? value.state : 'signed_out');
    } catch {
      setState('unavailable');
    }
  }, []);
  React.useEffect(() => {
    void check();
    const signedOut = (event: Event) => {
      rememberSession(null);
      setState((event as CustomEvent).detail === 'mini_app_password_not_set' ? 'no_password' : 'signed_out');
    };
    window.addEventListener('nocheh:mini-signed-out', signedOut);
    return () => window.removeEventListener('nocheh:mini-signed-out', signedOut);
  }, [check]);
  if (state === 'signed_in') return <>{children}</>;
  if (state === 'checking')
    return (
      <div className="mx-auto max-w-md p-6">
        <LoadingRows rows={2} />
      </div>
    );
  if (state === 'signed_out') return <SignIn onSignedIn={() => setState('signed_in')} />;
  return (
    <div className="mx-auto max-w-md p-6">
      {state === 'no_password' ? (
        <Notice tone="warn" title="Create your password first">
          The mini app opens only with your Nocheh password. Open the dashboard once to create it.
        </Notice>
      ) : state === 'not_owner' ? (
        <Notice tone="info" title="This page is for the owner">
          Close it and open Nocheh again from the menu button in your own chat with it.
        </Notice>
      ) : (
        <Notice
          tone="bad"
          title="Nocheh can’t be reached"
          action={<Button onClick={() => void check()}>Try again</Button>}
        >
          Check that Nocheh is running at home.
        </Notice>
      )}
    </div>
  );
}

function SignOut() {
  const [busy, setBusy] = React.useState(false);
  return (
    <Button
      variant="ghost"
      className="h-11 w-full justify-start text-[15px]"
      busy={busy}
      onClick={async () => {
        setBusy(true);
        await miniCall('sign-out', {}).catch(() => {});
        rememberSession(null);
        window.dispatchEvent(new CustomEvent('nocheh:mini-signed-out', {detail: 'mini_app_sign_in_required'}));
      }}
    >
      <LogOut aria-hidden /> Sign out of this phone
    </Button>
  );
}

/** Light, dark or Telegram's own look, kept on this phone. */
function LookChoice() {
  const [look, setLook] = React.useState(savedLook);
  return (
    <Card>
      <CardBody className="space-y-2 px-3.5 py-3">
        <h2 className="text-[15px] font-semibold">Look</h2>
        <Segmented
          full
          label="Look"
          value={look}
          options={looks.map(value => ({value, label: lookNames[value]}))}
          onChange={next => {
            setLook(next);
            try {
              localStorage.setItem(LOOK_KEY, next);
            } catch {}
            showLook(next);
          }}
        />
        <p className="text-[13px] text-muted">Kept on this phone.</p>
      </CardBody>
    </Card>
  );
}

/** One line of More that opens a page: an icon, a name, what it holds now, and a mark when it needs a look. */
function MoreLink({
  href,
  icon: Icon,
  title,
  children,
  mark,
}: {
  href: string;
  icon: React.ComponentType<{className?: string}>;
  title: string;
  children: React.ReactNode;
  mark?: React.ReactNode;
}) {
  return (
    <a href={href} className="flex min-h-[60px] items-center gap-3 px-3.5 py-2">
      <Icon className="size-5 shrink-0 text-accent-text" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{title}</span>
        <span className="block truncate text-[13px] text-muted">{children}</span>
      </span>
      {mark}
      <ChevronRight className="size-4 shrink-0 text-line-strong" aria-hidden />
    </a>
  );
}

/** Everything that is not a daily page: Health, the tasks put away, the look, and signing this phone out. */
function MiniMore() {
  const monitoring = useResource<any>('/monitoring', 30000);
  const list = issues(monitoring.data);
  const worst = list.some(item => item.tone === 'bad') ? 'bad' : 'warn';
  return (
    <Page title="More">
      <Card className="divide-y divide-line">
        <MoreLink
          href="#problems"
          icon={Activity}
          title="Health"
          mark={
            monitoring.data && (list.length ? <Badge tone={worst}>{list.length}</Badge> : <Badge tone="good">OK</Badge>)
          }
        >
          {!monitoring.data
            ? monitoring.error
              ? 'Couldn’t be checked just now'
              : 'Checking…'
            : list.length
              ? `${list.length} ${list.length === 1 ? 'thing needs' : 'things need'} a look`
              : 'Everything is running'}
        </MoreLink>
        <MoreLink href="#tasks?view=backlog" icon={Archive} title="Backlog, archive and trash">
          Quiet, dropped, archived and deleted tasks
        </MoreLink>
      </Card>
      <LookChoice />
      <Card>
        <CardBody className="px-2.5 py-2">
          <SignOut />
        </CardBody>
      </Card>
      <p className="flex items-center gap-2 px-1 text-[13px] text-muted">
        <Monitor className="size-4" aria-hidden /> Settings are on your dashboard at home.
      </p>
    </Page>
  );
}

/** What System › Health lists, with Retry failed; fixes such as choosing a model stay on the dashboard. */
function MiniProblems() {
  const monitoring = useResource<any>('/monitoring', 30000);
  const feedback = useFeedback();
  const [busy, setBusy] = React.useState(false);
  const m = monitoring.data;
  const list = issues(m);
  const retryable = workCounts(m?.workflows).retrying;
  const retry = async () => {
    setBusy(true);
    try {
      const {retried} = await apiPost<{retried: number}>('/workflows/retry-failed', {});
      feedback.toast(
        retried
          ? `Retrying ${retried} failed ${retried === 1 ? 'task' : 'tasks'} now.`
          : 'Nothing failed can be retried right now.',
      );
      await refreshResources();
    } catch {
      feedback.toast('Couldn’t retry right now. Try again.', 'bad');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Page
      title={
        <span className="flex items-center gap-1">
          <Button variant="ghost" size="icon" className="-ml-2 size-11" aria-label="Back to More" asChild>
            <a href="#more">
              <ArrowLeft aria-hidden />
            </a>
          </Button>
          Health
        </span>
      }
      description="What needs a look, the same as System › Health on the dashboard."
    >
      {monitoring.error && !m && <LoadError what="health" />}
      {!m && !monitoring.error && <Skeleton className="h-24 w-full rounded-xl" />}
      {m && (
        <Card>
          {list.length ? (
            <ul>
              {list.map(item => (
                <li key={item.text} className="flex items-start gap-3 border-t border-line px-4 py-3 first:border-t-0">
                  <Dot tone={item.tone} className="mt-1.5" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{item.text}</p>
                    {item.detail && <p className="text-[13px] text-muted">{item.detail}</p>}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <CardBody className="text-sm">Everything is running.</CardBody>
          )}
        </Card>
      )}
      {retryable > 0 && (
        <Button onClick={retry} busy={busy} disabled={busy}>
          Retry {retryable} failed {retryable === 1 ? 'task' : 'tasks'} now
        </Button>
      )}
      <p className="flex items-center gap-2 text-[13px] text-muted">
        <Monitor className="size-4" aria-hidden /> Other fixes, such as choosing another model, are on your dashboard.
      </p>
    </Page>
  );
}

function MiniInbox() {
  const kind = useParam('kind');
  const decision = useParam('decision');
  const action = useParam('action');
  const validKind = !!kind && Object.hasOwn(decisionLabels, kind);
  return (
    <Page title="Inbox" description="Things waiting for your yes or no.">
      <Waiting />
      {decision && validKind && (
        <DecisionDrawer
          key={kind + ':' + decision}
          kind={kind as DecisionKind}
          id={decision}
          onClose={() => setParams({kind: null, decision: null}, true)}
        />
      )}
      {action && !decision && <ActionDrawer key={action} id={action} onClose={() => setParams({action: null}, true)} />}
    </Page>
  );
}

function MiniApp({launched}: {launched: boolean}) {
  const hash = useHash();
  const key = hash.replace(/^#/, '').split('?')[0];
  const page: MiniPage =
    key === 'board' || key === 'inbox' || key === 'schedules' || key === 'more' || key === 'problems' ? key : 'tasks';
  // Health and the archive are reached from More, so More stays lit on them.
  const underMore =
    page === 'problems' || (page === 'tasks' && /[?&]view=(backlog|dropped|archive|trash)(&|$)/.test(hash));
  const lit = (id: MiniPage) => (id === 'more' ? page === 'more' || underMore : page === id && !underMore);
  const kept = page === 'tasks' || page === 'board' ? new URLSearchParams(hash.split('?')[1] ?? '').get('list') : null;
  const waiting = useInboxCount();
  const monitoring = useResource<any>('/monitoring', 30000);
  const unwell = issues(monitoring.data).length > 0;
  if (!launched)
    return (
      <div className="mx-auto max-w-md p-6">
        <Notice tone="info" title="Open this from Telegram">
          This page works inside your chat with Nocheh. Tap the Nocheh button next to the message box.
        </Notice>
      </div>
    );
  return (
    <Locked>
      <div className="flex h-dvh flex-col">
        {/* Tasks keeps its add box in view and scrolls its own list, as Board does; the other pages scroll whole. */}
        <main
          className={cn('min-h-0 flex-1', page === 'tasks' || page === 'board' ? 'overflow-hidden' : 'overflow-y-auto')}
        >
          {page === 'tasks' && <PhoneTasks />}
          {page === 'board' && <PhoneBoard />}
          {page === 'inbox' && <MiniInbox />}
          {page === 'schedules' && <Schedules settingsLink={false} />}
          {page === 'more' && <MiniMore />}
          {page === 'problems' && <MiniProblems />}
        </main>
        <nav aria-label="Main" className="flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
          {tabs.map(({id, title, Icon}) => (
            <a
              key={id}
              // Tasks and Board keep the chosen project between them, so the Board opens on the project you were on.
              href={
                '#' +
                id +
                (kept && (id === 'tasks' || (id === 'board' && kept !== 'personal'))
                  ? '?list=' + encodeURIComponent(kept)
                  : '')
              }
              aria-current={lit(id) ? 'page' : undefined}
              className={cn(
                'relative flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium',
                lit(id) ? 'text-accent-text' : 'text-muted',
              )}
            >
              <Icon className="size-5" />
              {title}
              {id === 'inbox' && !!waiting && (
                <span className="absolute top-1 left-1/2 ml-2 rounded-full bg-accent px-1.5 text-[10px] leading-4 font-semibold text-on-accent">
                  {waiting > 99 ? '99+' : waiting}
                </span>
              )}
              {id === 'more' && unwell && (
                <span className="absolute top-1.5 left-1/2 ml-2.5 size-2 rounded-full bg-bad">
                  <span className="sr-only">Health needs a look</span>
                </span>
              )}
            </a>
          ))}
        </nav>
      </div>
    </Locked>
  );
}

const launch = launchData();
window.__NOCHEH_TELEGRAM__ = launch;
try {
  window.__NOCHEH_MINI_SESSION__ = localStorage.getItem(SESSION_KEY) || undefined;
} catch {}
showLook(savedLook());
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <FeedbackProvider>
      <MiniApp launched={!!launch} />
    </FeedbackProvider>
  </React.StrictMode>,
);
telegramEvent('web_app_ready');
telegramEvent('web_app_expand');
