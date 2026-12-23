import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {useSettings, type SettingsView} from '../../lib/settings';
import {settingLabel, settingLabels} from '../../lib/setting-labels';
import {SecretInput} from '../../ui/form';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Unsaved, telegramKeys} from './telegram';
import {whatsappKeys} from './whatsapp';
import {speedKeys} from './speed';
import {privacyKeys} from './privacy';
import {retireKey} from '../memory/retire-old-facts';
import {featureKeys} from './features';

const modelKey = (key: string) =>
  /^NOCHEH_(PROVIDER|MODEL|PROVIDERS|PROVIDER_KEYS|(REPLY|MEMORY|GUARD|EMBEDDING)_(PROVIDER|MODEL))$/.test(key) ||
  key === 'OPENAI_API_KEY' ||
  key === 'ANTHROPIC_API_KEY';

/** Editable settings that have no section of their own. */
export function advancedKeys(data: SettingsView | null): string[] {
  return (data?.fields ?? [])
    .filter(
      f =>
        f.editable &&
        !modelKey(f.key) &&
        ![...telegramKeys, ...whatsappKeys, ...speedKeys, ...privacyKeys, ...featureKeys, retireKey].includes(f.key),
    )
    .map(f => f.key);
}

export function AdvancedSettings() {
  const s = useSettings();
  const keys = advancedKeys(s.data);
  return (
    <Section>
      <SectionHeader title="Advanced" description="Rarely needed. Change these only if you know what they do." />
      <div className="border-t">
        {keys.map(key => {
          const field = s.field(key)!;
          return (
            <SettingRow
              key={key}
              htmlFor={'adv-' + key}
              title={
                <>
                  {settingLabel(key)}
                  <Unsaved show={s.changed(key)} />
                </>
              }
              description={
                settingLabels[key] || (field.secret && field.configured) ? (
                  <>
                    {settingLabels[key] && <code className="text-xs">{key}</code>}
                    {field.secret && field.configured && (
                      <span className="block">A value is saved. Leave it blank to keep it.</span>
                    )}
                  </>
                ) : undefined
              }
            >
              {['true', 'false'].includes(s.saved(key)) ? (
                <div className="flex sm:justify-end">
                  <Switch
                    id={'adv-' + key}
                    aria-label={settingLabel(key)}
                    checked={s.value(key) === 'true'}
                    disabled={s.busy}
                    onCheckedChange={on => s.set(key, on ? 'true' : 'false')}
                  />
                </div>
              ) : field.secret ? (
                <SecretInput
                  id={'adv-' + key}
                  saved={field.configured}
                  value={s.value(key)}
                  disabled={s.busy}
                  onChange={e => s.set(key, e.target.value)}
                />
              ) : (
                <Input
                  id={'adv-' + key}
                  type="text"
                  autoComplete="off"
                  value={s.value(key)}
                  disabled={s.busy}
                  onChange={e => s.set(key, e.target.value)}
                />
              )}
            </SettingRow>
          );
        })}
      </div>
    </Section>
  );
}
