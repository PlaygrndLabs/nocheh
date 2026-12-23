/**
 * Reply speed: how long replies take and where the time goes, split into
 * Nocheh's own work, waiting in line, outside services and the model. Stages of
 * one reply never overlap; time nothing explains is shown as not measured.
 */
import {useState} from 'react';
import {ArrowUpRight, Timer} from 'lucide-react';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useResource} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {dateTime, duration, stageName, timingCategories, timingCategory} from '../../lib/system-format';
import {cn} from '../../lib/utils';
import {LinkButton} from '../../ui/action';
import {Pager} from '../../ui/pager';
import {Section, SectionHeader} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {Drawer} from '../../ui/overlay';
import {CellName, List, RowName} from '../../ui/list';
import {Meter} from '../../ui/stat';

type Stage = {stage: string; label: string; category: string; messages: number; ms_p50: number; ms_p95: number};
export type TimingSummary = {
  observed_at: string;
  messages: number;
  reply_ms_p50: number | null;
  reply_ms_p95: number | null;
  stages: Stage[];
  recent: {
    event_id: string;
    started_at: string | null;
    reply_ms: number | null;
    unmeasured_ms: number | null;
    complete?: boolean;
  }[];
};
type Breakdown = {
  event_id: string;
  started_at: string | null;
  reply_ms: number | null;
  complete: boolean;
  attempts: number;
  unmeasured_ms: number | null;
  stages: {stage: string; label: string; category: string; ms: number; calls: number}[];
};

const ORDER = ['internal', 'workflow', 'third_party', 'llm', 'unmeasured'];

/** A bar split by kind of time, with a legend underneath. */
function SplitBar({parts, label}: {parts: {category: string; ms: number}[]; label: string}) {
  const totals = ORDER.map(category => ({
    category,
    ms: parts.filter(p => p.category === category).reduce((n, p) => n + p.ms, 0),
  })).filter(p => p.ms > 0);
  const sum = totals.reduce((n, p) => n + p.ms, 0);
  if (!sum) return null;
  return (
    <div>
      <div className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full" role="img" aria-label={label}>
        {totals.map(part => (
          <div
            key={part.category}
            className="h-full first:rounded-l-full last:rounded-r-full"
            style={{width: `${(100 * part.ms) / sum}%`, background: timingCategory(part.category).color, minWidth: 3}}
          />
        ))}
      </div>
      <ul className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {totals.map(part => (
          <li key={part.category} className="flex items-center gap-1.5">
            <span
              aria-hidden
              className="size-2.5 rounded-sm"
              style={{background: timingCategory(part.category).color}}
            />
            <span>{timingCategory(part.category).label}</span>
            <span className="tabular text-muted-foreground">
              {duration(part.ms)} · {Math.round((100 * part.ms) / sum)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const Kind = ({category}: {category: string}) => {
  const kind = timingCategory(category);
  // The same colour as in the bar above it.
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className="size-2.5 shrink-0 rounded-sm" style={{background: kind.color}} />
      {kind.label}
    </span>
  );
};

const NoReplies = () => (
  <EmptyState icon={Timer} title="No replies measured yet">
    Timing appears here after Nocheh answers a message in Telegram.
  </EmptyState>
);

/** How long a reply takes and which stages the time goes to. */
export function ReplySpeed({summary, error}: {summary: TimingSummary | null; error: boolean}) {
  return (
    <Section>
      <SectionHeader
        title="Reply speed"
        description={
          summary?.messages
            ? `Across the last ${summary.messages} replies, from the message arriving to the reply being sent.`
            : 'From a message arriving to the reply being sent.'
        }
      />
      <div className="border-t">
        {error && !summary ? (
          <div className="p-4">
            <LoadError what="reply timing" />
          </div>
        ) : !summary ? (
          <LoadingRows rows={3} />
        ) : !summary.messages && !summary.recent.length ? (
          <NoReplies />
        ) : (
          <>
            <div className="grid gap-4 p-4 sm:grid-cols-[auto_1fr] sm:gap-8">
              <dl className="flex gap-6">
                <div>
                  <dt className="text-sm text-muted-foreground">Typical</dt>
                  <dd className="tabular text-2xl font-semibold tracking-tight">{duration(summary.reply_ms_p50)}</dd>
                </div>
                <div>
                  <dt className="text-sm text-muted-foreground">Slow replies</dt>
                  <dd className="tabular text-2xl font-semibold tracking-tight">{duration(summary.reply_ms_p95)}</dd>
                  <p className="text-xs text-muted-foreground">1 in 20 take longer</p>
                </div>
              </dl>
              <div className="min-w-0">
                <p className="mb-2 text-sm text-muted-foreground">Where a typical reply’s time goes</p>
                <SplitBar
                  label="Typical reply time by kind"
                  parts={summary.stages.map(stage => ({category: stage.category, ms: stage.ms_p50}))}
                />
              </div>
            </div>

            {summary.stages.length > 0 && (
              <Table aria-label="Reply time by stage">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Stage</TableHead>
                    <TableHead scope="col" className="hidden sm:table-cell">
                      Kind
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      Typical
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      Slow
                    </TableHead>
                    <TableHead scope="col" className="hidden text-right sm:table-cell">
                      Replies
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {summary.stages.map(stage => (
                    <TableRow key={stage.stage}>
                      <TableCell className="py-2 sm:min-w-44">
                        {stageName(stage.stage)}
                        <span className="mt-1 block sm:hidden">
                          <Kind category={stage.category} />
                        </span>
                      </TableCell>
                      <TableCell className="hidden py-2 sm:table-cell">
                        <Kind category={stage.category} />
                      </TableCell>
                      <TableCell className="tabular py-2 text-right whitespace-nowrap">
                        {duration(stage.ms_p50)}
                      </TableCell>
                      <TableCell className="tabular py-2 text-right whitespace-nowrap">
                        {duration(stage.ms_p95)}
                      </TableCell>
                      <TableCell className="tabular hidden py-2 text-right text-muted-foreground sm:table-cell">
                        {stage.messages}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            <p className="px-4 py-3 text-xs text-muted-foreground">
              {Object.entries(timingCategories)
                .filter(([id]) => id !== 'unmeasured')
                .map(([id, kind]) => `${kind.label}: ${kindNote[id]}`)
                .join(' · ')}
            </p>
          </>
        )}
      </div>
    </Section>
  );
}

const REPLIES = 10;

/** The latest replies, ten a page; a row opens that reply's timing. */
export function RecentReplies({summary, error}: {summary: TimingSummary | null; error: boolean}) {
  const [page, setPage] = useState(0);
  const recent = summary?.recent ?? [];
  const shown = recent.slice(page * REPLIES, (page + 1) * REPLIES);
  return (
    <Section>
      <SectionHeader title="Recent replies" description="Open a reply to see where its time went." />
      <div className="border-t">
        {error && !summary ? (
          <div className="p-4">
            <LoadError what="reply timing" />
          </div>
        ) : !summary ? (
          <LoadingRows rows={3} />
        ) : !recent.length ? (
          <NoReplies />
        ) : (
          <>
            <Table stack aria-label="Recent replies">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Message arrived</TableHead>
                  <TableHead scope="col">Note</TableHead>
                  <TableHead scope="col" className="text-right">
                    Not measured
                  </TableHead>
                  <TableHead scope="col" className="text-right">
                    Reply time
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map(item => (
                  <TableRow key={item.event_id} className="hover:bg-accent/50">
                    <TableCell className="stacked:flex-1">
                      <RowName onClick={() => setParams({reply: item.event_id})}>{dateTime(item.started_at)}</RowName>
                    </TableCell>
                    <TableCell className="text-muted-foreground stacked:order-1 stacked:w-full stacked:empty:hidden">
                      {item.complete === false ? 'Incomplete' : slow(item.reply_ms, summary) ? 'Slower than usual' : ''}
                    </TableCell>
                    <TableCell className="tabular text-right whitespace-nowrap text-muted-foreground stacked:order-1">
                      <CellName>Not measured</CellName>
                      {duration(item.unmeasured_ms)}
                    </TableCell>
                    <TableCell
                      className={cn(
                        'tabular text-right font-medium whitespace-nowrap',
                        slow(item.reply_ms, summary) && 'text-warning',
                      )}
                    >
                      {duration(item.reply_ms)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager
              page={page}
              hasNext={(page + 1) * REPLIES < recent.length}
              onPage={setPage}
              summary={`${recent.length} replies`}
              labels={['Newer', 'Older']}
            />
          </>
        )}
      </div>
    </Section>
  );
}

const kindNote: Record<string, string> = {
  internal: 'Nocheh’s own work',
  workflow: 'waiting in line',
  third_party: 'Telegram, memory and transcription',
  llm: 'waiting for the model provider',
};

const slow = (ms: number | null, summary: TimingSummary) =>
  ms != null && summary.reply_ms_p95 != null && ms >= summary.reply_ms_p95;

export function ReplyDrawer({id}: {id: string | null}) {
  const valid = !!id && /^[a-f0-9]{64}$/.test(id);
  const {data, error} = useResource<Breakdown>(valid ? '/workflows/timings/' + id : null);
  const max = Math.max(1, ...(data?.stages ?? []).map(stage => stage.ms));
  return (
    <Drawer
      open={!!id}
      onOpenChange={open => !open && setParams({reply: null})}
      title="Reply timing"
      description={data?.started_at ? dateTime(data.started_at) : undefined}
      footer={
        valid && (
          <LinkButton href={href('messages', {source: id})} variant="outline">
            Open the message <ArrowUpRight aria-hidden />
          </LinkButton>
        )
      }
    >
      {!valid ? (
        <Notice tone="warn" title="This reply can’t be found">
          The link may be incomplete.
        </Notice>
      ) : error && !data ? (
        <LoadError what="this reply’s timing" />
      ) : !data ? (
        <LoadingRows rows={4} />
      ) : (
        <div className="space-y-5">
          <dl className="grid grid-cols-2 gap-4">
            <div>
              <dt className="text-sm text-muted-foreground">Reply time</dt>
              <dd className="tabular text-2xl font-semibold">{duration(data.reply_ms)}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted-foreground">Attempts</dt>
              <dd className="tabular text-2xl font-semibold">{data.attempts}</dd>
            </div>
          </dl>
          {!data.complete && (
            <Notice tone="info">No delivery time was recorded, so this reply’s total may be short.</Notice>
          )}
          <SplitBar label="This reply’s time by kind" parts={data.stages} />
          {!data.stages.length ? (
            <p className="text-sm text-muted-foreground">No stage timing was recorded for this message.</p>
          ) : (
            <List bordered>
              {data.stages.map(stage => (
                <li key={stage.stage} className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 text-sm">
                      {stageName(stage.stage)}
                      {stage.calls > 1 && <span className="text-muted-foreground"> · {stage.calls} calls</span>}
                    </span>
                    <span className="tabular text-sm font-medium">{duration(stage.ms)}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <Meter value={stage.ms} max={max} color={timingCategory(stage.category).color} className="flex-1" />
                    <span className="w-28 text-right text-xs text-muted-foreground">
                      {timingCategory(stage.category).label}
                    </span>
                  </div>
                </li>
              ))}
            </List>
          )}
        </div>
      )}
    </Drawer>
  );
}
