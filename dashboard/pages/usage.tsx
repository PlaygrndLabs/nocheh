/**
 * Usage: what Nocheh costs and how fast it answers, one sub-tab each so every
 * view fits a screen. Counts come from Nocheh's own usage tracker (counts only,
 * never content); a cost it can't price is shown as unknown, never as zero.
 */
import {lazy, Suspense, useState, type ComponentProps} from 'react';
import {Gauge} from 'lucide-react';
import {Skeleton} from '@/components/ui/skeleton';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useParam, useSubTab} from '../lib/navigation';
import {useResource} from '../lib/resource';
import {setParams} from '../lib/routes';
import {compact, cost, count, duration, partName} from '../lib/system-format';
import {cn} from '../lib/utils';
import {Segmented} from '../ui/form';
import {Section, SectionHeader, SectionBody} from '../ui/section';
import {Stat} from '../ui/stat';
import {EmptyState, LoadError} from '../ui/states';
import {Page, SubPanel, SubTabs} from '../ui/page';
import {
  addRow,
  cachedShare,
  emptyTotal,
  failures,
  groupRows as group,
  type Usage,
  type UsageRow,
} from '../lib/system-usage';
import {RecentReplies, ReplyDrawer, ReplySpeed, type TimingSummary} from './usage/reply-speed';
import {CellName} from '../ui/list';

const DailyChart = lazy(() => import('./usage/daily-chart'));

const periods = [
  {value: '1', label: 'Today'},
  {value: '7', label: '7 days'},
  {value: '30', label: '30 days'},
] as const;
type Period = (typeof periods)[number]['value'];
const subTabs = ['cost', 'days', 'speed', 'replies'] as const;

/** "30 days", or "30d" on a phone, where the choice shares the bar with the page's name. */
function PeriodName({label}: {label: string}) {
  const [count, days] = label.split(' ');
  if (!days) return label;
  return (
    <span>
      {count}
      <span className="max-sm:sr-only"> {days}</span>
      <span aria-hidden className="sm:hidden">
        d
      </span>
    </span>
  );
}

export default function UsagePage() {
  const param = useParam('days');
  const days: Period = periods.some(p => p.value === param) ? (param as Period) : '7';
  const [tab, setTab] = useSubTab(subTabs);
  const reply = useParam('reply');
  const usage = useResource<Usage>('/usage?days=' + days, 60000);
  const timings = useResource<TimingSummary>('/workflows/timings', 30000);
  const data = usage.data?.days === Number(days) ? usage.data : null;
  const rows = data?.rows ?? [];
  const all = rows.reduce(addRow, emptyTotal());

  const notes: string[] = [];
  if (data?.sources.hermes === 'empty') notes.push('The assistant hasn’t recorded any use yet.');
  if (data?.sources.honcho === 'empty') notes.push('Long-term memory hasn’t recorded any use yet.');
  if (data?.sources.pricing === 'unavailable')
    notes.push('Long-term memory costs are unknown right now because the price check didn’t answer.');
  if (all.unknown && data?.sources.pricing !== 'unavailable')
    notes.push('Some models have no published price, for example a custom provider, so part of the cost is unknown.');

  if (all.refused || all.hidden)
    notes.push(
      'Refused means the model declined to answer. A text the secret check’s model refuses twice is hidden whole, so nothing unchecked is kept or sent. Try another model for that part in Settings › Models.',
    );

  const median = timings.data?.reply_ms_p50;
  return (
    <Page
      title="Usage"
      description="What Nocheh costs and how fast it answers."
      actions={
        <Segmented
          label="Period"
          value={days}
          options={periods.map(p => ({value: p.value, label: <PeriodName label={p.label} />}))}
          onChange={value => setParams({days: value === '7' ? null : value}, true)}
        />
      }
    >
      <SubTabs
        label="Usage"
        value={tab}
        onChange={setTab}
        tabs={[
          {id: 'cost', label: 'Cost'},
          {id: 'days', label: 'Calls per day'},
          {id: 'speed', label: 'Reply speed'},
          {id: 'replies', label: 'Recent replies'},
        ]}
      />
      {usage.error && (tab === 'cost' || tab === 'days') && (
        <LoadError what="usage" onRetry={() => location.reload()} />
      )}

      {tab === 'cost' && (
        <SubPanel id="cost" current={tab}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {data ? (
              <>
                <Stat
                  label="Cost"
                  value={all.calls ? cost(all) : '$0.00'}
                  hint={all.unknown ? 'Some calls can’t be priced' : 'Estimated from list prices'}
                />
                <Stat label="Model calls" value={count(all.calls)} hint={failures(all) || 'None failed'} />
                <Stat
                  label="Tokens"
                  value={compact(all.input + all.output)}
                  hint={
                    `${compact(all.input)} in · ${compact(all.output)} out` +
                    (cachedShare(all) ? ` · ${cachedShare(all)}` : '')
                  }
                />
              </>
            ) : (
              [0, 1, 2].map(i => <Skeleton key={i} className="h-[92px] rounded-xl" />)
            )}
            {timings.data || timings.error ? (
              <Stat
                label="Median reply time"
                value={timings.data ? duration(median) : '—'}
                hint={
                  timings.data
                    ? timings.data.messages
                      ? `Last ${timings.data.messages} replies`
                      : 'No replies measured yet'
                    : 'Couldn’t be measured'
                }
              />
            ) : (
              <Skeleton className="h-[92px] rounded-xl" />
            )}
          </div>

          <Breakdown data={data} loading={!data && !usage.error} notes={notes} />
        </SubPanel>
      )}

      {tab === 'days' && (
        <SubPanel id="days" current={tab}>
          <Section>
            <SectionHeader title="Calls per day" description="Days are counted in UTC." />
            {!data ? (
              !usage.error && (
                <SectionBody>
                  <Skeleton className="h-72 w-full" />
                </SectionBody>
              )
            ) : days === '1' ? (
              <EmptyState icon={Gauge} title="Today is one day">
                Choose 7 days or 30 days at the top to compare days.
              </EmptyState>
            ) : !rows.length ? (
              <EmptyState icon={Gauge} title="No model calls in this period">
                Calls appear here as Nocheh replies, checks messages for secrets and builds memory.
              </EmptyState>
            ) : (
              <div className="px-2 pt-2 pb-3 sm:px-4">
                <Suspense fallback={<Skeleton className="h-72 w-full" />}>
                  <DailyChart rows={rows} since={data.since} today={data.today} />
                </Suspense>
              </div>
            )}
          </Section>
        </SubPanel>
      )}

      {tab === 'speed' && (
        <SubPanel id="speed" current={tab}>
          <ReplySpeed summary={timings.data} error={!!timings.error} />
        </SubPanel>
      )}

      {tab === 'replies' && (
        <SubPanel id="replies" current={tab}>
          <RecentReplies summary={timings.data} error={!!timings.error} />
        </SubPanel>
      )}
      <ReplyDrawer id={reply} />
    </Page>
  );
}

function Breakdown({data, loading, notes}: {data: Usage | null; loading: boolean; notes: string[]}) {
  const [by, setBy] = useState<'part' | 'model'>('part');
  const rows = data?.rows ?? [];
  return (
    <Section>
      <SectionHeader
        title="Where it goes"
        description={
          by === 'part' ? 'Each part of Nocheh that calls a model.' : 'Each provider and model that was called.'
        }
        action={
          <Segmented
            size="sm"
            label="Group by"
            value={by}
            onChange={setBy}
            options={[
              {value: 'part', label: 'By part'},
              {value: 'model', label: 'By model'},
            ]}
          />
        }
      />
      <div className="border-t">
        {loading ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2, 3].map(i => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        ) : !data ? (
          <EmptyState title="Usage isn’t available">It will appear here once the usage tracker answers.</EmptyState>
        ) : !rows.length ? (
          <EmptyState icon={Gauge} title="No model calls in this period">
            Calls appear here as Nocheh replies, checks messages for secrets and builds memory.
          </EmptyState>
        ) : by === 'part' ? (
          <PartTable data={data} />
        ) : (
          <ModelTable rows={rows} />
        )}
      </div>
      {notes.length > 0 && (
        <ul aria-label="About these numbers" className="space-y-1 border-t px-4 py-3 text-xs text-muted-foreground">
          {notes.map(note => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const Num = ({className, ...props}: ComponentProps<'td'>) => (
  <TableCell className={cn('tabular text-right whitespace-nowrap stacked:text-left', className)} {...props} />
);
const NumTh = ({className, ...props}: ComponentProps<'th'>) => (
  <TableHead className={cn('text-right', className)} {...props} />
);

function PartTable({data}: {data: Usage}) {
  const byPart = group(data.rows, row => row.part);
  const lines = group(data.rows, row => [row.part, row.provider, row.model].join('\u0000'));
  const names = new Map(data.rows.map(row => [row.provider + '\u0000' + row.model, row.provider_name || row.provider]));
  const ids = [...data.parts.map(p => p.id), ...[...byPart.keys()].filter(id => !data.parts.some(p => p.id === id))];
  const used = ids.filter(id => byPart.has(id));
  const unused = ids.filter(id => !byPart.has(id));
  return (
    <>
      <Table stack aria-label="Usage by part">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Part</TableHead>
            <TableHead scope="col">Provider and model</TableHead>
            <NumTh scope="col">Calls</NumTh>
            <NumTh scope="col">Tokens in</NumTh>
            <NumTh scope="col">Tokens out</NumTh>
            <NumTh scope="col">Cost</NumTh>
          </TableRow>
        </TableHeader>
        {used.map(id => {
          const total = byPart.get(id)!;
          const models = [...lines].filter(([key]) => key.startsWith(id + '\u0000'));
          const label = (key: string) => {
            const [, provider = '', model = ''] = key.split('\u0000');
            return (names.get(provider + '\u0000' + model) ?? provider) + ' · ' + model;
          };
          return (
            <TableBody key={id}>
              <TableRow>
                <TableCell className="font-medium whitespace-nowrap stacked:flex-1">
                  {partName(id, data.parts.find(p => p.id === id)?.label)}
                </TableCell>
                <TableCell
                  className={cn(
                    'min-w-48 stacked:order-1 stacked:w-full',
                    models.length > 1 && 'text-muted-foreground',
                  )}
                >
                  {models.length === 1 ? label(models[0]![0]) : `${models.length} models`}
                </TableCell>
                <Num className="stacked:order-2">
                  <CellName>Calls</CellName>
                  {count(total.calls)}
                  {failures(total) && <span className="block text-xs text-destructive">{failures(total)}</span>}
                </Num>
                <Num className="stacked:order-2">
                  <CellName>In</CellName>
                  {compact(total.input)}
                  {cachedShare(total) && (
                    <span className="block text-xs text-muted-foreground">{cachedShare(total)}</span>
                  )}
                </Num>
                <Num className="stacked:order-2">
                  <CellName>Out</CellName>
                  {compact(total.output)}
                </Num>
                <Num className={cn(total.unknown && 'text-warning')}>{cost(total)}</Num>
              </TableRow>
              {models.length > 1 &&
                models.map(([key, line]) => (
                  <TableRow key={key} className="text-sm text-muted-foreground">
                    {/* Stacked, it is the line break between the model with its cost and its counts. */}
                    <TableCell className="border-b-0 py-1.5 stacked:order-1 stacked:w-full" />
                    <TableCell className="py-1.5 stacked:flex-1">{label(key)}</TableCell>
                    <Num className="py-1.5 stacked:order-2">
                      <CellName>Calls</CellName>
                      {count(line.calls)}
                    </Num>
                    <Num className="py-1.5 stacked:order-2">
                      <CellName>In</CellName>
                      {compact(line.input)}
                    </Num>
                    <Num className="py-1.5 stacked:order-2">
                      <CellName>Out</CellName>
                      {compact(line.output)}
                    </Num>
                    <Num className="py-1.5">{cost(line)}</Num>
                  </TableRow>
                ))}
            </TableBody>
          );
        })}
      </Table>
      {unused.length > 0 && (
        <p className="px-4 py-3 text-xs text-muted-foreground">
          Not used in this period: {unused.map(id => partName(id, data.parts.find(p => p.id === id)?.label)).join(', ')}
          .
        </p>
      )}
    </>
  );
}

function ModelTable({rows}: {rows: UsageRow[]}) {
  const byModel = group(rows, row => row.provider + '\u0000' + row.model);
  const info = new Map<string, {provider: string; model: string; parts: Set<string>}>();
  for (const row of rows) {
    const key = row.provider + '\u0000' + row.model;
    const entry = info.get(key) ?? {provider: row.provider_name || row.provider, model: row.model, parts: new Set()};
    entry.parts.add(partName(row.part, row.label));
    info.set(key, entry);
  }
  const sorted = [...byModel].sort((a, b) => b[1].calls - a[1].calls);
  return (
    <Table stack aria-label="Usage by provider and model">
      <TableHeader>
        <TableRow>
          <TableHead scope="col">Provider</TableHead>
          <TableHead scope="col">Model</TableHead>
          <TableHead scope="col">Used for</TableHead>
          <NumTh scope="col">Calls</NumTh>
          <NumTh scope="col">Tokens</NumTh>
          <NumTh scope="col">Cost</NumTh>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sorted.map(([key, total]) => {
          const entry = info.get(key)!;
          return (
            <TableRow key={key}>
              <TableCell className="font-medium whitespace-nowrap">{entry.provider}</TableCell>
              <TableCell className="whitespace-nowrap stacked:flex-1">{entry.model || '—'}</TableCell>
              <TableCell className="min-w-40 text-muted-foreground stacked:order-1 stacked:w-full">
                {[...entry.parts].join(', ')}
              </TableCell>
              <Num className="stacked:order-2">
                <CellName>Calls</CellName>
                {count(total.calls)}
                {failures(total) && <span className="block text-xs text-destructive">{failures(total)}</span>}
              </Num>
              <Num className="stacked:order-2">
                <CellName>Tokens</CellName>
                {compact(total.input + total.output)}
              </Num>
              <Num className={cn(total.unknown && 'text-warning')}>{cost(total)}</Num>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
