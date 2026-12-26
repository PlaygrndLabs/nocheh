/** Page frame: a slim bar at the top with the title and the page's actions, then tabs and the content. */
import * as React from 'react';
import {Badge} from '@/components/ui/badge';
import {Tabs as TabsRoot, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {useChosenInView} from '../lib/in-view';
import {cn} from '../lib/utils';
import {OpenItemContext} from './item-header';
import {PhonePage} from './phone';
import {SaveControls, useSaveState} from './save-bar';

/** What the app puts in every page's bar: on a phone, the button that opens the menu, and search. */
export const PageBarContext = React.createContext<{before?: React.ReactNode; after?: React.ReactNode}>({});
/** Whether the page shows inside the owner's phone app, where it has a phone page's heading in place of the bar. */
export const PhoneContext = React.createContext(false);

const width = 'mx-auto w-full max-w-6xl px-4 sm:px-6';

/** The bar itself, always in view. A page still loading shows it empty, so the menu can be opened meanwhile. */
export function PageBar({children, note}: {children?: React.ReactNode; note?: React.ReactNode}) {
  const {before, after} = React.useContext(PageBarContext);
  return (
    <header className="sticky top-0 z-20 border-b bg-background">
      <div
        className={cn(
          width,
          'flex min-h-13 items-center gap-3 py-2 has-data-save-words:max-sm:flex-wrap has-data-save-words:max-sm:gap-y-1',
        )}
      >
        {before}
        {children}
        {after}
      </div>
      {note && <div className={cn(width, 'pb-2')}>{note}</div>}
    </header>
  );
}

export function Page({
  title,
  description,
  actions,
  tabs,
  saveable,
  children,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  tabs?: React.ReactNode;
  /** The page edits settings: Save and Discard always show at the top, turned off until there is something to save. */
  saveable?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const [item, setItem] = React.useState('');
  React.useEffect(() => {
    if (typeof title === 'string')
      document.title = [item, title, window.__NOCHEH_WORKSPACE__, 'Nocheh'].filter(Boolean).join(' · ');
  }, [item, title]);
  const save = useSaveState();
  if (React.useContext(PhoneContext))
    return (
      <PhonePage
        title={title}
        actions={actions}
        summary={description && <p className="text-sm text-muted-foreground">{description}</p>}
        className={className}
      >
        {tabs}
        <OpenItemContext value={setItem}>{children}</OpenItemContext>
      </PhonePage>
    );
  return (
    <>
      <PageBar
        note={
          save.visible &&
          save.failed &&
          save.detail && (
            <p role="alert" className="text-sm text-destructive">
              {save.detail}
            </p>
          )
        }
      >
        <h1 className="shrink-0 grow text-base font-semibold">{title}</h1>
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 max-sm:contents">
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
          <SaveControls state={save} persistent={saveable} />
        </div>
      </PageBar>
      <div className={cn(width, 'space-y-4 pt-4 pb-10', className)}>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
        {tabs}
        <OpenItemContext value={setItem}>{children}</OpenItemContext>
      </div>
    </>
  );
}

export type TabItem<T extends string> = {id: T; label: React.ReactNode; count?: number | null};
type TabsProps<T extends string> = {tabs: TabItem<T>[]; value: T; onChange: (id: T) => void; label: string};

const count = (tab: TabItem<string>) =>
  !!tab.count && (
    <Badge variant="secondary" className="h-5 min-w-5 px-1.5 tabular-nums">
      {tab.count}
    </Badge>
  );

/**
 * Tabs along the top of a page; the choice is part of the address. Pressing the open tab goes back to its start, such
 * as from one chat to the list. Scrolls sideways on phones.
 */
export function Tabs<T extends string>({tabs, value, onChange, label}: TabsProps<T>) {
  const row = useChosenInView(value, tabs);
  return (
    <TabsRoot value={value} onValueChange={id => onChange(id as T)} activationMode="manual">
      <TabsList
        ref={row}
        variant="line"
        aria-label={label}
        // The line under the tabs is a shadow, not a border, so the chosen tab's own line covers it.
        className="-mx-4 flex w-auto justify-start overflow-x-auto overflow-y-hidden px-4 py-0 shadow-[inset_0_-1px_0_var(--color-border)] [scrollbar-width:none] sm:mx-0 sm:px-0"
      >
        {tabs.map(tab => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            aria-controls={undefined}
            onClick={() => tab.id === value && onChange(tab.id)}
            className="h-full flex-none px-3 group-data-[orientation=horizontal]/tabs:after:bottom-0"
          >
            {tab.label}
            {count(tab)}
          </TabsTrigger>
        ))}
      </TabsList>
    </TabsRoot>
  );
}

/**
 * Tabs inside one tab of a page, for a section too long for one screen; the choice is part of the address (`?tab=`).
 * Every panel stays on the page, hidden, so an edit made in one is still there, and still saved, from another.
 */
export function SubTabs<T extends string>({tabs, value, onChange, label}: TabsProps<T>) {
  const row = useChosenInView(value, tabs);
  return (
    <TabsRoot
      value={value}
      onValueChange={id => onChange(id as T)}
      activationMode="manual"
      className="max-w-full min-w-0"
    >
      <TabsList
        ref={row}
        aria-label={label}
        className="flex max-w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
      >
        {tabs.map(tab => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            id={'subtab-' + tab.id}
            aria-controls={'subpanel-' + tab.id}
            className="flex-none px-3"
          >
            {tab.label}
            {count(tab)}
          </TabsTrigger>
        ))}
      </TabsList>
    </TabsRoot>
  );
}

/** One sub-tab's content: on the page whether shown or not, so its unsaved edits are kept. */
export function SubPanel({id, current, children}: {id: string; current: string; children: React.ReactNode}) {
  return (
    <div
      role="tabpanel"
      id={'subpanel-' + id}
      aria-labelledby={'subtab-' + id}
      hidden={id !== current}
      className="space-y-4"
    >
      {children}
    </div>
  );
}
