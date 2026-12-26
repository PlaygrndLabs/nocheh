/**
 * Chats: every chat Nocheh is in, and what each one may do. The chats are a tree of groups and their topics; a chat opens
 * in its place, with the path back up to its group, its project and the list.
 */
import {useParam, useView} from '../lib/navigation';
import {pageTabs, tabIds} from '../lib/page-tabs';
import {LoadError, Notice} from '../ui/states';
import {Page, Tabs} from '../ui/page';
import {loadSettings} from '../lib/settings';
import {ChatList, ChatSummary} from './chats/chat-list';
import {ChatDetail} from './chats/detail';
import {telegramSettingsHref, useTelegram} from './chats/shared';
import {SharingView} from './chats/sharing';

const views = tabIds('chats');

export default function ChatsPage() {
  const [view, setView] = useView(views);
  const telegram = useTelegram();
  // An open chat is a page of its own: the list's words and tabs are about the list.
  const chat = useParam('chat');
  const open = view === 'chats' && !!chat;
  return (
    <Page
      saveable={open}
      title="Chats"
      description={!open && view === 'chats' && <ChatSummary />}
      tabs={
        !open && (
          <Tabs
            label="Chats"
            value={view}
            onChange={setView}
            tabs={[
              {id: 'chats', label: pageTabs.chats.chats},
              {id: 'rules', label: pageTabs.chats.rules},
            ]}
          />
        )
      }
    >
      {telegram.error && !telegram.loaded && <LoadError what="Telegram settings" onRetry={() => void loadSettings()} />}
      {telegram.loaded && !telegram.enabled && (
        <Notice
          tone="warn"
          title="Telegram is off"
          action={
            <a href={telegramSettingsHref} className="text-sm link font-medium">
              Settings › Telegram
            </a>
          }
        >
          Nocheh isn’t answering in any chat until you turn it on.
        </Notice>
      )}
      {view === 'rules' ? (
        <SharingView />
      ) : chat ? (
        <ChatDetail key={chat} space={chat} telegram={telegram} />
      ) : (
        <ChatList />
      )}
    </Page>
  );
}
