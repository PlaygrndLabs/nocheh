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
  CalendarClock,
  Inbox as InboxIcon,
  ListChecks,
  LockKeyhole,
  LogOut,
  Monitor,
  MoreHorizontal,
  SquareKanban,
} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {Input} from '@/components/ui/input';
import {Skeleton} from '@/components/ui/skeleton';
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
import {Action} from './ui/action';
import {FormField, Segmented} from './ui/form';
import {ListRow} from './ui/list';
import {LoadError, LoadingRows, Notice} from './ui/states';
import {Dot, StatusBadge} from './ui/status';
import {FeedbackProvider, useFeedback} from './ui/overlay';
import {PhoneContext} from './ui/page';
import {PhonePage, SectionCard} from './ui/phone';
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
        <FormField label="Password" htmlFor="mini-password" error={problem}>
          <Input
            id="mini-password"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            disabled={busy}
            onChange={e => setPassword(e.target.value)}
          />
        </FormField>
        <Action type="submit" className="w-full" busy={busy} disabled={!password}>
          <LockKeyhole aria-hidden /> Sign in
        </Action>
      </form>
      <p className="text-sm text-muted-foreground">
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
          action={
            <Button variant="outline" onClick={() => void check()}>
              Try again
            </Button>
          }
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
    <Action
      variant="ghost"
      className="h-12 w-full justify-start rounded-none px-4"
      busy={busy}
      onClick={async () => {
        setBusy(true);
        await miniCall('sign-out', {}).catch(() => {});
        rememberSession(null);
        window.dispatchEvent(new CustomEvent('nocheh:mini-signed-out', {detail: 'mini_app_sign_in_required'}));
      }}
    >
      <LogOut aria-hidden /> Sign out of this phone
    </Action>
  );
}

/** Light, dark or Telegram's own look, kept on this phone. */
function LookChoice() {
  const [look, setLook] = React.useState(savedLook);
  return (
    <SectionCard title="Look">
      <div className="space-y-2 px-4 py-3.5">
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
        <p className="text-sm text-muted-foreground">Kept on this phone.</p>
      </div>
    </SectionCard>
  );
}

/** Everything that is not a daily page: Health, the tasks put away, the look, and signing this phone out. */
function MiniMore() {
  const monitoring = useResource<any>('/monitoring', 30000);
  const list = issues(monitoring.data);
  const worst = !list.length ? 'good' : list.some(item => item.tone === 'bad') ? 'bad' : 'warn';
  return (
    <PhonePage title="More">
      <SectionCard>
        <ul className="divide-y">
          <ListRow
            href="#problems"
            icon={Activity}
            title="Health"
            detail={
              !monitoring.data
                ? monitoring.error
                  ? 'Couldn’t be checked just now'
                  : 'Checking…'
                : list.length
                  ? `${list.length} ${list.length === 1 ? 'thing needs' : 'things need'} a look`
                  : 'Everything is running'
            }
            aside={monitoring.data && <StatusBadge tone={worst}>{list.length || 'OK'}</StatusBadge>}
            action="Open"
          />
          <ListRow
            href="#tasks?view=backlog"
            icon={Archive}
            title="Backlog, archive and trash"
            detail="Quiet, dropped, archived and deleted tasks"
            action="Open"
          />
        </ul>
      </SectionCard>
      <LookChoice />
      <SectionCard>
        <SignOut />
      </SectionCard>
      <p className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
        <Monitor className="size-4" aria-hidden /> Settings are on your dashboard at home.
      </p>
    </PhonePage>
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
    <PhonePage
      title="Health"
      back={{href: '#more', label: 'Back to More'}}
      summary={
        m &&
        (list.length
          ? `${list.length} ${list.length === 1 ? 'thing needs' : 'things need'} a look.`
          : 'Everything is running.')
      }
    >
      {monitoring.error && !m && <LoadError what="health" />}
      {!m && !monitoring.error && <Skeleton className="h-24 w-full rounded-xl" />}
      {!!list.length && (
        <SectionCard>
          <ul className="divide-y">
            {list.map(item => (
              <ListRow
                key={item.text}
                media={<Dot tone={item.tone} />}
                // What is wrong is read here in full; there is nowhere else on the phone to read it.
                className="[&_[data-slot=item-title]]:line-clamp-none"
                title={item.text}
                detail={item.detail}
              />
            ))}
          </ul>
        </SectionCard>
      )}
      {retryable > 0 && (
        <Action variant="outline" onClick={retry} busy={busy} disabled={busy}>
          Retry {retryable} failed {retryable === 1 ? 'task' : 'tasks'} now
        </Action>
      )}
      <p className="flex items-start gap-2 px-1 text-sm text-muted-foreground">
        <Monitor className="mt-0.5 size-4 shrink-0" aria-hidden /> Other fixes, such as choosing another model, are on
        your dashboard, under System › Health.
      </p>
    </PhonePage>
  );
}

function MiniInbox() {
  const kind = useParam('kind');
  const decision = useParam('decision');
  const action = useParam('action');
  const validKind = !!kind && Object.hasOwn(decisionLabels, kind);
  const waiting = useInboxCount();
  return (
    <PhonePage
      title="Inbox"
      summary={waiting ? `${waiting} ${waiting === 1 ? 'thing waits' : 'things wait'} for your yes or no.` : undefined}
    >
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
    </PhonePage>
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
        {/* Tasks keeps its add button in view and scrolls under it, as Board does; the other pages scroll here. */}
        <main
          // Each page starts at its top.
          key={page}
          className={cn('min-h-0 flex-1', page === 'tasks' || page === 'board' ? 'overflow-hidden' : 'overflow-y-auto')}
        >
          {page === 'tasks' && <PhoneTasks />}
          {page === 'board' && <PhoneBoard />}
          {page === 'inbox' && <MiniInbox />}
          {page === 'schedules' && (
            <PhoneContext value>
              <Schedules settingsLink={false} />
            </PhoneContext>
          )}
          {page === 'more' && <MiniMore />}
          {page === 'problems' && <MiniProblems />}
        </main>
        <nav aria-label="Main" className="flex border-t bg-card pb-[env(safe-area-inset-bottom)]">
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
                'relative flex flex-1 flex-col items-center gap-0.5 py-2 text-xs font-medium',
                lit(id) ? 'text-primary' : 'text-muted-foreground',
              )}
            >
              <Icon className="size-5" />
              {title}
              {id === 'inbox' && !!waiting && (
                <Badge className="absolute top-1 left-1/2 ml-2 h-4 px-1.5 text-[10px] tabular-nums">
                  {waiting > 99 ? '99+' : waiting}
                </Badge>
              )}
              {id === 'more' && unwell && (
                <span className="absolute top-1.5 left-1/2 ml-2.5 size-2 rounded-full bg-destructive">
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
