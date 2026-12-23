/** What Nocheh did, one sub-tab of one table each: decided actions and their results, memory organizing, and assistant runs. */
import {useState, type ReactNode} from 'react';
import {Bot, CalendarClock, FolderTree, History as HistoryIcon, MessageSquare} from 'lucide-react';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {refreshResources, useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {decisionLink, proposalState} from '../../lib/supervision';
import {useSubTab} from '../../lib/navigation';
import {Pager} from '../../ui/pager';
import {Section, SectionHeader} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows} from '../../ui/states';
import {Dot, type Tone} from '../../ui/status';
import {SubPanel, SubTabs} from '../../ui/page';
import {runName} from './drawers';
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
  stateLabel,
  useChatNames,
  type ActionQueue,
  type Run,
} from './shared';

const PAGE = 10;
const subTabs = ['actions', 'organizing', 'runs'] as const;

export function History() {
  const queue = useResource<ActionQueue>('/tools/actions', 15000);
  const status = useResource<{archive?: {managed_runs?: Run[]}}>('/status', 15000);
  const chat = useChatNames();
  const [tab, setTab] = useSubTab(subTabs);
  const [actionPage, setActionPage] = useState(0);
  const [runPage, setRunPage] = useState(0);
  const actions = [...(queue.data?.actions ?? []), ...(queue.data?.telegram ?? [])]
    .filter(action => action.state !== 'proposed')
    .sort(byNewest);
  const runs = [...(status.data?.archive?.managed_runs ?? [])].sort(byNewest);

  return (
    <div className="space-y-5">
      <SubTabs
        label="History"
        value={tab}
        onChange={setTab}
        tabs={[
          {id: 'actions', label: 'Actions'},
          {id: 'organizing', label: 'Memory organizing'},
          {id: 'runs', label: 'Assistant runs'},
        ]}
      />
      {tab === 'actions' && (
        <SubPanel id="actions" current={tab}>
          <Section>
            <SectionHeader
              title="Actions"
              description="Messages and actions Nocheh ran or you decided on, why each was allowed, and how they turned out."
            />
            {queue.error && <LoadError className="mx-4 mb-3" what="actions" onRetry={() => void refreshResources()} />}
            {!queue.data ? (
              queue.error ? null : (
                <LoadingRows rows={3} />
              )
            ) : actions.length === 0 ? (
              <EmptyState icon={HistoryIcon} title="No decided actions yet">
                After you approve or deny something in Waiting, it shows here with its result.
              </EmptyState>
            ) : (
              <HistoryTable
                label="Actions"
                columns={['Action', 'What', 'Where', 'Because', 'Result', 'When']}
                rows={actions.slice(actionPage * PAGE, (actionPage + 1) * PAGE).map(action => {
                  const [label, tone] = actionStateLabel(action);
                  const Icon = actionIcon(action.kind);
                  return {
                    id: action.id,
                    href: href('inbox', {view: 'history', action: action.id}),
                    icon: <Icon className="size-4" />,
                    title: actionName(action.kind),
                    summary: actionSummary(action),
                    place: (action.kind === 'telegram_message' ? 'To ' : 'In ') + chat(actionPlace(action)),
                    because: becauseText(action.because, chat),
                    state: label,
                    tone,
                    time: action.created_at,
                  };
                })}
              />
            )}
            <Pager
              page={actionPage}
              hasNext={(actionPage + 1) * PAGE < actions.length}
              onPage={setActionPage}
              labels={['Newer', 'Older']}
            />
          </Section>
        </SubPanel>
      )}

      {tab === 'organizing' && (
        <SubPanel id="organizing" current={tab}>
          <Organizing />
        </SubPanel>
      )}

      {tab === 'runs' && (
        <SubPanel id="runs" current={tab}>
          <Section>
            <SectionHeader
              title="Assistant runs"
              description="Scheduled jobs and other assistant runs, latest 50."
              action={
                <a className="text-sm link" href="#schedules">
                  Manage schedules
                </a>
              }
            />
            {status.error && (
              <LoadError className="mx-4 mb-3" what="assistant runs" onRetry={() => void refreshResources()} />
            )}
            {!status.data ? (
              status.error ? null : (
                <LoadingRows rows={3} />
              )
            ) : runs.length === 0 ? (
              <EmptyState icon={Bot} title="No runs yet">
                Scheduled jobs and other runs of the assistant show here.
              </EmptyState>
            ) : (
              <HistoryTable
                label="Assistant runs"
                columns={['Run', 'Problem', 'Where', 'Result', 'When']}
                rows={runs.slice(runPage * PAGE, (runPage + 1) * PAGE).map(run => {
                  const [label, tone] = stateLabel(run.state);
                  const Icon = run.channel === 'scheduler' ? CalendarClock : MessageSquare;
                  return {
                    id: run.event_id,
                    href: href('inbox', {view: 'history', tab: 'runs', run: run.event_id}),
                    icon: <Icon className="size-4" />,
                    title: runName(run),
                    summary: run.error_code ? run.error_code.replaceAll('_', ' ') : '',
                    place: 'In ' + chat(run.scope),
                    state: label,
                    tone,
                    time: run.created_at,
                  };
                })}
              />
            )}
            <Pager
              page={runPage}
              hasNext={(runPage + 1) * PAGE < runs.length}
              onPage={setRunPage}
              labels={['Newer', 'Older']}
            />
          </Section>
        </SubPanel>
      )}
    </div>
  );
}

type HistoryRow = {
  id: string;
  href: string;
  icon: ReactNode;
  title: string;
  summary: string;
  /** The chat it happened in; left out for a table that has no place column. */
  place?: string;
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
    <Table stack={reasons ? 'wide' : true} aria-label={label} className="border-t">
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
              <TableCell
                className="max-w-44 truncate text-muted-foreground stacked:max-w-full stacked:whitespace-normal"
                title={row.place}
              >
                {row.place}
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
const proposalTone = (state: string): Tone =>
  state === 'applied' ? 'good' : ['failed', 'stale'].includes(state) ? 'bad' : state === 'review' ? 'warn' : 'neutral';

/** Changes to how memory is organized, including the ones Nocheh applied by itself; each opens its review, where it can be cancelled or undone. */
function Organizing() {
  const [cursors, setCursors] = useState<string[]>(['']);
  const list = useResource<{proposals: Proposal[]; next: string | null}>(
    '/knowledge/proposals?after=' + encodeURIComponent(cursors.at(-1) ?? ''),
    30000,
  );
  // The store sends more than a page; the next page starts after the last one shown.
  const all = list.data?.proposals ?? [];
  const items = all.slice(0, PAGE);
  const next = all.length > PAGE ? items.at(-1)!.id : (list.data?.next ?? null);
  return (
    <Section>
      <SectionHeader
        title="Memory organizing"
        description="Projects Nocheh created or chats it sorted, with your decisions. Open one to cancel or undo it."
      />
      {list.error && (
        <LoadError className="mx-4 mb-3" what="organizing changes" onRetry={() => void refreshResources()} />
      )}
      {!list.data ? (
        list.error ? null : (
          <LoadingRows rows={2} />
        )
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
            href: decisionLink('knowledge', item.id),
            icon: <FolderTree className="size-4" />,
            title: proposalTitle(String(item.proposal?.kind ?? item.kind)),
            summary: item.proposal?.reason ?? '',
            state: proposalState(item.state),
            tone: proposalTone(item.state),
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
