/**
 * Two cards of Settings › General (ADR-0397): the parts of Nocheh an install may or may not use, each with its state and
 * the place that switches it, and the choice of which pages show in the menu.
 */
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {hiddenPages, menuPages, pageTabs, pageTitles, type MenuPage} from '../../lib/page-tabs';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {loadSettings, useSettings} from '../../lib/settings';
import {List, ListRow} from '../../ui/list';
import {Section, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows} from '../../ui/states';
import {StatusBadge} from '../../ui/status';
import type {TaskSettings} from '../tasks/model';
import {Unsaved} from './telegram';

export const menuKeys = ['NOCHEH_MENU_HIDDEN'];

/** One part: its name, whether it is on (null until that is known) and the page that switches it. */
type Part = {title: string; on: boolean | null; text?: string; where: {label: string; href: string}};

const settingsTab = (view: keyof typeof pageTabs.settings) => ({
  label: 'Settings › ' + pageTabs.settings[view],
  href: href('settings', {view}),
});

export function Parts() {
  const s = useSettings();
  const tasks = useResource<TaskSettings>('/tasks/settings');
  const machines = useResource<{enabled: boolean}>('/machines');
  const freedom = useResource<{mode: string}>('/owner-autonomy');
  const memory = useResource<{connection: {attached: boolean}}>('/memory/longterm');
  const setting = (key: string, on: string) => (s.data ? s.saved(key) === on : null);
  const attached = memory.data?.connection.attached ?? null;
  const acts = freedom.data ? freedom.data.mode === 'owner_requests_execute' : null;
  const parts: Part[] = [
    {title: 'Telegram', on: setting('TELEGRAM_ENABLED', 'true'), where: settingsTab('telegram')},
    {title: 'WhatsApp', on: setting('WHATSAPP_ENABLED', 'true'), where: settingsTab('whatsapp')},
    {
      title: 'Long-term memory',
      on: attached,
      text: attached ? 'Connected' : 'Not connected',
      where: {label: 'Memory › Long-term memory', href: href('memory', {view: 'longterm'})},
    },
    {title: 'Secret check', on: setting('NOCHEH_GUARD_MODE', 'on'), where: settingsTab('privacy')},
    {
      title: 'Acting without asking',
      on: acts,
      text: acts ? 'Do what I ask' : 'Ask me first',
      where: settingsTab('assistant'),
    },
    {title: 'Machines', on: machines.data && machines.data.enabled, where: settingsTab('machines')},
    {
      title: 'Update tasks from group messages',
      on: tasks.data && tasks.data.auto_update !== false,
      where: settingsTab('tasks'),
    },
    {
      title: 'Stage in Telegram topic names',
      on: tasks.data && tasks.data.topic_names !== false,
      where: settingsTab('tasks'),
    },
  ];
  return (
    <Section>
      <SectionHeader title="Parts of Nocheh" description="What this install uses. Open one to change it." />
      <List
        aria-label="Parts of Nocheh"
        className="border-t xl:grid xl:grid-cols-2 xl:[&>:nth-child(odd)]:border-r xl:[&>:nth-last-child(2)]:border-b-0"
      >
        {parts.map(part => (
          <ListRow
            key={part.title}
            href={part.where.href}
            title={part.title}
            aside={<span className="max-sm:hidden">{part.where.label}</span>}
            controls={
              part.on !== null && (
                <StatusBadge tone={part.on ? 'good' : 'neutral'} dot>
                  {part.text ?? (part.on ? 'On' : 'Off')}
                </StatusBadge>
              )
            }
            className="py-2"
          />
        ))}
      </List>
    </Section>
  );
}

/** The pages a tracker does not need: what is left is tasks, projects, chats, messages, members and memory. */
const trackerHides = hiddenPages('schedules,connections,keys,usage');

export function MenuPages() {
  const s = useSettings();
  const hidden = hiddenPages(s.value('NOCHEH_MENU_HIDDEN'));
  const hide = (pages: MenuPage[]) => {
    const next = menuPages.filter(page => pages.includes(page)).join(',');
    // The saved pages may stand in another order, which is the same choice.
    const saved = s.saved('NOCHEH_MENU_HIDDEN');
    s.set('NOCHEH_MENU_HIDDEN', hiddenPages(saved).join(',') === next ? saved : next);
  };
  if (!s.data)
    return s.error ? (
      <LoadError what="the pages in the menu" onRetry={() => void loadSettings()} />
    ) : (
      <Section>
        <LoadingRows rows={4} />
      </Section>
    );
  return (
    <Section aria-labelledby="menu-pages-title">
      <SectionHeader
        id="menu-pages-title"
        title={
          <>
            Pages in the menu
            <Unsaved show={s.changed('NOCHEH_MENU_HIDDEN')} />
          </>
        }
        description="Take out the pages you don’t use. That turns nothing off: search and links still open them."
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" disabled={s.busy || !hidden.length} onClick={() => hide([])}>
              Show every page
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={s.busy || hidden.join() === trackerHides.join()}
              title="Keeps Members, Messages and Memory beside the pages that always show"
              onClick={() => hide(trackerHides)}
            >
              Tracker pages only
            </Button>
          </div>
        }
      />
      <div className="grid grid-cols-2 gap-x-4 gap-y-3.5 border-t px-4 py-4 sm:grid-cols-4">
        {menuPages.map(page => (
          <div key={page} className="flex items-center gap-2.5">
            <Switch
              id={'menu-page-' + page}
              aria-label={`Show ${pageTitles[page]} in the menu`}
              checked={!hidden.includes(page)}
              disabled={s.busy}
              onCheckedChange={on => hide(on ? hidden.filter(item => item !== page) : [...hidden, page])}
            />
            <Label htmlFor={'menu-page-' + page}>{pageTitles[page]}</Label>
          </div>
        ))}
      </div>
    </Section>
  );
}
