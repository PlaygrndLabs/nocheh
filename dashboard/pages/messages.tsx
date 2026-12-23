/**
 * Messages: find any message Nocheh has kept, see the original, and control
 * the copy the assistant may use. Old Telegram chats are imported here too.
 */
import {useParam, useView} from '../lib/navigation';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {useLiveResources} from '../lib/resource';
import {setParams} from '../lib/routes';
import {StatusBadge} from '../ui/status';
import {Page, Tabs} from '../ui/page';
import {MessageDrawer} from './messages/detail';
import {ImportView} from './messages/import';
import {MessageListView} from './messages/list';

const views = tabIds('messages');

export default function Messages() {
  const [view, setView] = useView(views);
  const source = useParam('source');
  // New and changed messages appear without a reload; the open search, filters, page and message stay as they are.
  const live = useLiveResources(
    [],
    ['/data', '/search', '/scopes', '/events/', '/sources/', '/guards/', '/derivatives/'],
  );
  return (
    <Page
      title="Messages"
      description="Every message Nocheh has kept, exactly as received, and the copy the assistant reads."
      actions={
        live === 'reconnecting' && (
          <StatusBadge tone="warn" dot>
            Live updates paused
          </StatusBadge>
        )
      }
      tabs={
        <Tabs
          label="Messages views"
          value={view}
          onChange={setView}
          tabs={[
            {id: 'messages', label: pageTabs.messages.messages},
            {id: 'import', label: pageTabs.messages.import},
          ]}
        />
      }
    >
      {view === 'messages' ? <MessageListView onOpen={id => setParams({source: id})} /> : <ImportView />}
      <MessageDrawer id={source} onClose={() => setParams({source: null})} onOpen={id => setParams({source: id})} />
    </Page>
  );
}
