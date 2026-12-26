/**
 * System › Sent to apps: what Nocheh sent to chat apps such as Telegram, newest first, and whether it arrived.
 * Each entry keeps only what kind of send it was, to which chat, when and how it went; never the words.
 */
import {useState} from 'react';
import {Send} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Skeleton} from '@/components/ui/skeleton';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useChatDirectory} from '../../lib/chat-directory';
import {useParam} from '../../lib/navigation';
import {useResource} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {chatSends, sendSummary, type ChatSend} from '../../lib/system-health';
import {ago, dateTime, sendApp, sendReason, sendState, sendWhat} from '../../lib/system-format';
import {Segmented} from '../../ui/form';
import {Pager} from '../../ui/pager';
import {Section, SectionHeader} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows} from '../../ui/states';
import {StatusBadge} from '../../ui/status';

type Filter = 'all' | 'problems';
type Page = {records: ChatSend[]; next: string | null};

export function SendsView() {
  const filter: Filter = useParam('filter') === 'problems' ? 'problems' : 'all';
  const monitoring = useResource<any>('/monitoring', 10000);
  const summary = chatSends(monitoring.data);
  return (
    <Section>
      <SectionHeader
        title="Sent to apps"
        description="Replies, cards, notices and reactions, newest first. Their words are never kept here."
        action={
          <Segmented
            size="sm"
            label="Show"
            value={filter}
            onChange={value => setParams({filter: value === 'all' ? null : value}, true)}
            options={[
              {value: 'all', label: 'All'},
              {
                value: 'problems',
                label: (
                  <>
                    Problems
                    {!!summary?.problems && (
                      <Badge variant="secondary" className="h-4.5 min-w-4.5 px-1 tabular-nums">
                        {summary.problems}
                      </Badge>
                    )}
                  </>
                ),
              },
            ]}
          />
        }
      />
      <div className="px-4 pt-2 text-sm">
        {summary ? (
          <p>{sendSummary(summary)}</p>
        ) : monitoring.data || monitoring.error ? (
          <p className="text-muted-foreground">The last day couldn’t be counted right now.</p>
        ) : (
          <Skeleton className="h-5 w-72 max-w-full" />
        )}
      </div>
      <Sends key={filter} filter={filter} />
    </Section>
  );
}

/**
 * Where a send went, outside in and linked to that chat (ADR-0252): a topic by its group and its own name, or by its
 * number while the directory doesn't know it.
 */
function ChatName({row}: {row: ChatSend}) {
  const chat = useChatDirectory(60000).find(row.chat_id);
  if (!row.chat) return <span className="text-muted-foreground">—</span>;
  const title = row.chat_title ?? row.chat;
  const topic = row.thread ?? row.topic;
  const name =
    topic == null
      ? title
      : `${chat?.parent_name ?? title} › ${(chat?.kind === 'topic' && chat.name) || `Topic ${topic}`}`;
  if (!row.chat_id) return <>{name}</>;
  return (
    <a className="hover:underline" href={href('chats', {chat: row.chat_id})} dir="auto">
      {name}
    </a>
  );
}

function Sends({filter}: {filter: Filter}) {
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const before = pages.at(-1);
  const query = new URLSearchParams({
    limit: '10',
    ...(filter === 'problems' ? {filter} : {}),
    ...(before ? {before} : {}),
  });
  const {data, error} = useResource<Page>('/chat-sends?' + query, 10000);
  const rows = data?.records ?? [];
  return (
    <div className="mt-3">
      {error && (
        <div className="px-4 pb-3">
          <LoadError what="what was sent" />
        </div>
      )}
      {!data && !error ? (
        <LoadingRows rows={5} />
      ) : data && !rows.length && pages.length > 1 ? (
        // An older page can come back empty, such as when its starting point has expired.
        <>
          <EmptyState icon={Send} title="Nothing older">
            Go back to the newest sends.
          </EmptyState>
          <Pager
            page={pages.length - 1}
            hasNext={false}
            labels={['Newer', 'Older']}
            onPage={() => setPages([null])}
            summary={`Page ${pages.length}`}
          />
        </>
      ) : data && !rows.length ? (
        <EmptyState icon={Send} title={filter === 'problems' ? 'Nothing failed' : 'Nothing sent yet'}>
          {filter === 'problems'
            ? 'Sends a chat app refused or never answered appear here.'
            : 'Replies, cards, notices and reactions appear here when Nocheh sends them.'}
        </EmptyState>
      ) : rows.length ? (
        <>
          <Table aria-label="Sent to apps">
            <TableHeader>
              <TableRow>
                <TableHead scope="col" className="hidden sm:table-cell">
                  When
                </TableHead>
                <TableHead scope="col" className="hidden xl:table-cell">
                  App
                </TableHead>
                <TableHead scope="col" className="hidden sm:table-cell">
                  Chat
                </TableHead>
                <TableHead scope="col">What</TableHead>
                <TableHead scope="col">Result</TableHead>
                <TableHead scope="col" className="hidden sm:table-cell">
                  Reason
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(row => {
                const state = sendState(row);
                const reason = sendReason(row);
                return (
                  <TableRow key={row.id}>
                    <TableCell className="hidden whitespace-nowrap text-muted-foreground sm:table-cell">
                      <time dateTime={row.at} title={dateTime(row.at)}>
                        {ago(row.at)}
                      </time>
                    </TableCell>
                    <TableCell className="hidden xl:table-cell">{sendApp(row.channel)}</TableCell>
                    <TableCell className="hidden max-w-48 truncate xl:max-w-56 sm:table-cell">
                      <ChatName row={row} />
                    </TableCell>
                    <TableCell className="min-w-28">
                      {sendWhat(row)}
                      {/* Phones show where and when under what was sent. */}
                      <p className="max-w-52 truncate text-xs text-muted-foreground sm:hidden">
                        {row.chat && (
                          <>
                            <ChatName row={row} />
                            {' · '}
                          </>
                        )}
                        <time dateTime={row.at}>{ago(row.at)}</time>
                      </p>
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                      {reason && <p className="mt-0.5 text-xs text-muted-foreground sm:hidden">{reason}</p>}
                    </TableCell>
                    <TableCell className="hidden min-w-40 text-muted-foreground sm:table-cell">
                      {reason || '—'}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <Pager
            page={pages.length - 1}
            hasNext={data?.next != null}
            labels={['Newer', 'Older']}
            onPage={page =>
              setPages(current => (page > current.length - 1 ? [...current, data!.next] : current.slice(0, page + 1)))
            }
            summary={`Page ${pages.length} · updates every 10 seconds`}
          />
          <p className="border-t px-4 py-3 text-xs text-muted-foreground">
            Uncertain means the app didn’t answer, so it may still have arrived. Not sent means Nocheh held it back
            itself.
          </p>
        </>
      ) : null}
    </div>
  );
}
