/**
 * The owner's switch for Nocheh's own learning (ADR-0422), a row of Long-term memory › Learning and clean-up: saved at
 * once. Off, new messages are learned by long-term memory only; Facts and People facts already saved stay as they are.
 */
import {Switch} from '@/components/ui/switch';
import {useResource} from '../../lib/resource';
import {SettingRow} from '../../ui/setting';
import {Notice} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {useCommand} from './shared';

type FactsLearning = {enabled: boolean; changed_at: string | null; revision: number};

export const useFactsLearning = () => useResource<FactsLearning>('/memory/facts-learning', 60000);

/** "Off since Dec 24, 2026", for the switch and for the list that stopped growing. */
export const offSince = (learning: {changed_at: string | null}) =>
  'Off' +
  (learning.changed_at
    ? ' since ' + new Date(learning.changed_at).toLocaleDateString(undefined, {dateStyle: 'medium'})
    : '');

export function FactsLearningRow() {
  const {data} = useFactsLearning();
  const feedback = useFeedback();
  const command = useCommand();
  if (!data) return null;
  const save = async (enabled: boolean) => {
    const result = await command.run<FactsLearning>('/memory/facts-learning', {
      enabled,
      expected_revision: data.revision,
    });
    if (result)
      feedback.toast(
        result.enabled
          ? 'New messages are learned into Facts and People facts again.'
          : 'New messages are learned by long-term memory only.',
      );
  };
  return (
    <>
      <SettingRow
        title="Learn Facts and People facts"
        htmlFor="memory-facts-learning"
        description={
          data.enabled
            ? 'Beside long-term memory, which learns every message either way, Nocheh asks the model about each new message and keeps its own list of facts and people, with “Remember?” cards.'
            : `${offSince(data)}: new messages are learned by long-term memory only. Facts and People facts already saved stay, and notes reviews read only the rules you wrote. Costs nothing while off.`
        }
      >
        <Switch
          id="memory-facts-learning"
          aria-label="Learn Facts and People facts"
          checked={data.enabled}
          disabled={command.busy}
          onCheckedChange={on => void save(on)}
        />
      </SettingRow>
      {command.error && (
        <Notice tone="bad" className="mx-4 mb-3.5">
          {command.error}
        </Notice>
      )}
    </>
  );
}
