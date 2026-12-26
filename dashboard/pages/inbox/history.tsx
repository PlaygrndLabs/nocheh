/** What Nocheh did and how it turned out, as one table; how it organized memory is a second list, once there is any. */
import {useState, type ReactNode} from 'react';
import {FolderTree, History as HistoryIcon} from 'lucide-react';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useChatDirectory} from '../../lib/chat-directory';
import {refreshResources, useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {proposalState} from '../../lib/supervision';
import {useSubTab} from '../../lib/navigation';
import {ChoiceChips} from '../../ui/choice';
import {Pager} from '../../ui/pager';
import {Section} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows} from '../../ui/states';
import {Dot, type Tone} from '../../ui/status';
import {proposalTitle} from './decision-lines';
import {
  actionIcon,
  actionName,
  actionPlace,
  actionStateLabel,
  actionSummary,
  becauseText,
  byNewest,
  fromNow,
  fullTime,
  useChatNames,
  type Action,
  type ActionQueue,
} from './shared';

const PAGE = 10;
const lists = ['actions', 'organizing'] as const;

/** What still waits for the owner is in Waiting, never here too: a new request, or one nobody can say ran. */
const waits = (action: Action) => action.state === 'proposed' || (action.state === 'ambiguous' && !action.resolution);

export function History() {
  const [list, setList] = useSubTab(lists);
  const organizing = useOrganizing();
  return (
    <div className="space-y-4">
      {(organizing.any || list === 'organizing') && (
        <ChoiceChips
          size="sm"
          label="Show"
          value={list}
          options={[
            {value: 'actions', label: 'Actions'},
            {value: 'organizing', label: 'Organizing'},
          ]}
          onChange={setList}
        />
      )}
      {list === 'organizing' ? <Organizing {...organizing} /> : <Actions />}
    </div>
  );
}

function Actions() {
  const queue = useResource<ActionQueue>('/tools/actions', 15000);
  const chat = useChatNames();
  const chats = useChatDirectory(60000);
  const [page, setPage] = useState(0);
  const actions = [...(queue.data?.actions ?? []), ...(queue.data?.telegram ?? [])]
    .filter(action => !waits(action))
    .sort(byNewest);
  return (
    <Section>
      {queue.error && <LoadError className="m-4" what="actions" onRetry={() => void refreshResources()} />}
      {!queue.data ? (
        !queue.error && <LoadingRows rows={3} />
      ) : actions.length === 0 ? (
        <EmptyState icon={HistoryIcon} title="Nothing yet">
          What Nocheh ran, and what you approved or denied, shows here with its result.
        </EmptyState>
      ) : (
        <HistoryTable
          label="Actions"
          columns={['Action', 'What', 'Where', 'Because', 'Result', 'When']}
          rows={actions.slice(page * PAGE, (page + 1) * PAGE).map(action => {
            const [label, tone] = actionStateLabel(action);
            const Icon = actionIcon(action.kind);
            const place = actionPlace(action);
            return {
              id: action.id,
              href: href('inbox', {view: 'history', action: action.id}),
              icon: <Icon className="size-4" />,
              title: actionName(action.kind),
              summary: actionSummary(action),
              place: {
                before: action.kind === 'telegram_message' ? 'To' : 'In',
                name: chat(place),
                // A chat Nocheh doesn't know any more has no page to open.
                href: chats.find(place) ? href('chats', {chat: place}) : undefined,
              },
              because: becauseText(action.because, chat),
              state: label,
              tone,
              time: action.created_at,
            };
          })}
        />
      )}
      <Pager page={page} hasNext={(page + 1) * PAGE < actions.length} onPage={setPage} labels={['Newer', 'Older']} />
    </Section>
  );
}

type HistoryRow = {
  id: string;
  href: string;
  icon: ReactNode;
  title: string;
  summary: string;
  /** The chat it happened in; left out for a table that has no place column. */
  place?: {before: string; name: string; href?: string};
  /** Why it ran (ADR-0294); left out for a table that has no Because column. */
  because?: string;
  state: string;
  tone: Tone;
  time: string;
};

/** One kind of history as a table: what it was, a line about it, where, how it ended and when. Its name opens it. */
function HistoryTable({label, columns, rows}: {label: string; columns: string[]; rows: HistoryRow[]}) {
  const places = columns.includes('Where');
  const reasons = columns.includes('Because');
  return (
    <Table stack={reasons ? 'wide' : true} aria-label={label}>
      <TableHeader>
        <TableRow>
          {columns.map(column => (
            <TableHead key={column} scope="col" className={column === 'When' ? 'text-right' : undefined}>
              {column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(row => (
          // On a phone the name takes the first line and the rest wraps under it.
          <TableRow key={row.id}>
            <TableCell className="whitespace-nowrap stacked:w-full">
              <a href={row.href} className="flex items-center gap-2 font-medium hover:underline">
                <span aria-hidden className="text-muted-foreground">
                  {row.icon}
                </span>
                {row.title}
              </a>
            </TableCell>
            <TableCell
              className={`max-w-0 text-sm text-muted-foreground stacked:w-full stacked:max-w-none ${reasons ? 'sm:w-[24%]' : 'sm:w-[40%]'}`}
            >
              <span dir="auto" className="block truncate" title={row.summary}>
                {row.summary}
              </span>
            </TableCell>
            {places && (
              <TableCell className="max-w-44 truncate text-muted-foreground stacked:max-w-full stacked:whitespace-normal">
                {row.place && (
                  <>
                    {row.place.before}{' '}
                    {row.place.href ? (
                      <a
                        href={row.place.href}
                        className="underline-offset-4 hover:underline"
                        dir="auto"
                        title={row.place.name}
                      >
                        {row.place.name}
                      </a>
                    ) : (
                      row.place.name
                    )}
                  </>
                )}
              </TableCell>
            )}
            {reasons && (
              <TableCell
                className={`max-w-0 text-sm sm:w-[28%] stacked:w-full stacked:max-w-none ${row.because ? '' : 'stacked:hidden'}`}
              >
                <span dir="auto" className="block truncate" title={row.because}>
                  {row.because || '—'}
                </span>
              </TableCell>
            )}
            <TableCell className="text-sm whitespace-nowrap">
              <span className="flex items-center gap-2">
                <Dot tone={row.tone} />
                {row.state}
              </span>
            </TableCell>
            <TableCell
              className="text-right text-sm whitespace-nowrap text-muted-foreground"
              title={fullTime(row.time)}
            >
              {fromNow(row.time)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

type Proposal = {
  id: string;
  kind: string;
  state: string;
  created_at: string;
  proposal?: {kind?: string; reason?: string};
};

/** The changes to how memory is organized, a page at a time. `any`: whether there is one to show at all. */
function useOrganizing() {
  const [cursors, setCursors] = useState<string[]>(['']);
  const list = useResource<{proposals: Proposal[]; next: string | null}>(
    '/knowledge/proposals?after=' + encodeURIComponent(cursors.at(-1) ?? ''),
    30000,
  );
  // One to review, or that could not be applied, is in Waiting.
  const all = (list.data?.proposals ?? []).filter(item => !['review', 'stale', 'failed'].includes(item.state));
  return {list, all, cursors, setCursors, any: cursors.length > 1 || all.length > 0 || !!list.data?.next};
}

/** Changes to how memory is organized, including the ones Nocheh applied by itself; each opens its review, where it can be cancelled or undone. */
function Organizing({list, all, cursors, setCursors}: ReturnType<typeof useOrganizing>) {
  // The store sends more than a page; the next page starts after the last one shown.
  const items = all.slice(0, PAGE);
  const next = all.length > PAGE ? items.at(-1)!.id : (list.data?.next ?? null);
  return (
    <Section>
      {list.error && <LoadError className="m-4" what="organizing changes" onRetry={() => void refreshResources()} />}
      {!list.data ? (
        !list.error && <LoadingRows rows={2} />
      ) : items.length === 0 ? (
        <EmptyState icon={FolderTree} title="No organizing changes yet">
          When Nocheh suggests or makes a change to your projects, it shows here.
        </EmptyState>
      ) : (
        <HistoryTable
          label="Memory organizing"
          columns={['Change', 'Why', 'Result', 'When']}
          rows={items.map(item => ({
            id: item.id,
            href: href('inbox', {view: 'history', tab: 'organizing', kind: 'knowledge', decision: item.id}),
            icon: <FolderTree className="size-4" />,
            title: proposalTitle(String(item.proposal?.kind ?? item.kind)),
            summary: item.proposal?.reason ?? '',
            state: proposalState(item.state),
            tone: item.state === 'applied' ? 'good' : 'neutral',
            time: item.created_at,
          }))}
        />
      )}
      <Pager
        page={cursors.length - 1}
        hasNext={!!next}
        labels={['Newer', 'Older']}
        onPage={page =>
          setCursors(current => (page < current.length - 1 ? current.slice(0, page + 1) : [...current, next!]))
        }
      />
    </Section>
  );
}
