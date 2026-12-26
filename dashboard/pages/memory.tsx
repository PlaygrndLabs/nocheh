/**
 * Memory: what Nocheh knows, and correcting it. The facts replies use, the
 * people it knows, the assistant's own notes, and the service that learns.
 */
import {useView} from '../lib/navigation';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {Page, Tabs} from '../ui/page';
import {Facts} from './memory/facts';
import {LongTerm} from './memory/longterm';
import {Notes} from './memory/notes';
import {People} from './memory/people';

const views = tabIds('memory');
const labels = pageTabs.memory;

export default function Memory() {
  const [view, setView] = useView(views);
  return (
    <Page
      title="Memory"
      description="What Nocheh knows, and correcting it."
      tabs={<Tabs label="Memory" tabs={views.map(id => ({id, label: labels[id]}))} value={view} onChange={setView} />}
    >
      {view === 'facts' && <Facts />}
      {view === 'people' && <People />}
      {view === 'notes' && <Notes />}
      {view === 'longterm' && <LongTerm />}
    </Page>
  );
}
