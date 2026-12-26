/** Settings › Advanced: how much Nocheh does at once, then the settings that have no other place. */
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {useSettings, type SettingsView} from '../../lib/settings';
import {settingLabel, settingLabels} from '../../lib/setting-labels';
import {SecretInput} from '../../ui/form';
import {Section, SectionHeader} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {Unsaved, telegramKeys} from './telegram';
import {whatsappKeys} from './whatsapp';
import {SpeedSettings, speedKeys} from './speed';
import {privacyKeys} from './privacy';
import {modelKeys} from './models';
import {menuKeys} from './parts';
import {retireKey} from '../memory/retire-old-facts';

/** Settings with a place of their own, on another tab or page, or in the Speed card here. */
const placed = [...telegramKeys, ...whatsappKeys, ...modelKeys, ...speedKeys, ...privacyKeys, ...menuKeys, retireKey];

/** Editable settings that have no section of their own. */
export function advancedKeys(data: SettingsView | null): string[] {
  return (data?.fields ?? []).filter(field => field.editable && !placed.includes(field.key)).map(field => field.key);
}

export function AdvancedSettings() {
  const s = useSettings();
  const keys = advancedKeys(s.data);
  return (
    <>
      <SpeedSettings />
      {keys.length > 0 && <OtherSettings keys={keys} />}
    </>
  );
}

function OtherSettings({keys}: {keys: string[]}) {
  const s = useSettings();
  return (
    <Section>
      <SectionHeader title="Rarely needed" description="Change these only if you know what they do." />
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
