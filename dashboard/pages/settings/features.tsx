/**
 * Settings › Features (ADR-0397): one list of the parts of Nocheh an install may or may not use, each with its state
 * and where it is switched, and the choice of which pages show in the menu. The two task switches are the same saved
 * values as in Settings › Tasks; every other part is switched on its own page, beside the settings it needs.
 */
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {apiPost, type ApiError} from '../../lib/api';
import {useDraftSource} from '../../lib/drafts';
import {hiddenPages, menuPages, pageTabs, pageTitles, type MenuPage} from '../../lib/page-tabs';
import {refreshResources, useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {useSettings} from '../../lib/settings';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {StatusBadge} from '../../ui/status';
import {Unsaved} from './telegram';

export const featureKeys = ['NOCHEH_MENU_HIDDEN'];

type Flags = {topic_names: boolean; auto_update: boolean};

/** What a page holds, for the owner deciding whether it stays in the menu. */
const pageText: Record<MenuPage, string> = {
  schedules: 'What Nocheh does at set times, such as a morning brief.',
  messages: 'Every saved message, and importing chat history.',
  members: 'The people who may use Nocheh besides you.',
  memory: 'Facts, people and what Nocheh learned.',
  connections: 'Notion, Gmail, Google Sheets and GitHub.',
  keys: 'The keys the assistant works with, and “Stop everything now”.',
  usage: 'What the models cost.',
};
/** The pages a tracker does not need: what is left is tasks, projects, chats, messages, members and memory. */
const trackerHides = hiddenPages('schedules,connections,keys,usage');

const settingsTab = (view: keyof typeof pageTabs.settings) => ({
  label: 'Settings › ' + pageTabs.settings[view],
  href: href('settings', {view}),
});

/** A part's state, once it is known, and the page that switches it. */
function State({on, text, where}: {on: boolean | null; text?: string; where: {label: string; href: string}}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:justify-end">
      {on !== null && (
        <StatusBadge tone={on ? 'good' : 'neutral'} dot>
          {text ?? (on ? 'On' : 'Off')}
        </StatusBadge>
      )}
      <a href={where.href} className="text-sm link">
        {where.label}
      </a>
    </div>
  );
}

export function FeatureSettings() {
  const s = useSettings();
  const tasks = useResource<Flags & {revision: string}>('/tasks/settings');
  const machines = useResource<{enabled: boolean}>('/machines');
  const freedom = useResource<{mode: string}>('/owner-autonomy');
  const memory = useResource<{connection: {attached: boolean}}>('/memory/longterm');
  const [draft, setDraft] = useState<Partial<Flags>>({});
  const [revision, setRevision] = useState<string | null>(null);
  const saved = (flag: keyof Flags) => tasks.data?.[flag] !== false;
  const flag = (name: keyof Flags) => draft[name] ?? saved(name);
  const changed = (name: keyof Flags) => name in draft && draft[name] !== saved(name);
  const setFlag = (name: keyof Flags, on: boolean) => {
    setRevision(current => current ?? tasks.data?.revision ?? null);
    setDraft(current => ({...current, [name]: on}));
  };
  const reset = () => {
    setDraft({});
    setRevision(null);
  };
  useDraftSource({
    id: 'feature-task-switches',
    labels: [
      ...(changed('auto_update') ? ['Update tasks from group messages'] : []),
      ...(changed('topic_names') ? ['Stage in Telegram topic names'] : []),
    ],
    save: async () => {
      try {
        // A part left out keeps what is saved, so the statuses and columns stay as they are.
        await apiPost('/tasks/settings', {revision: revision ?? tasks.data?.revision, ...draft});
        reset();
        await refreshResources();
      } catch (e) {
        throw new Error(
          /conflict|changed/.test((e as ApiError)?.message ?? '')
            ? 'Task settings were changed somewhere else. Check the switches and save again.'
            : 'The task switches were not saved. Try again.',
        );
      }
    },
    discard: reset,
  });

  const hidden = hiddenPages(s.value('NOCHEH_MENU_HIDDEN'));
  const hide = (pages: MenuPage[]) => {
    const next = menuPages.filter(page => pages.includes(page)).join(',');
    // The saved pages may stand in another order, which is the same choice.
    const saved = s.saved('NOCHEH_MENU_HIDDEN');
    s.set('NOCHEH_MENU_HIDDEN', hiddenPages(saved).join(',') === next ? saved : next);
  };
  const setting = (key: string, on: string) => (s.data ? s.saved(key) === on : null);

  return (
    <>
      <Section aria-labelledby="feature-parts-title">
        <SectionHeader
          id="feature-parts-title"
          title="Parts of Nocheh"
          description="What this install uses. A part with more settings is switched on its own page, linked on the right."
        />
        <div className="border-t">
          <SettingRow
            htmlFor="feature-auto-update"
            title={
              <>
                Update tasks from group messages
                <Unsaved show={changed('auto_update')} />
              </>
            }
            description="Nocheh reads each message, edit and reaction in a project’s groups, and the pushes and pull requests of its code when that is connected, and keeps that project’s tasks current. It sends no message for this."
          >
            <div className="flex sm:justify-end">
              <Switch
                id="feature-auto-update"
                aria-label="Update tasks from group messages"
                checked={flag('auto_update')}
                disabled={!tasks.data || s.busy}
                onCheckedChange={on => setFlag('auto_update', on)}
              />
            </div>
          </SettingRow>
          <SettingRow
            htmlFor="feature-topic-names"
            title={
              <>
                Stage in Telegram topic names
                <Unsaved show={changed('topic_names')} />
              </>
            }
            description="A topic you track gets its stage at the end of its name, such as “Login page · Review”."
          >
            <div className="flex sm:justify-end">
              <Switch
                id="feature-topic-names"
                aria-label="Stage in Telegram topic names"
                checked={flag('topic_names')}
                disabled={!tasks.data || s.busy}
                onCheckedChange={on => setFlag('topic_names', on)}
              />
            </div>
          </SettingRow>
          <SettingRow
            title="Long-term memory"
            description="Nocheh learns from the chats you allow and remembers across them."
          >
            <State
              on={memory.data ? memory.data.connection.attached : null}
              text={memory.data?.connection.attached ? 'Connected' : 'Not connected'}
              where={{label: 'Memory › Long-term memory', href: href('memory', {view: 'longterm'})}}
            />
          </SettingRow>
          <SettingRow
            title="Secret check"
            description="Passwords and keys in a message are hidden before the assistant reads it."
          >
            <State on={setting('NOCHEH_GUARD_MODE', 'on')} where={settingsTab('privacy')} />
          </SettingRow>
          <SettingRow title="Telegram" description="Nocheh receives and answers messages through your bot.">
            <State on={setting('TELEGRAM_ENABLED', 'true')} where={settingsTab('telegram')} />
          </SettingRow>
          <SettingRow title="WhatsApp" description="Nocheh answers on WhatsApp from a spare number.">
            <State on={setting('WHATSAPP_ENABLED', 'true')} where={settingsTab('whatsapp')} />
          </SettingRow>
          <SettingRow title="Machines" description="Your own machines that jobs you approve can work on over SSH.">
            <State on={machines.data ? machines.data.enabled : null} where={settingsTab('machines')} />
          </SettingRow>
          <SettingRow
            title="Acting without asking"
            description="Whether Nocheh does what you ask in your private chat without a separate yes."
          >
            <State
              on={freedom.data ? freedom.data.mode === 'owner_requests_execute' : null}
              text={freedom.data?.mode === 'owner_requests_execute' ? 'Do what I ask' : 'Ask me first'}
              where={settingsTab('assistant')}
            />
          </SettingRow>
        </div>
      </Section>
      <Section aria-labelledby="feature-menu-title">
        <SectionHeader
          id="feature-menu-title"
          title={
            <>
              Pages in the menu
              <Unsaved show={s.changed('NOCHEH_MENU_HIDDEN')} />
            </>
          }
          description="A page you don’t use can leave the menu. Hiding a page turns nothing off: its work goes on, and search and links still open it."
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
        <div className="overflow-hidden border-t">
          <div className="-mt-px grid sm:grid-cols-2">
            {menuPages.map(page => (
              <SettingRow
                key={page}
                className="first:border-t sm:odd:border-r"
                htmlFor={'feature-page-' + page}
                title={pageTitles[page]}
                description={pageText[page]}
              >
                <div className="flex sm:justify-end">
                  <Switch
                    id={'feature-page-' + page}
                    aria-label={`Show ${pageTitles[page]} in the menu`}
                    checked={!hidden.includes(page)}
                    disabled={s.busy}
                    onCheckedChange={on => hide(on ? hidden.filter(item => item !== page) : [...hidden, page])}
                  />
                </div>
              </SettingRow>
            ))}
          </div>
        </div>
      </Section>
    </>
  );
}
