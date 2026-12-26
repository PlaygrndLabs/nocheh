/**
 * The two ways long-term memory hides facts, both off by default and kept apart as the owner chose (ADR-0299); a hidden
 * fact can be brought back from Facts › Hidden. "Hide replaced facts" is Honcho's own clean-up, its dreams (ADR-0298):
 * a row of Long-term memory › Learning and clean-up, saved with the page and applied by restarting long-term memory.
 * "Hide unused facts" is Nocheh's own rule: a row of Facts › Hidden, saved at once in its dialog.
 */
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {useResource} from '../../lib/resource';
import {useSettings} from '../../lib/settings';
import {Action} from '../../ui/action';
import {FormField} from '../../ui/form';
import {SettingRow} from '../../ui/setting';
import {Notice} from '../../ui/states';
import {Dialog, useFeedback} from '../../ui/overlay';
import {Unsaved} from '../settings/telegram';
import {useCommand} from './shared';

export const retireKey = 'NOCHEH_MEMORY_RETIRE_OLD_FACTS';

export type CleanUp = {
  hide_unused_days: number | null;
  tracking_since: string;
  starts_at: string | null;
  swept_at: string | null;
  last_hidden: number | null;
  revision: number;
};

const day = (value: string) => new Date(value).toLocaleDateString(undefined, {dateStyle: 'medium'});

export function RetireOldFactsRow() {
  const s = useSettings();
  const field = s.field(retireKey);
  if (!field) return null;
  return (
    <SettingRow
      title={
        <>
          Hide replaced facts <Unsaved show={s.changed(retireKey)} />
        </>
      }
      htmlFor="memory-retire-old-facts"
      description="Honcho’s own clean-up: it hides a fact once a newer one replaces it. Costs extra: up to about 22 memory-model calls a run, at most every 8 hours, counted in the memory thinking limit."
    >
      <Switch
        id="memory-retire-old-facts"
        aria-label="Hide replaced facts"
        checked={s.value(retireKey) === 'true'}
        disabled={s.busy}
        onCheckedChange={on => s.set(retireKey, on ? 'true' : 'false')}
      />
    </SettingRow>
  );
}

export function HideUnusedRow() {
  const rule = useResource<CleanUp>('/memory/clean-up', 60000);
  const [editing, setEditing] = useState(false);
  const data = rule.data;
  if (!data) return null;
  const days = data.hide_unused_days;
  const waiting = days !== null && data.starts_at !== null && Date.parse(data.starts_at) > Date.now();
  const last =
    waiting || days === null || data.last_hidden === null || !data.swept_at
      ? ''
      : ` Last check ${day(data.swept_at)}: ${data.last_hidden.toLocaleString()} hidden.`;
  return (
    <SettingRow
      title="Hide unused facts"
      htmlFor="memory-hide-unused"
      description={
        'Nocheh’s own rule: it hides a fact no reply used and no chat mentioned again for the days you choose. Free: it only compares dates, once a day.' +
        (waiting
          ? ` Nocheh started counting on ${day(data.tracking_since)}, so nothing is hidden before ${day(data.starts_at!)}.`
          : last)
      }
    >
      <div className="flex items-center gap-3 sm:justify-end">
        <span className="text-sm text-muted-foreground">
          {days === null ? 'Off' : `After ${days.toLocaleString()} days`}
        </span>
        <Button
          id="memory-hide-unused"
          variant="outline"
          size="sm"
          aria-label="Change Hide unused facts"
          onClick={() => setEditing(true)}
        >
          Change
        </Button>
      </div>
      <Dialog
        open={editing}
        onOpenChange={setEditing}
        title="Hide unused facts"
        description="A fact counts as used when a reply used it or a chat mentioned it again. Hidden facts are kept, and you can bring them back."
      >
        <HideUnusedForm rule={data} onSaved={() => setEditing(false)} />
      </Dialog>
    </SettingRow>
  );
}

function HideUnusedForm({rule, onSaved}: {rule: CleanUp; onSaved: () => void}) {
  const feedback = useFeedback();
  const command = useCommand();
  const saved = rule.hide_unused_days;
  const [on, setOn] = useState(saved !== null);
  const [value, setValue] = useState(String(saved ?? 180));
  const [problem, setProblem] = useState('');
  const changed = on !== (saved !== null) || (on && value.trim() !== String(saved));
  const save = async () => {
    setProblem('');
    let days: number | null = null;
    if (on) {
      days = /^\d{1,4}$/.test(value.trim()) ? Number(value.trim()) : NaN;
      if (!(days >= 30 && days <= 3650)) return setProblem('Enter a number of days from 30 to 3650.');
    }
    const result = await command.run<CleanUp>('/memory/clean-up', {
      hide_unused_days: days,
      expected_revision: rule.revision,
    });
    if (result) {
      feedback.toast(
        result.hide_unused_days === null
          ? 'Unused facts are no longer hidden.'
          : `Facts unused for ${result.hide_unused_days} days will be hidden.`,
      );
      onSaved();
    }
  };
  return (
    <form
      className="space-y-3"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex items-center gap-3">
        <Switch
          id="hide-unused-on"
          checked={on}
          aria-label="Hide unused facts"
          onCheckedChange={checked => {
            setOn(checked);
            setProblem('');
            command.clear();
          }}
        />
        <label htmlFor="hide-unused-on" className="text-sm">
          Hide unused facts
        </label>
      </div>
      {on && (
        <FormField
          label="Days without use"
          htmlFor="hide-unused-days"
          error={problem}
          hint={`From 30 to 3650. Nocheh started counting on ${day(rule.tracking_since)}, so it hides nothing until that many days have passed.`}
        >
          <Input
            id="hide-unused-days"
            inputMode="numeric"
            className="w-28"
            value={value}
            onChange={event => {
              setValue(event.target.value);
              setProblem('');
              command.clear();
            }}
          />
        </FormField>
      )}
      <Action type="submit" busy={command.busy} disabled={!changed}>
        Save
      </Action>
      {command.error && <Notice tone="bad">{command.error}</Notice>}
    </form>
  );
}
