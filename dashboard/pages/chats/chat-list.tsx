/** The table of every chat: search, private chats, then groups with their topics, ten a page. */
import {useDeferredValue, useState} from 'react';
import {Hash, RefreshCw, Search} from 'lucide-react';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {apiPost} from '../../lib/api';
import {useServedGroups} from '../../lib/chat-directory';
import {refreshResources} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {
  chatError,
  chatName,
  chatStateLabels,
  chatTree,
  kindLabel,
  shortIdLabel,
  type Chat,
} from '../../lib/chats-model';
import {cn} from '../../lib/utils';
import {SearchField} from '../../ui/toolbar';
import {Action} from '../../ui/action';
import {Pager} from '../../ui/pager';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows} from '../../ui/states';
import {Dot} from '../../ui/status';
import {useFeedback} from '../../ui/overlay';
import {useChats} from './shared';

/** Chats on one page of the table. */
const PAGE = 10;

type Listed = {chat: Chat; nested?: boolean; state?: Chat['state']};

/** Every chat in the order the table and the switcher list it: private chats, then each group with its topics. */
function listed(tree: ReturnType<typeof chatTree>): Listed[] {
  return [
    // Where Nocheh stands: your own private chat is on, another person's is off.
    ...tree.privates.map(chat => ({chat, state: chat.owner ? ('active' as const) : ('off' as const)})),
    ...tree.groups.flatMap(({group, topics}) => [
      {chat: group, state: group.state},
      ...topics.map(chat => ({chat, nested: true})),
    ]),
  ];
}

export function ChatList() {
  const [query, setQuery] = useState('');
  const deferred = useDeferredValue(query);
  const {directory, identities, items, more} = useChats(deferred);
  const served = useServedGroups(30000);
  const [refreshing, setRefreshing] = useState(false);
  const [page, setPage] = useState(0);
  const {toast} = useFeedback();

  const rows = listed(chatTree(items, identities.data?.groups ?? [], deferred));
  const last = Math.max(0, Math.ceil(rows.length / PAGE) - 1);
  const current = Math.min(page, last);
  const shown = rows.slice(current * PAGE, (current + 1) * PAGE);
  // Telegram is asked about the groups Nocheh is on in, not the chats this list loaded or found: up to 50 a press, those
  // checked longest ago first, and the answer counts the others not checked in the last hour. When they can't be read,
  // the server decides.
  const canRefresh = served.items.length > 0 || !!served.error;

  const refreshNames = async () => {
    setRefreshing(true);
    try {
      const result = await apiPost<{chats: {chat_id: string}[]; remaining?: number}>('/telegram/chats/refresh', {});
      await refreshResources();
      // An upgraded group answers twice; it is one group.
      const count = new Set(result?.chats?.map(chat => chat.chat_id)).size;
      const remaining = result?.remaining ?? 0;
      // A press checks at most 50, so the toast never says the next one checks them all.
      toast(
        `Checked ${count} ${count === 1 ? 'group' : 'groups'} with Telegram.` +
          (remaining > 0
            ? ` ${remaining} more ${remaining === 1 ? 'hasn’t' : 'haven’t'} been checked in the last hour. Press again to check more.`
            : ''),
      );
    } catch (error) {
      toast(chatError(error), 'bad');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Section>
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <SearchField
          label="Find a chat"
          className="flex-1 basis-64 sm:max-w-sm"
          id="chat-search"
          value={query}
          placeholder="Find a chat by name or Telegram ID"
          onChange={event => {
            setPage(0);
            setQuery(event.target.value);
          }}
        />
        <Action
          variant="ghost"
          size="sm"
          className="text-muted-foreground sm:ml-auto"
          busy={refreshing}
          disabled={!canRefresh}
          title="Asks Telegram for the current group names. Nothing is sent to anyone."
          onClick={() => void refreshNames()}
        >
          {!refreshing && <RefreshCw aria-hidden />}
          {refreshing ? 'Checking with Telegram…' : 'Refresh group names'}
          <span className="sr-only"> (asks Telegram for names; nothing is sent to anyone)</span>
        </Action>
      </div>
      {directory.error && !directory.data && (
        <LoadError className="m-3" what="chats" onRetry={() => void refreshResources()} />
      )}
      {!directory.data && !directory.error && <LoadingRows rows={5} />}
      {directory.data && (
        <>
          {directory.error && <p className="px-4 pt-3 text-xs text-warning">The list may be out of date.</p>}
          {!rows.length ? (
            <EmptyState icon={Search} title={deferred ? 'No chats match' : 'No chats yet'}>
              {deferred
                ? 'Try another name or ID.'
                : 'Message the bot in Telegram, or add it to a group, and the chat shows up here.'}
            </EmptyState>
          ) : (
            <Table stack aria-label="Chats">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Chat</TableHead>
                  <TableHead scope="col">Kind</TableHead>
                  <TableHead scope="col">Nocheh here</TableHead>
                  <TableHead scope="col">Short ID</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map(row => (
                  <Row key={row.chat.space_id} {...row} />
                ))}
              </TableBody>
            </Table>
          )}
          <Pager
            page={current}
            hasNext={current < last}
            onPage={setPage}
            summary={
              more && !deferred
                ? 'Showing the first 100 chats. Search to find others.'
                : rows.length > PAGE
                  ? `${rows.length} chats · page ${current + 1} of ${last + 1}`
                  : undefined
            }
          />
        </>
      )}
    </Section>
  );
}

function Row({chat, nested, state}: Listed) {
  const short = shortIdLabel(chat);
  const none = <span className="text-muted-foreground max-sm:hidden">—</span>;
  return (
    <TableRow>
      <TableCell className="max-w-0 py-2 sm:w-[46%] stacked:w-full stacked:max-w-none">
        <a
          href={'#chats?chat=' + encodeURIComponent(chat.space_id)}
          onClick={event => {
            event.preventDefault();
            setParams({chat: chat.space_id});
          }}
          className={cn('flex min-w-0 items-center gap-2 hover:underline', nested && 'sm:pl-6')}
        >
          {nested && <Hash className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
          <span dir="auto" className={cn('min-w-0 truncate', nested ? 'text-sm' : 'font-medium')}>
            {chatName(chat)}
          </span>
          {chat.closed && <span className="shrink-0 text-xs text-muted-foreground">Closed</span>}
        </a>
      </TableCell>
      <TableCell className="py-2 text-sm whitespace-nowrap text-muted-foreground">
        {nested && chat.parent_name ? (
          <>
            Topic in <span dir="auto">{chat.parent_name}</span>
          </>
        ) : (
          kindLabel(chat)
        )}
      </TableCell>
      <TableCell className="py-2 text-sm whitespace-nowrap">
        {state ? (
          <span className="inline-flex items-center gap-1.5">
            <Dot tone={state === 'active' ? 'good' : 'neutral'} />
            <span className={state === 'active' ? undefined : 'text-muted-foreground'}>{chatStateLabels[state]}</span>
          </span>
        ) : (
          none
        )}
      </TableCell>
      <TableCell className="py-2 whitespace-nowrap">{short ? <ShortId value={short} /> : none}</TableCell>
    </TableRow>
  );
}

/**
 * Another chat, chosen from the open chat's page: the same chats in the same order as the table, so going from one
 * chat to the next does not need the table in between.
 */
export function ChatSwitch({selected}: {selected: string}) {
  const {identities, items} = useChats();
  const rows = listed(chatTree(items, identities.data?.groups ?? [], ''));
  return (
    <NativeSelect
      size="sm"
      aria-label="Open another chat"
      value={rows.some(row => row.chat.space_id === selected) ? selected : ''}
      className="w-auto max-w-64"
      onChange={event => event.target.value && setParams({chat: event.target.value})}
    >
      <NativeSelectOption value="" disabled>
        Open another chat
      </NativeSelectOption>
      {rows.map(({chat, nested}) => {
        const short = shortIdLabel(chat);
        return (
          <NativeSelectOption key={chat.space_id} value={chat.space_id}>
            {(nested ? '\u00a0\u00a0# ' : '') + chatName(chat) + (short ? ' ' + short : '')}
          </NativeSelectOption>
        );
      })}
    </NativeSelect>
  );
}

/** A chat's short ID after its name, as a send card or a notice adds it to a name that reads like another's. */
export function ShortId({value}: {value: string}) {
  return (
    <span
      className="shrink-0 font-mono text-xs text-muted-foreground"
      title="Short ID: a card or notice adds it after a name that reads like another chat’s"
    >
      {value}
    </span>
  );
}
