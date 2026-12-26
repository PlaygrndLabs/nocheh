/**
 * The members' app (step 5, ADR-0265): what a member opens from the menu button in their own private chat with Nocheh,
 * at /m/, only from the groups they joined, through `/api/member` only. It opens on one to-do list (ADR-0452); the
 * topic board, groups, trash and settings are behind the round menu button, each with its way back to the list. The
 * page is made of the same shadcn/ui parts and colours as the owner's pages (ADR-0454, ADR-0466).
 *
 * It imports nothing from the owner's pages, lib/api.ts or mini.tsx, never reads the owner page's storage keys, strips
 * the launch from the address at once, renders no raw HTML and follows only http(s) links.
 */
import * as React from 'react';
import {createRoot} from 'react-dom/client';
import {ChevronLeft} from 'lucide-react';
import type {MemberMe} from '../src/member-app-wire';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {telegramEvent} from './lib/telegram';
import {cn} from './lib/utils';
import {LogoMark} from './ui/logo';
import {memberApi, MemberApiError, SCREEN_EVENT, screenFor, useLaunch, type Screen} from './member/api';
import type {WordKey} from './member/i18n';
import {
  dropLaunch,
  forgetAll,
  keepLaunch,
  openOwnerPage,
  showLook,
  takeLaunch,
  writeUi,
  type Launch,
} from './member/launch';
import {makeWords, Toasts, WordsContext, useWords} from './member/shared';
import {MemberList, MemberTrash, type ListFocus} from './member/list';
import {MemberMenu, type Place} from './member/menu';
import {MemberBoard} from './member/board';
import {MemberGroups} from './member/groups';
import {MemberSettings} from './member/settings';

type State = 'loading' | 'ready' | 'unreachable' | 'no_launch' | 'signed_out' | Screen;

/** A whole-page message instead of the app: no data, and Close where Telegram can close it. */
function Message({
  title,
  body,
  close,
  action,
}: {
  title: WordKey;
  body: WordKey;
  close?: boolean;
  action?: React.ReactNode;
}) {
  const {t} = useWords();
  return (
    <div className="mx-auto flex max-w-sm flex-col gap-5 p-6 pt-16" data-screen={title}>
      <div className="flex items-center gap-2.5 text-lg font-semibold">
        <LogoMark className="w-8" /> Nocheh
      </div>
      <div className="space-y-2">
        <h1 className="text-lg font-semibold">{t(title)}</h1>
        <p className="text-sm text-muted-foreground">{t(body)}</p>
      </div>
      {action}
      {close && (
        <Button variant="outline" onClick={() => telegramEvent('web_app_close')}>
          {t('close')}
        </Button>
      )}
    </div>
  );
}

function MemberApp({launch}: {launch: Launch}) {
  const words = React.useMemo(() => makeWords(), []);
  const [state, setState] = React.useState<State>(launch.data ? 'loading' : 'no_launch');
  const [me, setMe] = React.useState<MemberMe | null>(null);
  const [place, setPlace] = React.useState<Place>('list');
  const [focus, setFocus] = React.useState<ListFocus>({});
  // What a group's "Open board" button asked for, used once: later loads leave the member where they went.
  const start = React.useRef(launch.start);

  const load = React.useCallback(async () => {
    try {
      const value = await memberApi.me();
      // Kept only now that the member listener took it: an owner's or a closed launch is never stored.
      keepLaunch(launch.data);
      const asked = start.current;
      start.current = null;
      // Only a board the member has: any other project opens the app as the menu button does.
      if (asked && value.projects.some(project => project.id === asked.project)) {
        writeUi({project: asked.project});
        setFocus(asked.tab === 'tasks' ? {project: asked.project, at: Date.now()} : {});
        setPlace(asked.tab === 'tasks' ? 'list' : 'board');
      }
      setMe(value);
      setState('ready');
    } catch (error) {
      // A screen answer ends the visit through SCREEN_EVENT; anything else leaves Nocheh unreachable for now.
      if (!(error instanceof MemberApiError) || !screenFor(error.status, error.code))
        setState(current => (current === 'loading' ? 'unreachable' : current));
    }
  }, [launch.data]);

  React.useEffect(() => {
    const ended = (event: Event) => {
      const screen = (event as CustomEvent<Screen>).detail;
      if (screen === 'reopen') dropLaunch();
      else forgetAll();
      if (screen === 'owner' && openOwnerPage(launch)) return;
      setMe(null);
      setState(screen);
    };
    window.addEventListener(SCREEN_EVENT, ended);
    if (launch.data) void load();
    return () => window.removeEventListener(SCREEN_EVENT, ended);
  }, [launch, load]);

  const signedOut = React.useCallback(() => {
    forgetAll();
    setMe(null);
    setState('signed_out');
    telegramEvent('web_app_close');
  }, []);

  let body: React.ReactNode;
  if (state === 'no_launch') body = <Message title="launch_missing_title" body="launch_missing_body" />;
  else if (state === 'reopen') body = <Message title="reopen_title" body="reopen_body" close />;
  else if (state === 'closed') body = <Message title="closed_title" body="closed_body" close />;
  else if (state === 'owner') body = <Message title="owner_title" body="owner_body" close />;
  else if (state === 'signed_out') body = <Message title="signed_out_title" body="signed_out_body" close />;
  else if (state === 'unreachable')
    body = (
      <Message
        title="unreachable_title"
        body="unreachable_body"
        action={
          <Button
            onClick={() => {
              setState('loading');
              void load();
            }}
          >
            {words.t('try_again')}
          </Button>
        }
      />
    );
  else if (state === 'loading' || !me)
    body = (
      <div className="mx-auto max-w-2xl space-y-4 p-4" aria-busy="true" aria-label={words.t('loading')}>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-48 w-full rounded-xl" />
      </div>
    );
  else
    body = (
      <div className="flex h-dvh flex-col">
        {place !== 'list' && (
          <nav aria-label={words.t('main_nav')} className="mx-auto w-full max-w-2xl shrink-0 px-2 pt-2">
            <Button
              variant="ghost"
              onClick={() => {
                // The list from here opens on the remembered project, not on a group tapped earlier.
                setFocus({});
                setPlace('list');
              }}
              className="h-10 gap-1 rounded-full pr-4 pl-2 text-[15px]"
            >
              <ChevronLeft className="size-5" aria-hidden />
              {words.t('back_to_list')}
            </Button>
          </nav>
        )}
        {/* The list keeps Add to-dos in view and scrolls its own rows, as Board does; the other places scroll whole. */}
        <main
          data-place={place}
          className={cn(
            'min-h-0 flex-1',
            place === 'list' || place === 'board' ? 'overflow-hidden' : 'overflow-y-auto',
          )}
        >
          {place === 'list' && (
            <MemberList me={me} focus={focus} onMe={load} menu={<MemberMenu me={me} onGo={setPlace} />} />
          )}
          {place === 'board' && <MemberBoard me={me} onMe={load} />}
          {place === 'groups' && (
            <MemberGroups
              me={me}
              onOpen={(project, group) => {
                writeUi({project});
                setFocus({project, group, at: Date.now()});
                setPlace('list');
              }}
            />
          )}
          {place === 'trash' && <MemberTrash me={me} onMe={load} />}
          {place === 'settings' && <MemberSettings me={me} onSignedOut={signedOut} />}
        </main>
      </div>
    );
  return (
    <WordsContext.Provider value={words}>
      <Toasts>{body}</Toasts>
    </WordsContext.Provider>
  );
}

const launch = takeLaunch();
useLaunch(launch.data);
showLook(launch.theme);
const root = document.getElementById('root');
if (root)
  createRoot(root).render(
    <React.StrictMode>
      <MemberApp launch={launch} />
    </React.StrictMode>,
  );
telegramEvent('web_app_ready');
telegramEvent('web_app_expand');
// Else a to-do dragged down would close the app (ADR-0525).
telegramEvent('web_app_setup_swipe_behavior', {allow_vertical_swipe: false});
