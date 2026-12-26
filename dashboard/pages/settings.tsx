/** Settings: short sections, each a tab in the address. Every edit is saved from the page's one Save, at the top. */
import {DraftTab, useDraftSources} from '../lib/drafts';
import {loadSettings, useSettings} from '../lib/settings';
import {useView} from '../lib/navigation';
import {pageTabs, tabIds, type TabId} from '../lib/page-tabs';
import {Section} from '../ui/section';
import {LoadError, LoadingRows} from '../ui/states';
import {Page, Tabs} from '../ui/page';
import {ModelSettings, modelKeys} from './settings/models';
import {TelegramSettings, UnsavedDot, telegramKeys} from './settings/telegram';
import {WhatsAppSettings, whatsappKeys} from './settings/whatsapp';
import {speedKeys} from './settings/speed';
import {PrivacySettings, privacyKeys} from './settings/privacy';
import {AssistantSettings} from './settings/assistant';
import {TaskSettingsPanel} from './settings/tasks';
import {GeneralSettings} from './settings/general';
import {menuKeys} from './settings/parts';
import {MachineSettings} from './settings/machines';
import {AdvancedSettings, advancedKeys} from './settings/advanced';

type View = TabId<'settings'>;
const views = tabIds('settings');
const labels = pageTabs.settings;
/** The settings of `.env` each tab edits; Advanced also has those with no other place. */
const tabKeys: Partial<Record<View, string[]>> = {
  general: menuKeys,
  telegram: telegramKeys,
  whatsapp: whatsappKeys,
  models: modelKeys,
  privacy: privacyKeys,
};

function Tab({view}: {view: View}) {
  const settings = useSettings();
  if (view === 'general') return <GeneralSettings />;
  if (view === 'assistant') return <AssistantSettings />;
  if (view === 'tasks') return <TaskSettingsPanel />;
  if (view === 'machines') return <MachineSettings />;
  if (!settings.data)
    return settings.error ? (
      <LoadError what="settings" onRetry={() => void loadSettings()} />
    ) : (
      <Section>
        <LoadingRows rows={4} />
      </Section>
    );
  return (
    <>
      {settings.error && <LoadError what="the latest settings" onRetry={() => void loadSettings()} />}
      {view === 'telegram' && <TelegramSettings />}
      {view === 'whatsapp' && <WhatsAppSettings />}
      {view === 'models' && <ModelSettings />}
      {view === 'privacy' && <PrivacySettings />}
      {view === 'advanced' && <AdvancedSettings />}
    </>
  );
}

export default function Settings() {
  const [view, setView] = useView(views);
  const settings = useSettings();
  const drafts = useDraftSources();
  const keysOf = (id: View) =>
    id === 'advanced' ? [...speedKeys, ...advancedKeys(settings.data)] : (tabKeys[id] ?? []);
  const drafted = (id: View) => drafts.some(draft => draft.tab === id);

  return (
    <Page
      // Machines saves each change at once, so there Save shows only for what waits on another tab.
      saveable={view !== 'machines'}
      title="Settings"
      tabs={
        <Tabs
          label="Settings sections"
          value={view}
          onChange={setView}
          tabs={views.map(id => ({
            id,
            label: (
              <>
                {labels[id]}
                <UnsavedDot show={drafted(id) || keysOf(id).some(key => settings.changed(key))} />
              </>
            ),
          }))}
        />
      }
    >
      {/* Edits of `.env` settings wait in the settings store. Other forms hold their own, so a tab with such an edit
          stays on the page, hidden, until it is saved or discarded. */}
      {views
        .filter(id => id === view || drafted(id))
        .map(id => (
          <div key={id} hidden={id !== view} className="space-y-4">
            <DraftTab value={id}>
              <Tab view={id} />
            </DraftTab>
          </div>
        ))}
    </Page>
  );
}
