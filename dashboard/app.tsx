/** The owner's dashboard: the side menu, and the open page beside it. */
import * as React from 'react';
import {createRoot} from 'react-dom/client';
import {Menu} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {SidebarInset, SidebarProvider, useSidebar} from '@/components/ui/sidebar';
import {Spinner} from '@/components/ui/spinner';
import {useHash} from './lib/navigation';
import {placeOf, resolveRoute, type PageId} from './lib/routes';
import {Login} from './shell/login';
import {AppSidebar} from './shell/sidebar';
import {CommandSearch, SearchButton, useSearchShortcut} from './ui/command-search';
import {FeedbackProvider} from './ui/overlay';
import {PageBar, PageBarContext} from './ui/page';
import {SaveWatcher} from './ui/save-bar';

const pages: Record<PageId, React.LazyExoticComponent<React.ComponentType>> = {
  home: React.lazy(() => import('./pages/home')),
  inbox: React.lazy(() => import('./pages/inbox')),
  tasks: React.lazy(() => import('./pages/tasks')),
  projects: React.lazy(() => import('./pages/projects')),
  schedules: React.lazy(() => import('./pages/schedules')),
  chats: React.lazy(() => import('./pages/chats')),
  members: React.lazy(() => import('./pages/members')),
  keys: React.lazy(() => import('./pages/keys')),
  messages: React.lazy(() => import('./pages/messages')),
  memory: React.lazy(() => import('./pages/memory')),
  usage: React.lazy(() => import('./pages/usage')),
  system: React.lazy(() => import('./pages/system')),
  connections: React.lazy(() => import('./pages/connections')),
  settings: React.lazy(() => import('./pages/settings')),
};

/** Rewrites an old page name in the address before any page reads it. */
function canonicalPage(): PageId {
  const {page, hash} = resolveRoute(location.hash);
  if (hash) history.replaceState(null, '', hash);
  return page;
}
// Notion's, Google's and GitHub's sign-ins return to `/?connect=…`. The Connections page finishes them, and then opens the
// service that was connected, a project's on the project's page.
const connecting = new URLSearchParams(location.search).get('connect') ?? '';
if (['notion', 'gmail', 'github'].includes(connecting))
  history.replaceState(
    null,
    '',
    location.pathname + location.search + (connecting === 'github' ? '#connections?view=github' : '#connections'),
  );
canonicalPage();
addEventListener('hashchange', canonicalPage);

/** Whether the side menu is folded to its icons, kept in this browser. */
function useMenuOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = React.useState(() => {
    try {
      return localStorage.getItem('nocheh.sidebar.v1') !== 'collapsed';
    } catch {
      return true;
    }
  });
  const change = React.useCallback((next: boolean) => {
    try {
      localStorage.setItem('nocheh.sidebar.v1', next ? 'expanded' : 'collapsed');
    } catch {}
    setOpen(next);
  }, []);
  return [open, change];
}

/** On a phone the menu opens over the page; this button in the page's bar opens it. */
function MenuButton() {
  const {toggleSidebar} = useSidebar();
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Open navigation"
      onClick={toggleSidebar}
      className="-ml-2 lg:hidden"
    >
      <Menu aria-hidden />
    </Button>
  );
}

function App() {
  useHash();
  const page = resolveRoute(location.hash).page;
  const [menuOpen, setMenuOpen] = useMenuOpen();
  const [searching, setSearching] = useSearchShortcut();
  const bar = React.useMemo(
    () => ({
      before: <MenuButton />,
      after: (
        <div className="-mr-1 lg:hidden">
          <SearchButton onClick={() => setSearching(true)} compact />
        </div>
      ),
    }),
    [setSearching],
  );
  const main = React.useRef<HTMLElement>(null);
  // Before the page's own effects, which may scroll to what was asked for.
  const place = placeOf(location.hash);
  React.useLayoutEffect(() => {
    main.current?.scrollTo({top: 0});
  }, [place]);
  const Current = pages[page];
  return (
    <SidebarProvider open={menuOpen} onOpenChange={setMenuOpen} className="h-dvh min-h-0">
      <AppSidebar page={page} onSearch={() => setSearching(true)} />
      <SidebarInset ref={main} id="main" className="block min-h-0 min-w-0 overflow-y-auto">
        <PageBarContext.Provider value={bar}>
          <React.Suspense
            fallback={
              <>
                <PageBar>
                  <span className="flex-1" />
                </PageBar>
                <div className="grid h-64 place-items-center text-muted-foreground">
                  <Spinner className="size-5" />
                </div>
              </>
            }
          >
            <Current key={page} />
          </React.Suspense>
        </PageBarContext.Provider>
        <SaveWatcher />
      </SidebarInset>
      <CommandSearch open={searching} onOpenChange={setSearching} />
    </SidebarProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  window.__NOCHEH_LOGIN__ ? (
    <Login mode={window.__NOCHEH_LOGIN__} />
  ) : (
    <FeedbackProvider>
      <App />
    </FeedbackProvider>
  ),
);
