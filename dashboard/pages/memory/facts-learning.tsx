/**
 * The owner's switch for Nocheh's own learning (ADR-0422), on Memory › Facts: saved at once. Off, new messages are
 * learned by long-term memory only; Facts and People facts already saved stay as they are.
 */
import {useResource} from '../../lib/resource';
import {ToggleCard} from '../../ui/setting';
import {Notice} from '../../ui/states';
import {useFeedback} from '../../ui/overlay';
import {useCommand} from './shared';

export type FactsLearning = {enabled: boolean; changed_at: string | null; revision: number};

const day = (value: string) => new Date(value).toLocaleDateString(undefined, {dateStyle: 'medium'});

export function FactsLearningCard() {
  const setting = useResource<FactsLearning>('/memory/facts-learning', 60000);
  const feedback = useFeedback();
  const command = useCommand();
  const data = setting.data;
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
      <ToggleCard
        id="memory-facts-learning"
        title="Learn Facts and People facts"
        label="Learn Facts and People facts"
        description="Nocheh asks the model about each new message and saves what it learns here and on People, with “Remember?” cards for new people. Long-term memory learns every message either way, and replies read long-term memory."
        offText={
          <>
            Off{data.changed_at ? ` since ${day(data.changed_at)}` : ''}: new messages are learned by long-term memory
            only. Facts and People facts already saved stay, and notes reviews read only the rules you wrote. Costs
            nothing while off.
          </>
        }
        checked={data.enabled}
        disabled={command.busy}
        onChange={on => void save(on)}
      />
      {command.error && (
        <Notice tone="bad" className="mt-2">
          {command.error}
        </Notice>
      )}
    </>
  );
}
