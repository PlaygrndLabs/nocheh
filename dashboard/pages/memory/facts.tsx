/**
 * Memory › Facts: the facts replies use, the ones hidden from them, and the list Nocheh saves itself while its own
 * learning is on. Which of the three shows is in the address (`list=`), and a link to one saved fact or to a project's
 * facts opens the last.
 */
import {useParam} from '../../lib/navigation';
import {useResource} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {Segmented} from '../../ui/form';
import {useFactsLearning} from './facts-learning';
import {HiddenFacts} from './hidden-facts';
import {LongTermFacts} from './longterm-facts';
import {SavedFacts, type Learned} from './saved-facts';

type List = 'used' | 'hidden' | 'saved';

export function Facts() {
  const named = useParam('list');
  const project = useParam('project'),
    entry = useParam('entry'),
    show = useParam('show');
  const list: List =
    named === 'hidden' ? 'hidden' : named === 'saved' || (!named && (project || entry || show)) ? 'saved' : 'used';
  // While its own learning is off, Nocheh's own list is offered only if it holds something.
  const learning = useFactsLearning();
  const off = learning.data?.enabled === false;
  const kept = useResource<{entries: Learned[]}>(off ? '/learned?after=' : null, 60000);
  const own = list === 'saved' || !!learning.error || learning.data?.enabled || !!kept.data?.entries.length;
  const choice = (
    <Segmented
      label="Which facts"
      value={list}
      onChange={next =>
        setParams({list: next === 'used' ? null : next, project: null, entry: null, show: null, tab: null})
      }
      options={[
        {value: 'used', label: 'In use'},
        {value: 'hidden', label: 'Hidden'},
        ...(own ? [{value: 'saved' as const, label: 'Saved by Nocheh itself'}] : []),
      ]}
    />
  );
  if (list === 'hidden') return <HiddenFacts choice={choice} />;
  if (list === 'saved') return <SavedFacts choice={choice} learning={learning.data} />;
  return <LongTermFacts choice={choice} />;
}
