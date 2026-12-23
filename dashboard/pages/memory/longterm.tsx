/**
 * Memory › Long-term: whether long-term memory is connected, up to date and
 * usable; connecting it; its monthly spending limit; re-running or replacing
 * it; the facts it learned with where each came from; and a look at what it holds.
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
import {refreshResources, useResource} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {Action} from '../../ui/action';
import {Technical} from '../../ui/details';
import {FormField, TickLine} from '../../ui/form';
import {Section, SectionBody, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {StatusBadge, type Tone} from '../../ui/status';
import {Dialog, useFeedback} from '../../ui/overlay';
import {SubPanel, SubTabs} from '../../ui/page';
import {HiddenFacts} from './hidden-facts';
import {LongTermFacts} from './longterm-facts';
import {Rebuild} from './rebuild';
import {RetireOldFactsCard} from './retire-old-facts';
import {CONFLICT_TEXT, errorWords, useCommand} from './shared';
import {Meter} from '../../ui/stat';
import {List} from '../../ui/list';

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

const subTabs = ['status', 'actions', 'facts', 'cleanup'] as const;

export function LongTerm() {
  const memory = useResource<MemoryStatus>('/memory/longterm', 10000);
  const service = useResource<ServiceStatus>('/honcho/status', 30000);
  const attached = !!memory.data?.connection.attached;
  // Memory that is on can have its limits changed (ADR-0338).
  const budgetEditable = attached;
  // A link to one chat's or one person's facts opens on the facts.
  const chosen = useParam('tab');
  const chat = useParam('chat'),
    about = useParam('about');
  const filtered = !!chat || !!about;
  const tab = subTabs.find(id => id === chosen) ?? (filtered ? 'facts' : 'status');
  return (
    <>
      <SubTabs
        label="Long-term memory"
        value={tab}
        onChange={next => setParams({tab: next})}
        tabs={[
          {id: 'status', label: 'Status and limits'},
          {id: 'actions', label: 'Re-run and look'},
          {id: 'facts', label: 'Facts it learned'},
          {id: 'cleanup', label: 'Clean up'},
        ]}
      />
      <SubPanel id="status" current={tab}>
        <div className="grid items-start gap-5 xl:grid-cols-[3fr_2fr]">
          <StatusCard memory={memory} service={service} />
          <div className="grid gap-5">
            <BudgetCard editable={budgetEditable} />
          </div>
        </div>
      </SubPanel>
      <SubPanel id="actions" current={tab}>
        <div className="grid items-start gap-5 xl:grid-cols-[3fr_2fr]">
          {memory.data && <Rebuild revision={memory.data.connection.revision ?? 0} attached={attached} />}
          {memory.data?.engine?.capabilities?.inspect && (
            <Browse running={!!service.data?.running} workspace={memory.data.workspace?.id ?? ''} />
          )}
        </div>
      </SubPanel>
      <SubPanel id="facts" current={tab}>
        {memory.data && <LongTermFacts />}
      </SubPanel>
      {/* Honcho's clean-up on top, the hidden facts from either clean-up below it at full width (ADR-0298, ADR-0299). */}
      <SubPanel id="cleanup" current={tab}>
        <div className="grid gap-5">
          <RetireOldFactsCard />
          {memory.data && <HiddenFacts />}
        </div>
      </SubPanel>
    </>
  );
}

/** One line of the status table: what is checked, how it stands, and what that means. */
function StatusRow({label, tone, value, detail}: {label: string; tone: Tone; value: string; detail?: ReactNode}) {
  return (
    // On a phone the check and its status share a line and what it means sits under them.
    <TableRow>
      <TableHead scope="row" className="font-normal stacked:flex-1">
        {label}
      </TableHead>
      <TableCell className="whitespace-nowrap">
        <StatusBadge tone={tone} dot>
          {value}
        </StatusBadge>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground stacked:w-full">{detail}</TableCell>
    </TableRow>
  );
}

function StatusCard({
  memory,
  service,
}: {
  memory: {data: MemoryStatus | null; error: string};
  service: {data: ServiceStatus | null; error: string};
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
      <Section>
        <SectionHeader title="Long-term memory" />
        <SectionBody>
          {memory.error ? (
            <LoadError what="long-term memory" onRetry={() => void refreshResources()} />
          ) : (
            <Skeleton className="h-48" />
          )}
        </SectionBody>
      </Section>
    );

  const {attached} = data.connection;
  const receipts = data.receipts ?? [];
  const total = receipts.reduce((sum, row) => sum + row.count, 0);
  const done = receipts.filter(row => row.state === 'done').reduce((sum, row) => sum + row.count, 0);
  const failed = receipts.filter(row => /fail|error/.test(row.state)).reduce((sum, row) => sum + row.count, 0);
  const catching = !!data.syncing || (attached && total > done + failed);

  const connected: [Tone, string, string] = !attached
    ? ['neutral', 'Not connected', 'Nocheh uses its notes and message search instead.']
    : ['good', 'Connected', 'Learns from chats you allowed.'];
  const fresh: [Tone, string, ReactNode] = !attached
    ? ['neutral', 'Paused', 'Nothing is sent while disconnected.']
    : failed > 0 || data.workspace?.error_code
      ? ['bad', 'Some items failed', failed ? `${failed} couldn’t be saved.` : 'The last update failed.']
      : catching
        ? [
            'info',
            'Catching up',
            total ? (
              <div className="space-y-1.5">
                <Meter value={(100 * done) / total} label="Saved to long-term memory" />
                <span>
                  {done.toLocaleString()} of {total.toLocaleString()} saved
                </span>
              </div>
            ) : (
              'Preparing what it learned.'
            ),
          ]
        : ['good', 'Up to date', total ? `${done.toLocaleString()} items saved.` : 'Nothing waiting.'];
  const usable: [Tone, string, string] =
    data.limited_memory === false
      ? ['good', 'Ready', 'The assistant can recall from it now.']
      : ['warn', 'Limited', 'Until it’s ready, replies use notes and message search.'];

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
    <Section>
      <SectionHeader
        title="Long-term memory"
        description="Remembers across chats and months, beyond the assistant’s short notes."
        action={
          data.engine && (
            <StatusBadge tone="neutral" title="The memory engine Nocheh uses. Another engine can replace it later.">
              Engine: {data.engine.name}
            </StatusBadge>
          )
        }
      />
      {memory.error && (
        <div className="px-4 pb-3">
          <LoadError what="the latest status" onRetry={() => void refreshResources()} />
        </div>
      )}
      <Table stack aria-label="Long-term memory status" className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-2/5 sm:w-1/4">
              Check
            </TableHead>
            <TableHead scope="col" className="sm:w-1/4">
              Status
            </TableHead>
            <TableHead scope="col">What it means</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <StatusRow label="Connected" tone={connected[0]} value={connected[1]} detail={connected[2]} />
          <StatusRow label="Up to date" tone={fresh[0]} value={fresh[1]} detail={fresh[2]} />
          <StatusRow label="Usable" tone={usable[0]} value={usable[1]} detail={usable[2]} />
          <ServiceChecks service={service} />
        </TableBody>
      </Table>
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
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Technical value={data} />
          {attached ? (
            <Action variant="destructive" size="sm" busy={command.busy} onClick={() => void change(false)}>
              Disconnect
            </Action>
          ) : (
            <Action busy={command.busy} onClick={() => void change(true)}>
              Connect long-term memory
            </Action>
          )}
        </div>
      </SectionBody>
    </Section>
  );
}

/** The memory service's own checks, as rows of the status table. */
function ServiceChecks({service}: {service: {data: ServiceStatus | null; error: string}}) {
  if (!service.data)
    return (
      <TableRow>
        <TableCell colSpan={3} className="text-sm text-muted-foreground">
          {service.error ? 'Couldn’t check the memory service.' : 'Checking the memory service…'}
        </TableCell>
      </TableRow>
    );
  const rows: [string, boolean, string, ReactNode][] = [
    [
      'Memory service',
      service.data.running,
      service.data.running ? 'Running' : 'Stopped',
      'The program that stores and learns.',
    ],
    [
      'Model for memory',
      service.data.reasoning_provider_configured,
      service.data.reasoning_provider_configured ? 'Chosen' : 'Not chosen',
      service.data.reasoning_provider_configured ? (
        'The model that learns facts from messages.'
      ) : (
        <a className="link" href="#settings?view=models">
          Choose
        </a>
      ),
    ],
    [
      'Key for memory search',
      service.data.embedding_credential,
      service.data.embedding_credential ? 'Added' : 'Missing',
      'Lets memory find facts by meaning.',
    ],
  ];
  return (
    <>
      {rows.map(([label, ok, value, detail]) => (
        <StatusRow key={label} label={label} tone={ok ? 'good' : 'warn'} value={value} detail={detail} />
      ))}
    </>
  );
}

/** This month's two limits as one small table; each limit is changed in its own dialog. */
function BudgetCard({editable}: {editable: boolean}) {
  const budget = useResource<Budget>('/honcho/budget', 15000);
  const data = budget.data;
  const [editing, setEditing] = useState<'search' | 'thinking' | null>(null);
  const monthly = data?.mode === 'monthly';
  return (
    <Section>
      <SectionHeader
        title="Limits this month"
        description="Memory search and memory thinking each have their own spending limit. Thinking has none until you set one."
      />
      {budget.error && (
        <div className="px-4 pb-3">
          <LoadError what="the limits" onRetry={() => void refreshResources()} />
        </div>
      )}
      {!data && !budget.error && <LoadingRows rows={2} />}
      {data && (
        <>
          <Table aria-label="Limits this month" className="table-fixed">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Limit</TableHead>
                <TableHead scope="col">Used</TableHead>
                <TableHead scope="col" className="w-28">
                  <span className="sr-only">Change</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableHead scope="row" className="align-top font-normal">
                  Memory search spending
                </TableHead>
                <TableCell className="space-y-1.5">
                  <p className="tabular text-sm">
                    <span className="font-semibold">{usd(data.counted_toward_cap_usd)}</span>
                    <span className="text-muted-foreground"> of {usd(data.limit_usd)}</span>
                  </p>
                  {data.limit_usd > 0 && (
                    <Meter
                      value={(100 * data.counted_toward_cap_usd) / data.limit_usd}
                      tone={
                        data.remaining_usd <= 0
                          ? 'bad'
                          : data.counted_toward_cap_usd / data.limit_usd > 0.8
                            ? 'warn'
                            : 'neutral'
                      }
                      label="Spending limit used"
                    />
                  )}
                  <p className="text-xs text-muted-foreground">{usd(data.remaining_usd)} left</p>
                </TableCell>
                <TableCell className="text-right">
                  {editable && (
                    <Button variant="outline" size="sm" onClick={() => setEditing('search')}>
                      Change
                    </Button>
                  )}
                </TableCell>
              </TableRow>
              <TableRow>
                <TableHead scope="row" className="align-top font-normal">
                  Memory thinking spending
                </TableHead>
                <TableCell className="space-y-1.5">
                  <p className="tabular text-sm">
                    <span className="font-semibold">{usd(data.thinking_spent_usd)}</span>
                    <span className="text-muted-foreground">
                      {data.thinking_limit_usd === null ? ', no limit' : ` of ${usd(data.thinking_limit_usd)}`}
                    </span>
                  </p>
                  {data.thinking_limit_usd !== null && data.thinking_remaining_usd !== null && (
                    <>
                      {data.thinking_limit_usd > 0 && (
                        <Meter
                          value={(100 * data.thinking_spent_usd) / data.thinking_limit_usd}
                          tone={
                            data.thinking_remaining_usd <= 0
                              ? 'bad'
                              : data.thinking_spent_usd / data.thinking_limit_usd > 0.8
                                ? 'warn'
                                : 'neutral'
                          }
                          label="Thinking spending limit used"
                        />
                      )}
                      <p className="text-xs text-muted-foreground">{usd(data.thinking_remaining_usd)} left</p>
                    </>
                  )}
                  <p className="text-xs text-muted-foreground">{data.reasoning_requests.toLocaleString()} requests</p>
                </TableCell>
                <TableCell className="text-right">
                  {editable && (
                    <Button variant="outline" size="sm" onClick={() => setEditing('thinking')}>
                      Change
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          <SectionBody className="space-y-1.5 text-xs text-muted-foreground">
            <p>
              Estimated search cost so far: {usd(data.estimated_embedding_cost_usd)} for{' '}
              {data.embedding_requests.toLocaleString()} searches ({data.embedding_tokens.toLocaleString()} tokens
              reported). Thinking is counted at the model’s list price. Both are estimates, not your provider’s bill.
            </p>
            {!!data.thinking_unpriced_requests && (
              <p className="text-warning">
                {data.thinking_unpriced_requests.toLocaleString()} thinking{' '}
                {data.thinking_unpriced_requests === 1 ? 'request has' : 'requests have'} no known price and{' '}
                {data.thinking_unpriced_requests === 1 ? 'isn’t' : 'aren’t'} counted. While a thinking limit is on, a
                model without a known price can’t think.
              </p>
            )}
            {!!data.embedding_unreported_requests && (
              <p className="text-warning">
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
            {!monthly && (
              <p>Memory search has a one-time trial limit of {usd(data.limit_usd)} until you set a monthly limit.</p>
            )}
            {!editable && <p>Connect long-term memory to change the limits.</p>}
            {monthly && <p>Both reset each month.</p>}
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
