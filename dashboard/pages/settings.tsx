/** Settings: short sections, each a tab in the address. Every edit is saved from the bottom save bar. */
import {useSettings} from '../lib/settings';
import {useView} from '../lib/navigation';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {Section} from '../ui/section';
import {LoadError, LoadingRows} from '../ui/states';
import {Page, Tabs} from '../ui/page';
import {ModelSettings} from './settings/models';
import {TelegramSettings, UnsavedDot, telegramKeys} from './settings/telegram';
import {WhatsAppSettings, whatsappKeys} from './settings/whatsapp';
import {SpeedSettings, speedKeys} from './settings/speed';
import {PrivacySettings, privacyKeys} from './settings/privacy';
import {AssistantSettings} from './settings/assistant';
import {TaskSettingsPanel} from './settings/tasks';
import {GeneralSettings} from './settings/general';
import {FeatureSettings, featureKeys} from './settings/features';
import {MachineSettings} from './settings/machines';
import {AdvancedSettings, advancedKeys} from './settings/advanced';
import {loadSettings} from '../lib/settings';

const views = tabIds('settings');
const labels = pageTabs.settings;
const modelKey = (key: string) =>
  /^NOCHEH_(PROVIDER|MODEL|PROVIDERS|PROVIDER_KEYS|(REPLY|MEMORY|GUARD|EMBEDDING)_(PROVIDER|MODEL))$/.test(key) ||
  key === 'OPENAI_API_KEY' ||
  key === 'ANTHROPIC_API_KEY';

export default function Settings() {
  const [view, setView] = useView(views);
  const settings = useSettings();
  const edited = Object.keys(settings.changes);
  const sectionOf = (key: string): (typeof views)[number] =>
    modelKey(key)
      ? 'models'
      : featureKeys.includes(key)
        ? 'features'
        : telegramKeys.includes(key)
          ? 'telegram'
          : whatsappKeys.includes(key)
            ? 'whatsapp'
            : speedKeys.includes(key)
              ? 'speed'
              : privacyKeys.includes(key)
                ? 'privacy'
                : advancedKeys(settings.data).includes(key)
                  ? 'advanced'
                  : 'telegram';
  const editedIn = new Set(edited.map(sectionOf));

  let body: React.ReactNode;
  if (view === 'general') body = <GeneralSettings />;
  else if (view === 'assistant') body = <AssistantSettings />;
  else if (view === 'tasks') body = <TaskSettingsPanel />;
  else if (view === 'machines') body = <MachineSettings />;
  else if (!settings.data)
    body = settings.error ? (
      <LoadError what="settings" onRetry={() => void loadSettings()} />
    ) : (
      <Section>
        <LoadingRows rows={4} />
      </Section>
    );
  else
    body = (
      <>
        {settings.error && <LoadError what="the latest settings" onRetry={() => void loadSettings()} />}
        {view === 'features' && <FeatureSettings />}
        {view === 'telegram' && <TelegramSettings />}
        {view === 'whatsapp' && <WhatsAppSettings />}
        {view === 'models' && <ModelSettings />}
        {view === 'speed' && <SpeedSettings />}
        {view === 'privacy' && <PrivacySettings />}
        {view === 'advanced' && <AdvancedSettings />}
      </>
    );

  return (
    <Page
      saveable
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
                <UnsavedDot show={editedIn.has(id)} />
              </>
            ),
          }))}
        />
      }
    >
      {body}
    </Page>
  );
}
