/**
 * Memory › Long-term memory, on one page: whether it is connected and up to date, and connecting it; its monthly spending
 * limits; the switches for learning and clean-up; and, folded, re-running or replacing it and a look at what it holds.
 * What it learned is on Memory › Facts.
 */
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Skeleton} from '@/components/ui/skeleton';
import {Switch} from '@/components/ui/switch';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {apiPost} from '../../lib/api';
import {useParam} from '../../lib/navigation';
import {refreshResources, useResource, type Snapshot} from '../../lib/resource';
import {href} from '../../lib/routes';
import {Action} from '../../ui/action';
import {Details, Technical} from '../../ui/details';
import {FormField, TickLine} from '../../ui/form';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {Dot, StatusBadge, type Tone} from '../../ui/status';
import {Dialog, useFeedback} from '../../ui/overlay';
import {Meter} from '../../ui/stat';
import {List} from '../../ui/list';
import {many} from '../../ui/tree';
import {FactsLearningRow} from './facts-learning';
import {Rebuild} from './rebuild';
import {RetireOldFactsRow} from './retire-old-facts';
import {CONFLICT_TEXT, errorWords, useCommand} from './shared';

type MemoryStatus = {
  connection: {attached: boolean; verified: boolean; revision?: number; include_history?: boolean};
  limited_memory?: boolean;
  syncing?: boolean;
  receipts?: {state: string; count: number}[];
  workspace?: {id: string; state: string; last_ready_at: string | null; error_code: string | null} | null;
  /** The memory engine plugged in behind long-term memory. Another engine can replace it later. */
  engine?: {
    id: string;
    name: string;
    capabilities?: {inspect?: boolean; evidence?: boolean; retry_failed_learning?: boolean};
  };
};
type ServiceStatus = {running: boolean; reasoning_provider_configured: boolean; embedding_credential: boolean};
type Budget = {
  limit_cents: number;
  max_limit_cents: number;
  revision: number;
  mode: 'monthly' | 'pilot';
  limit_usd: number;
  counted_toward_cap_usd: number;
  remaining_usd: number;
  estimated_embedding_cost_usd: number;
  embedding_tokens: number;
  embedding_requests: number;
  embedding_unreported_requests?: number;
  released_error_holds_usd?: number;
  legacy_error_exposure_unverified_usd?: number;
  reasoning_requests: number;
  /** What memory thinking cost this month, at list price. */
  thinking_spent_usd: number;
  /** Null while no thinking spending limit is turned on. */
  thinking_limit_usd: number | null;
  thinking_limit_cents: number | null;
  thinking_remaining_usd: number | null;
  max_thinking_limit_cents: number;
  /** Thinking calls this month with no price, such as on a model Nocheh has no price for. */
  thinking_unpriced_requests: number;
  window_started_at?: string;
};

const usd = (value: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: value > 0 && value < 0.01 ? 4 : 2,
  }).format(value);

export function LongTerm() {
  const memory = useResource<MemoryStatus>('/memory/longterm', 10000);
  const service = useResource<ServiceStatus>('/honcho/status', 30000);
  const budget = useResource<Budget>('/honcho/budget', 15000);
  const learning = useResource<{failed_learning: number | null}>('/memory/longterm/rebuild', 30000);
  const failed = learning.data?.failed_learning ?? 0;
  // System › Health links here with `tab=actions` when learning failed.
  const asked = useParam('tab') === 'actions';
  const settled = [memory, budget, learning].every(part => part.data || part.error);
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asked && settled) actions.current?.scrollIntoView({block: 'start'});
  }, [asked, settled]);
  return (
    <>
      <StatusCard memory={memory} service={service} budget={budget.data} failed={failed} />
      {/* Memory that is on can have its limits changed (ADR-0338). */}
      <BudgetCard budget={budget} editable={!!memory.data?.connection.attached} />
      <Section aria-labelledby="memory-learning-title">
        <SectionHeader id="memory-learning-title" title="Learning and clean-up" />
        <FactsLearningRow />
        <RetireOldFactsRow />
      </Section>
      {/* The page's own bar stays over the top of it. */}
      <div ref={actions} className="scroll-mt-18">
        <Details summary="Re-run, replace or look inside" open={asked || failed > 0}>
          <div className="grid items-start gap-5 xl:grid-cols-[3fr_2fr]">
            {memory.data && (
              <Rebuild revision={memory.data.connection.revision ?? 0} attached={memory.data.connection.attached} />
            )}
            {memory.data?.engine?.capabilities?.inspect && (
              <Browse running={!!service.data?.running} workspace={memory.data.workspace?.id ?? ''} />
            )}
          </div>
        </Details>
      </div>
    </>
  );
}

/** One thing long-term memory needs, how it stands, and what that means. */
type Check = {label: string; tone: Tone; value: string; detail: ReactNode};

function CheckTable({label, checks}: {label: string; checks: Check[]}) {
  return (
    <Table stack aria-label={label} className="table-fixed">
      <TableHeader className="sr-only">
        <TableRow>
          <TableHead scope="col">Check</TableHead>
          <TableHead scope="col">Status</TableHead>
          <TableHead scope="col">What it means</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {checks.map(check => (
          // On a phone the check and its status share a line and what it means sits under them.
          <TableRow key={check.label}>
            <TableHead scope="row" className="font-normal stacked:flex-1">
              {check.label}
            </TableHead>
            <TableCell className="whitespace-nowrap">
              <StatusBadge tone={check.tone} dot>
                {check.value}
              </StatusBadge>
            </TableCell>
            <TableCell className="text-sm text-muted-foreground stacked:w-full">{check.detail}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * How long-term memory stands in one line, then only the checks that need a look; the ones that are fine are folded.
 * While it is disconnected, the way to connect it.
 */
function StatusCard({
  memory,
  service,
  budget,
  failed: failedLearning,
}: {
  memory: {data: MemoryStatus | null; error: string};
  service: {data: ServiceStatus | null; error: string};
  budget: Budget | null;
  /** Learning tasks that ended without learning. */
  failed: number;
}) {
  const feedback = useFeedback();
  const command = useCommand();
  const data = memory.data;
  const [history, setHistory] = useState(false);
  const [catchUp, setCatchUp] = useState(false);
  const seeded = useRef(false);
  useEffect(() => {
    if (data && !seeded.current) {
      seeded.current = true;
      setHistory(!!data.connection.include_history);
    }
  }, [data]);

  if (!data)
    return (
      <Section aria-label="Long-term memory">
        <SectionBody>
          {memory.error ? (
            <LoadError what="long-term memory" onRetry={() => void refreshResources()} />
          ) : (
            <Skeleton className="h-12" />
          )}
        </SectionBody>
      </Section>
    );

  const {attached} = data.connection;
  const receipts = data.receipts ?? [];
  const total = receipts.reduce((sum, row) => sum + row.count, 0);
  const done = receipts.filter(row => row.state === 'done').reduce((sum, row) => sum + row.count, 0);
  const failed = receipts.filter(row => /fail|error/.test(row.state)).reduce((sum, row) => sum + row.count, 0);
  const broken = failed > 0 || !!data.workspace?.error_code;
  const catching = !!data.syncing || total > done + failed;
  const ready = data.limited_memory === false;

  const checks: Check[] = [];
  if (attached) {
    checks.push({label: 'Connected', tone: 'good', value: 'Connected', detail: 'Learns from chats you allowed.'});
    if (broken)
      checks.push({
        label: 'Up to date',
        tone: 'bad',
        value: 'Some items failed',
        detail: failed ? `${failed.toLocaleString()} couldn’t be saved.` : 'The last update failed.',
      });
    // Catching up is its ordinary work: the line at the top says so, and nothing needs a look.
    else if (!catching)
      checks.push({label: 'Up to date', tone: 'good', value: 'Up to date', detail: 'Nothing waiting.'});
    checks.push(
      ready
        ? {label: 'Usable', tone: 'good', value: 'Ready', detail: 'The assistant can recall from it now.'}
        : {
            label: 'Usable',
            tone: 'warn',
            value: 'Limited',
            detail: 'Until it’s ready, replies use notes and message search.',
          },
    );
    if (failedLearning)
      checks.push({
        label: 'Learning',
        tone: 'bad',
        value: `${failedLearning.toLocaleString()} failed`,
        detail: (
          <a className="link" href={href('memory', {view: 'longterm', tab: 'actions'})}>
            Run it again
          </a>
        ),
      });
  }
  checks.push(...serviceChecks(service));
  const look = checks.filter(check => check.tone !== 'good');
  const fine = checks.filter(check => check.tone === 'good');

  const title = !attached
    ? 'Not connected'
    : broken
      ? 'Connected, but some items failed'
      : catching
        ? 'Connected and catching up'
        : ready
          ? 'Connected and up to date'
          : 'Connected, but not ready yet';
  const tone: Tone = look.some(check => check.tone === 'bad')
    ? 'bad'
    : look.length
      ? 'warn'
      : attached
        ? 'good'
        : 'neutral';
  // The trial limit of memory search runs once, not by the month.
  const spent = budget && budget.thinking_spent_usd + (budget.mode === 'monthly' ? budget.counted_toward_cap_usd : 0);
  const summary = !attached
    ? 'Nocheh uses its notes and message search instead, and sends nothing to long-term memory.'
    : [
        total === done
          ? `${done.toLocaleString()} ${done === 1 ? 'item' : 'items'} saved`
          : `${done.toLocaleString()} of ${total.toLocaleString()} items saved`,
        spent !== null && `${usd(spent)} spent this month`,
        // Another engine can replace it later.
        data.engine && `Engine: ${data.engine.name}`,
      ]
        .filter(Boolean)
        .join(' · ');

  const change = async (attach: boolean) => {
    if (
      !attach &&
      !(await feedback.confirm({
        title: 'Disconnect long-term memory?',
        body: 'Nocheh stops sending new things to it and stops recalling from it. Your messages and notes are kept.',
        confirm: 'Disconnect',
        danger: true,
      }))
    )
      return;
    const result = await command.run('/memory/longterm', {
      attached: attach,
      include_history: history,
      catch_up: catchUp,
      expected_revision: data.connection.revision ?? 0,
    });
    if (result)
      feedback.toast(attach ? 'Long-term memory connected. It is catching up now.' : 'Long-term memory disconnected.');
  };

  return (
    <Section aria-label="Long-term memory">
      <SectionHeader
        title={
          <>
            <Dot tone={tone} /> {title}
          </>
        }
        description={summary}
        action={
          attached && (
            <Action variant="outline" size="sm" busy={command.busy} onClick={() => void change(false)}>
              Disconnect
            </Action>
          )
        }
      />
      {memory.error && (
        <div className="px-4 pb-3">
          <LoadError what="the latest status" onRetry={() => void refreshResources()} />
        </div>
      )}
      {look.length > 0 && <CheckTable label="Needs a look" checks={look} />}
      {(command.error || !attached) && (
        <SectionBody className="space-y-3">
          {!attached && (
            <fieldset className="space-y-2">
              <legend className="mb-1 text-sm font-medium">When connecting</legend>
              <TickLine checked={history} onChange={setHistory}>
                Include older history you already agreed to share
              </TickLine>
              <TickLine checked={catchUp} onChange={setCatchUp}>
                Catch up on messages that arrived while it was disconnected
              </TickLine>
              <p className="text-xs text-muted-foreground">
                This doesn’t allow learning from anything you haven’t already allowed.
              </p>
            </fieldset>
          )}
          {command.error && (
            <Notice
              tone={command.error === CONFLICT_TEXT ? 'warn' : 'bad'}
              action={
                command.error === CONFLICT_TEXT && (
                  <Button variant="outline" size="sm" onClick={() => void refreshResources().then(command.clear)}>
                    Reload
                  </Button>
                )
              }
            >
              {command.error}
            </Notice>
          )}
          {!attached && (
            <Action busy={command.busy} onClick={() => void change(true)}>
              Connect long-term memory
            </Action>
          )}
        </SectionBody>
      )}
      <Details
        summary={
          !fine.length
            ? 'Details'
            : look.length
              ? `${many(fine.length, 'other check is', 'other checks are')} fine`
              : `All ${fine.length} checks are fine`
        }
        className="border-t px-4 py-2.5"
      >
        {fine.length > 0 && (
          <div className="-mx-4 border-y">
            <CheckTable label="Checks that are fine" checks={fine} />
          </div>
        )}
        <div className="pt-2.5">
          <Technical value={data} />
        </div>
      </Details>
    </Section>
  );
}

/** The memory service's own checks; none until they are known. */
function serviceChecks(service: {data: ServiceStatus | null; error: string}): Check[] {
  const data = service.data;
  if (!data)
    return service.error
      ? [{label: 'Memory service', tone: 'warn', value: 'Not checked', detail: 'Couldn’t check the memory service.'}]
      : [];
  const running = data.running,
    model = data.reasoning_provider_configured,
    key = data.embedding_credential;
  return [
    {
      label: 'Memory service',
      tone: running ? 'good' : 'warn',
      value: running ? 'Running' : 'Stopped',
      detail: 'The program that stores and learns.',
    },
    {
      label: 'Model for memory',
      tone: model ? 'good' : 'warn',
      value: model ? 'Chosen' : 'Not chosen',
      detail: model ? (
        'The model that learns facts from messages.'
      ) : (
        <a className="link" href={href('settings', {view: 'models'})}>
          Choose
        </a>
      ),
    },
    {
      label: 'Key for memory search',
      tone: key ? 'good' : 'warn',
      value: key ? 'Added' : 'Missing',
      detail: 'Lets memory find facts by meaning.',
    },
  ];
}

/** One limit as a row: what is used of it, how much is left, and changing it. */
function LimitRow({
  label,
  used,
  limit,
  left,
  onChange,
}: {
  label: string;
  used: number;
  /** Null while there is no limit. */
  limit: number | null;
  left: number | null;
  onChange?: () => void;
}) {
  return (
    // On a phone the button stays beside the name, and what is used takes a line of its own.
    <TableRow>
      <TableHead scope="row" className="font-normal stacked:flex-1">
        {label}
      </TableHead>
      <TableCell className="stacked:order-last stacked:w-full">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="tabular text-sm sm:w-36">
            <span className="font-semibold">{usd(used)}</span>
            <span className="text-muted-foreground">{limit === null ? ', no limit' : ` of ${usd(limit)}`}</span>
          </p>
          {limit !== null && limit > 0 && left !== null && (
            <Meter
              value={(100 * used) / limit}
              tone={left <= 0 ? 'bad' : used / limit > 0.8 ? 'warn' : 'neutral'}
              label={label + ': limit used'}
              className="w-40"
            />
          )}
          {left !== null && <p className="text-xs text-muted-foreground">{usd(left)} left</p>}
        </div>
      </TableCell>
      <TableCell className="text-right">
        {onChange && (
          <Button variant="outline" size="sm" aria-label={'Change: ' + label} onClick={onChange}>
            Change
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}

/** This month's two limits as one small table; each limit is changed in its own dialog. */
function BudgetCard({budget, editable}: {budget: Snapshot<Budget>; editable: boolean}) {
  const data = budget.data;
  const [editing, setEditing] = useState<'search' | 'thinking' | null>(null);
  const monthly = data?.mode === 'monthly';
  return (
    <Section>
      <SectionHeader
        title="Limits this month"
        description={editable ? undefined : 'Connect long-term memory to change the limits.'}
      />
      {budget.error && (
        <div className="px-4 pb-3">
          <LoadError what="the limits" onRetry={() => void refreshResources()} />
        </div>
      )}
      {!data && !budget.error && <LoadingRows rows={2} />}
      {data && (
        <>
          <Table stack aria-label="Limits this month">
            <TableHeader className="sr-only">
              <TableRow>
                <TableHead scope="col">Limit</TableHead>
                <TableHead scope="col">Used</TableHead>
                <TableHead scope="col">Change</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <LimitRow
                label="Memory search spending"
                used={data.counted_toward_cap_usd}
                limit={data.limit_usd}
                left={data.remaining_usd}
                onChange={editable ? () => setEditing('search') : undefined}
              />
              <LimitRow
                label="Memory thinking spending"
                used={data.thinking_spent_usd}
                limit={data.thinking_limit_usd}
                left={data.thinking_remaining_usd}
                onChange={editable ? () => setEditing('thinking') : undefined}
              />
            </TableBody>
          </Table>
          <SectionBody className="space-y-1.5 border-t py-2.5 text-xs text-muted-foreground">
            {!monthly && (
              <p>Memory search has a one-time trial limit of {usd(data.limit_usd)} until you set a monthly limit.</p>
            )}
            {!!data.thinking_unpriced_requests && (
              <p className="text-warning">
                {data.thinking_unpriced_requests.toLocaleString()} thinking{' '}
                {data.thinking_unpriced_requests === 1 ? 'request has' : 'requests have'} no known price and{' '}
                {data.thinking_unpriced_requests === 1 ? 'isn’t' : 'aren’t'} counted. While a thinking limit is on, a
                model without a known price can’t think.
              </p>
            )}
            <Details summary="How this is counted">
              <div className="space-y-1.5">
                <p>
                  Search so far: about {usd(data.estimated_embedding_cost_usd)} for{' '}
                  {data.embedding_requests.toLocaleString()} searches ({data.embedding_tokens.toLocaleString()} tokens
                  reported). Thinking so far: {data.reasoning_requests.toLocaleString()} requests, at the model’s list
                  price. Both are estimates, not your provider’s bill
                  {monthly ? ', and both start again each month' : ''}.
                </p>
                {!!data.embedding_unreported_requests && (
                  <p>
                    {data.embedding_unreported_requests.toLocaleString()}{' '}
                    {data.embedding_unreported_requests === 1 ? 'search came' : 'searches came'} back without a usage
                    report, so each still counts its full reserved amount.
                  </p>
                )}
                {(!!data.released_error_holds_usd || !!data.legacy_error_exposure_unverified_usd) && (
                  <p>
                    {usd(data.released_error_holds_usd ?? 0)} reserved for failed searches was given back this month
                    {data.legacy_error_exposure_unverified_usd
                      ? `; ${usd(data.legacy_error_exposure_unverified_usd)} of older failures can’t be checked and isn’t counted as spending`
                      : ''}
                    .
                  </p>
                )}
              </div>
            </Details>
          </SectionBody>
          <Dialog
            open={editing === 'search'}
            onOpenChange={open => !open && setEditing(null)}
            title="Spending limit for memory search"
            description="Nocheh stops searching memory for the month at this limit."
          >
            <LimitForm budget={data} />
          </Dialog>
          <Dialog
            open={editing === 'thinking'}
            onOpenChange={open => !open && setEditing(null)}
            title="Spending limit for memory thinking"
            description="Nocheh stops memory thinking for the month at this limit. Learning that is already running can go a little past it."
          >
            <ThinkingLimitForm budget={data} />
          </Dialog>
        </>
      )}
    </Section>
  );
}

function ThinkingLimitForm({budget}: {budget: Budget}) {
  const feedback = useFeedback();
  const command = useCommand();
  const saved = budget.thinking_limit_cents;
  const [on, setOn] = useState<boolean | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState('');
  const enabled = on ?? saved !== null;
  const max = budget.max_thinking_limit_cents / 100;
  const savedText = saved === null ? null : (saved / 100).toFixed(2);
  const value = draft ?? savedText ?? '';
  const changed = enabled !== (saved !== null) || (enabled && value.trim() !== savedText);
  const save = async () => {
    setProblem('');
    let cents: number | null = null;
    if (enabled) {
      if (!/^\d{1,5}(\.\d{1,2})?$/.test(value.trim())) return setProblem('Enter an amount like 40 or 25.50.');
      cents = Math.round(Number(value) * 100);
      if (cents > budget.max_thinking_limit_cents) return setProblem(`The highest limit is ${usd(max)}.`);
    }
    const result = await command.run<Budget>('/honcho/budget', {
      thinking_limit_cents: cents,
      expected_revision: budget.revision,
    });
    if (result) {
      setOn(null);
      setDraft(null);
      feedback.toast(
        result.thinking_limit_usd === null
          ? 'Memory thinking has no spending limit now.'
          : `Memory thinking is limited to ${usd(result.thinking_limit_usd)} a month.`,
      );
    }
  };
  return (
    <form
      className="space-y-3"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex items-center gap-3">
        <Switch
          id="thinking-limit-on"
          checked={enabled}
          aria-label="Limit thinking spending each month"
          onCheckedChange={checked => {
            setOn(checked);
            setProblem('');
            command.clear();
          }}
        />
        <label htmlFor="thinking-limit-on" className="text-sm">
          Limit thinking spending each month
        </label>
      </div>
      {enabled && (
        <FormField
          label="Monthly limit (US dollars)"
          htmlFor="thinking-limit"
          error={problem}
          hint={`From $0 (pause) to ${usd(max)}. Spent so far this month: ${usd(budget.thinking_spent_usd)}.`}
        >
          <div className="relative w-40">
            <span className="pointer-events-none absolute top-2 left-3 text-sm text-muted-foreground">$</span>
            <Input
              id="thinking-limit"
              inputMode="decimal"
              className="pl-6"
              value={value}
              onChange={event => {
                setDraft(event.target.value);
                setProblem('');
                command.clear();
              }}
            />
          </div>
        </FormField>
      )}
      <Action type="submit" busy={command.busy} disabled={!changed}>
        Save
      </Action>
      {command.error && <Notice tone="bad">{command.error}</Notice>}
    </form>
  );
}

function LimitForm({budget}: {budget: Budget}) {
  const feedback = useFeedback();
  const command = useCommand();
  const [draft, setDraft] = useState<string | null>(null);
  const [base, setBase] = useState(budget.revision);
  const [problem, setProblem] = useState('');
  const [adopt, setAdopt] = useState(false);
  useEffect(() => {
    if (draft === null || adopt) setBase(budget.revision);
    setAdopt(false);
  }, [budget.revision, draft, adopt]);
  const value = draft ?? (budget.limit_cents / 100).toFixed(2);
  const max = budget.max_limit_cents / 100;
  const conflict = base !== budget.revision || command.error === CONFLICT_TEXT;
  const save = async () => {
    setProblem('');
    if (!/^\d{1,5}(\.\d{1,2})?$/.test(value.trim())) return setProblem('Enter an amount like 5 or 7.50.');
    const cents = Math.round(Number(value) * 100);
    if (cents > budget.max_limit_cents) return setProblem(`The highest limit is ${usd(max)}.`);
    const result = await command.run<Budget>('/honcho/budget', {limit_cents: cents, expected_revision: base});
    if (result) {
      setDraft(null);
      setBase(result.revision);
      feedback.toast(`Monthly limit set to ${usd(result.limit_cents / 100)}.`);
    }
  };
  return (
    <form
      className="space-y-3"
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <FormField
          label="Monthly limit (US dollars)"
          htmlFor="memory-limit"
          error={problem}
          hint={`From $0 (pause) to ${usd(max)}.`}
        >
          <div className="relative w-40">
            <span className="pointer-events-none absolute top-2 left-3 text-sm text-muted-foreground">$</span>
            <Input
              id="memory-limit"
              inputMode="decimal"
              className="pl-6"
              value={value}
              onChange={event => {
                setDraft(event.target.value);
                setProblem('');
                command.clear();
              }}
            />
          </div>
        </FormField>
        <Action
          type="submit"
          className="mb-[22px]"
          busy={command.busy}
          disabled={
            draft === null ||
            conflict ||
            // The same amount still turns the trial into a monthly limit.
            (budget.mode === 'monthly' && value.trim() === (budget.limit_cents / 100).toFixed(2))
          }
        >
          Save limit
        </Action>
      </div>
      {conflict ? (
        <Notice
          tone="warn"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                command.clear();
                await refreshResources();
                setAdopt(true);
              }}
            >
              Reload
            </Button>
          }
        >
          {CONFLICT_TEXT}
        </Notice>
      ) : (
        command.error && <Notice tone="bad">{command.error}</Notice>
      )}
    </form>
  );
}

type Kind = 'workspace' | 'peer' | 'session';
const kindText: Record<Kind, string> = {
  workspace: 'Memory spaces',
  peer: 'People and assistants',
  session: 'Conversations',
};

function Browse({running, workspace}: {running: boolean; workspace: string}) {
  const [kind, setKind] = useState<Kind>('peer');
  const [space, setSpace] = useState('');
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const chosenSpace = space || workspace;
  const look = async () => {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setResult(
        await apiPost('/honcho/read', {
          args: kind === 'workspace' ? ['workspace', 'list'] : [kind, 'list', '-w', chosenSpace.trim()],
        }),
      );
    } catch (failure) {
      setError(errorWords(failure));
    } finally {
      setBusy(false);
    }
  };
  const items = listItems(result);
  return (
    <Section>
      <SectionHeader
        title="What it remembers"
        description="Look at what long-term memory has stored. Looking doesn’t change anything."
      />
      <SectionBody className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <FormField label="Show" htmlFor="browse-kind" className="w-56">
            <NativeSelect
              id="browse-kind"
              value={kind}
              onChange={event => {
                setKind(event.target.value as Kind);
                setResult(null);
              }}
            >
              {(Object.keys(kindText) as Kind[]).map(value => (
                <NativeSelectOption key={value} value={value}>
                  {kindText[value]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>
          {kind !== 'workspace' && (
            <FormField label="Memory space" htmlFor="browse-space" className="min-w-48 flex-1">
              <Input
                id="browse-space"
                value={space}
                placeholder={workspace || 'Memory space ID'}
                onChange={event => {
                  setSpace(event.target.value);
                  setResult(null);
                }}
              />
            </FormField>
          )}
          <Action
            variant="outline"
            busy={busy}
            disabled={!running || (kind !== 'workspace' && !chosenSpace.trim())}
            onClick={() => void look()}
          >
            Look
          </Action>
        </div>
        {!running && <p className="text-sm text-muted-foreground">Available while the memory service is running.</p>}
        {error && <Notice tone="bad">{error}</Notice>}
        {result?.error && <Notice tone="warn">{errorWords(result.error)}</Notice>}
        {result && !result.error && (
          <>
            {items.length ? (
              <List bordered>
                {items.slice(0, 50).map((item, index) => (
                  <li key={index} className="px-4 py-2 text-sm break-all">
                    {item}
                  </li>
                ))}
              </List>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing stored here yet.</p>
            )}
            {result.complete === false && (
              <p className="text-xs text-muted-foreground">Only the first page is shown.</p>
            )}
            <Technical value={result} summary="Full answer" />
          </>
        )}
      </SectionBody>
    </Section>
  );
}

/** The names or ids in the first list found in a read answer. */
function listItems(value: any): string[] {
  if (!value || typeof value !== 'object') return [];
  const list = Array.isArray(value) ? value : Object.values(value).find(Array.isArray);
  if (!Array.isArray(list)) return [];
  return list.map(item =>
    typeof item === 'string' ? item : String(item?.name ?? item?.title ?? item?.id ?? JSON.stringify(item)),
  );
}
