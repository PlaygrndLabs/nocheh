/**
 * The two ways long-term memory hides facts, both off by default; a hidden fact can be brought back. "Hide replaced
 * facts" is Honcho's own clean-up, its dreams (ADR-0298), on Memory › Long-term memory › Clean up: saved with the page
 * and applied by restarting long-term memory. "Hide unused facts" is Nocheh's own rule (ADR-0299), on Memory › Facts:
 * saved at once in its dialog.
 */
import {useState} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {useResource} from '../../lib/resource';
import {useSettings} from '../../lib/settings';
import {Action} from '../../ui/action';
import {FormField} from '../../ui/form';
import {Section, SectionHeader} from '../../ui/section';
import {ToggleCard} from '../../ui/setting';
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

export function RetireOldFactsCard() {
  const s = useSettings();
  const field = s.field(retireKey);
  if (!field) return null;
  return (
    <ToggleCard
      id="memory-retire-old-facts"
      title="Hide replaced facts"
      label="Hide replaced facts"
      badge={<Unsaved show={s.changed(retireKey)} />}
      description={
        <>
          Honcho’s own clean-up. It rereads what it learned and hides a fact once a newer one replaces it, such as
          “lives in Paris” after “moved to Berlin”. A hidden fact is not deleted; bring it back from Hidden facts.
          <span className="mt-1 block">
            Costs extra: up to about 22 memory-model calls a run, at most every 8 hours, counted in the memory thinking
            limit.
          </span>
        </>
      }
      checked={s.value(retireKey) === 'true'}
      disabled={s.busy}
      onChange={on => s.set(retireKey, on ? 'true' : 'false')}
    />
  );
}

/** Nocheh's own rule for long-term memory's facts, on Memory › Facts. */
export function HideUnusedCard() {
  const rule = useResource<CleanUp>('/memory/clean-up', 60000);
  const [editing, setEditing] = useState(false);
  const data = rule.data;
  if (!data) return null;
  const days = data.hide_unused_days;
  const waiting = days !== null && data.starts_at !== null && Date.parse(data.starts_at) > Date.now();
  return (
    <Section>
      <SectionHeader
        title="Hide unused facts"
        description="Nocheh’s own rule for facts in long-term memory, off until you turn it on. It hides a fact when no reply used it and no chat mentioned it again for the number of days you choose. Free: it only compares dates, once a day. Hidden facts are listed under Long-term memory › Clean up, where you can bring them back."
      />
      <div className="flex items-start justify-between gap-4 border-t px-4 py-4">
        <p className="min-w-0 text-sm">
          {days === null ? 'Off' : `On: after ${days.toLocaleString()} days`}
          {waiting && (
            <span className="text-muted-foreground">
              {' '}
              · Nocheh started counting on {day(data.tracking_since)}, so nothing is hidden before{' '}
              {day(data.starts_at!)}
            </span>
          )}
          {!waiting && days !== null && data.last_hidden !== null && data.swept_at && (
            <span className="text-muted-foreground">
              {' '}
              · Last check {day(data.swept_at)}: {data.last_hidden.toLocaleString()} hidden
            </span>
          )}
        </p>
        <div className="shrink-0">
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            Change
          </Button>
        </div>
      </div>
      <Dialog
        open={editing}
        onOpenChange={setEditing}
        title="Hide unused facts"
        description="A fact counts as used when a reply used it or a chat mentioned it again. Hidden facts are kept, and you can bring them back."
      >
        <HideUnusedForm rule={data} onSaved={() => setEditing(false)} />
      </Dialog>
    </Section>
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
