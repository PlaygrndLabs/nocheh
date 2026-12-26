/** Settings › General: the owner's time zone, the dashboard's theme, what this install uses and the pages of its menu. */
import {useMemo, useState} from 'react';
import {Button} from '@/components/ui/button';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {apiPost} from '../../lib/api';
import {useDraftSource} from '../../lib/drafts';
import {refreshResources, useResource} from '../../lib/resource';
import {setTheme, themeNames, useTheme, type Theme} from '../../lib/theme';
import {Segmented} from '../../ui/form';
import {Section} from '../../ui/section';
import {SettingRow} from '../../ui/setting';
import {LoadError, LoadingRows} from '../../ui/states';
import {MenuPages, Parts} from './parts';
import {Unsaved} from './telegram';

export function knownZones(): string[] {
  try {
    return (Intl as unknown as {supportedValuesOf(key: string): string[]}).supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
}

export const zoneName = (zone: string) => zone.replace(/_/g, ' ');

/**
 * The owner's one time zone (ADR-0312): task dates and reminders, new schedules, quiet hours, the day each chat starts
 * afresh and the daily backup all follow it. It is saved from the bottom save bar like every other setting.
 */
function OwnerTimeZone() {
  const {data, error} = useResource<{time_zone: string}>('/tasks/settings');
  const [choice, setChoice] = useState<string | null>(null);
  const saved = data?.time_zone;
  const selected = choice ?? saved;
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = useMemo(
    () => [...new Set(['UTC', ...knownZones(), ...(saved ? [saved] : []), ...(device ? [device] : [])])].sort(),
    [saved, device],
  );
  useDraftSource({
    id: 'owner-time-zone',
    labels: saved && selected && selected !== saved ? ['Your time zone'] : [],
    save: async () => {
      if (!selected) return;
      try {
        await apiPost('/tasks/time-zone', {time_zone: selected});
        setChoice(null);
        await refreshResources();
      } catch {
        throw new Error('Couldn’t save your time zone.');
      }
    },
    discard: () => setChoice(null),
  });
  const pick = (zone: string) => setChoice(zone === saved ? null : zone);
  return (
    <SettingRow
      htmlFor="owner-time-zone"
      title={
        <>
          Your time zone
          <Unsaved show={!!saved && selected !== saved} />
        </>
      }
      description="Task dates, reminders, new schedules, quiet hours and the daily backup follow it."
      more="Each chat’s new day starts at 4 AM in it. Schedules already set keep the time zone they were set in. Members can choose their own for their private chat. You can also tell Nocheh yours in your private chat."
    >
      {error && !data ? (
        <LoadError what="your time zone" />
      ) : !saved || !selected ? (
        <LoadingRows rows={1} />
      ) : (
        <div className="space-y-1.5">
          <NativeSelect
            id="owner-time-zone"
            aria-label="Your time zone"
            value={selected}
            onChange={event => pick(event.target.value)}
          >
            {zones.map(zone => (
              <NativeSelectOption key={zone} value={zone}>
                {zoneName(zone)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {device && device !== selected && (
            <Button size="sm" variant="ghost" onClick={() => pick(device)}>
              Use this device’s ({zoneName(device)})
            </Button>
          )}
        </div>
      )}
    </SettingRow>
  );
}

/** The dashboard's light or dark look. It changes at once, only in this browser, so it needs no saving. */
function DashboardTheme() {
  const theme = useTheme();
  return (
    <SettingRow
      title="Theme"
      description="For the dashboard in this browser; it changes at once. The mini app has its own, under More."
    >
      <div id="dashboard-theme">
        <Segmented<Theme>
          label="Theme"
          value={theme}
          onChange={setTheme}
          options={(Object.keys(themeNames) as Theme[]).map(value => ({value, label: themeNames[value]}))}
        />
      </div>
    </SettingRow>
  );
}

export function GeneralSettings() {
  return (
    <>
      <Section aria-label="Time zone and theme">
        <OwnerTimeZone />
        <DashboardTheme />
      </Section>
      <Parts />
      <MenuPages />
    </>
  );
}
