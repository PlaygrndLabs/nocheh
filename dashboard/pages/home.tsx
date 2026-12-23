/** Home: one line on how Nocheh is, a few numbers for today, what needs the owner, and what is left to set up. */
import {AlertTriangle, ArrowRight, Check, CheckCircle2, Circle, CircleDashed} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Skeleton} from '@/components/ui/skeleton';
import {setupSteps, type SetupStep} from '../lib/get-started';
import {useResource} from '../lib/resource';
import {href} from '../lib/routes';
import {useSettings} from '../lib/settings';
import {memoryAvailability} from '../lib/supervision';
import {sendIssue} from '../lib/system-health';
import {List, ListRow} from '../ui/list';
import {Page} from '../ui/page';
import {Section, SectionHeader} from '../ui/section';
import {Stat} from '../ui/stat';
import {EmptyState, LoadError, LoadingRows} from '../ui/states';
import {Dot, type Tone} from '../ui/status';
import {useDecisionLine} from './inbox/decision-lines';
import {byNewest, fromNow, type DecisionList} from './inbox/shared';
import {day, localDay, taskQueries, type TaskPage} from './tasks/model';

type Item = {tone: Tone; text: string; detail?: string; link: string; action: string};

const money = (value: number) =>
  value === 0 ? '$0' : value < 0.01 ? '<$0.01' : '$' + value.toFixed(value < 10 ? 2 : 0);
/** Waiting decisions shown here; the inbox has the rest. */
const DECISIONS = 5;
/** Tasks finished this week shown here; the Tasks page has the rest. */
const FINISHED = 5;

export default function Home() {
  const monitoring = useResource<any>('/monitoring', 15000);
  const status = useResource<any>('/status', 30000);
  const decisions = useResource<DecisionList>('/decisions?limit=' + DECISIONS, 30000);
  const decisionLine = useDecisionLine();
  const due = useResource<TaskPage>(`/tasks?${taskQueries.today}&scope=all&limit=1`, 60000);
  const done = useResource<TaskPage>(`/tasks?${taskQueries.done}&scope=all&limit=${FINISHED}`, 60000);
  const memory = useResource<any>('/memory/longterm', 30000);
  const usage = useResource<any>('/usage?days=1', 60000);
  const settings = useSettings();
  const setup = settings.data ? setupSteps(settings.data, monitoring.data?.runtime?.status?.telegram_details) : [];
  // Steps still open are listed under Get started, so they aren't repeated as things that need you.
  const open = new Set(setup.filter(step => !step.done).map(step => step.id));

  const m = monitoring.data;
  const counts: {state: string; count: number}[] = m?.workflows?.counts ?? [];
  const sum = (...states: string[]) => counts.filter(c => states.includes(c.state)).reduce((n, c) => n + c.count, 0);
  const failed = sum('failed', 'retryable_failed');
  const uncertain = sum('ambiguous');
  const services: any[] = m?.services ?? [];
  const down = services.filter(s => s.expected_state === 'running' && !['running', 'healthy'].includes(s.state));
  const routes: any[] = m?.routes ?? [];
  // Memory search and voice notes need only a key, which Get started asks for.
  const noModel =
    routes.length > 0 && routes.filter(r => !['embedding', 'transcription'].includes(r.part)).some(r => !r.configured);
  const telegram = m?.runtime?.status?.telegram;
  const waiting = decisions.data?.total ?? 0;
  const availability = memoryAvailability(memory.data, !!memory.error && !memory.data);

  const items: Item[] = [];
  if (m?.application?.ok === false)
    items.push({
      tone: 'bad',
      text: 'Nocheh isn’t answering',
      detail: 'Its main service is down.',
      link: href('system'),
      action: 'Check system',
    });
  if (noModel && !open.has('model'))
    items.push({
      tone: 'warn',
      text: 'No model is set up for every part',
      detail: 'Messages are kept and answered once a model is chosen.',
      link: href('settings', {view: 'models'}),
      action: 'Choose a model',
    });
  if (down.length)
    items.push({
      tone: 'bad',
      text:
        down.length === 1
          ? `${down[0].purpose || down[0].service} isn’t running`
          : `${down.length} services aren’t running`,
      link: href('system'),
      action: 'Check system',
    });
  if (failed || uncertain)
    items.push({
      tone: failed ? 'bad' : 'warn',
      text: [failed && `${failed} background tasks failed`, uncertain && `${uncertain} have an uncertain result`]
        .filter(Boolean)
        .join(', '),
      link: href('system', {view: 'work', tab: 'tasks'}),
      action: 'Review',
    });
  const sends = sendIssue(m);
  if (sends) items.push(sends);
  if (telegram === 'disabled' && !open.has('telegram'))
    items.push({
      tone: 'neutral',
      text: 'Telegram is turned off',
      detail: 'Nocheh won’t receive or answer messages until it’s on.',
      link: href('settings', {view: 'telegram'}),
      action: 'Telegram settings',
    });
  if (memory.data && availability.state !== 'ready')
    items.push({
      tone: 'warn',
      text: availability.label,
      link: href('memory', {view: 'longterm'}),
      action: 'Open memory',
    });

  const broken = items.filter(item => item.tone === 'bad').length;
  const loading = !m && !monitoring.error;
  // The page's one line: how Nocheh is, then how much waits.
  const summary: {tone: Tone; text: string} | null = loading
    ? null
    : !m
      ? {tone: 'warn', text: 'Nocheh’s status couldn’t be read. It may be restarting.'}
      : {
          tone: broken ? 'bad' : items.length || waiting || open.size ? 'warn' : 'good',
          text: [
            m.application?.ok === false
              ? 'Nocheh isn’t answering.'
              : broken
                ? `Nocheh is running, but ${broken === 1 ? 'one thing isn’t' : `${broken} things aren’t`} working.`
                : 'Nocheh is running.',
            waiting
              ? `${waiting === 1 ? '1 decision waits' : `${waiting} decisions wait`} for you.`
              : items.length || broken
                ? ''
                : open.size
                  ? 'Finish setting it up below.'
                  : 'Nothing needs you.',
          ]
            .filter(Boolean)
            .join(' '),
        };

  const rows: any[] = usage.data?.rows ?? [];
  const cost = rows.reduce((n, r) => n + (r.cost_usd ?? 0), 0);
  const costKnown = rows.every(r => r.cost_complete !== false && r.cost_usd !== null);
  const replies = rows.filter(r => r.part === 'reply').reduce((n, r) => n + (r.calls ?? 0), 0);
  const number = (known: boolean, failed: unknown, value: string) => (known ? value : failed ? '—' : '…');
  const decided = [...(decisions.data?.items ?? [])].sort(byNewest);
  const dueCount = due.data?.counts.today ?? 0;
  const week = new Date(Date.now() - 7 * 86400000).toISOString();
  const finished = (done.data?.tasks ?? []).filter(task => (task.done_at ?? '') >= week);

  return (
    <Page title="Home">
      {summary ? (
        <p className="flex items-center gap-2.5 text-lg font-medium text-balance">
          <Dot tone={summary.tone} className="size-2.5" />
          {summary.text}
        </p>
      ) : (
        <Skeleton className="h-7 w-80 max-w-full" />
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Waiting for you"
          value={number(!!decisions.data, decisions.error, String(waiting))}
          hint={!decisions.data ? undefined : waiting ? 'In your inbox' : 'Nothing to decide'}
          href={href('inbox')}
        />
        <Stat
          label="Tasks for today"
          value={number(!!due.data, due.error, String(dueCount))}
          hint={due.data ? `${due.data.counts.open} open in all` : undefined}
          href={href('tasks', {view: 'today'})}
        />
        <Stat
          label="Replies today"
          value={number(!!usage.data, usage.error, replies.toLocaleString())}
          href={href('usage')}
        />
        <Stat
          label="Cost today"
          value={number(!!usage.data, usage.error, costKnown ? money(cost) : rows.length ? money(cost) + '+' : '$0')}
          hint={usage.data && !costKnown ? 'Some calls can’t be priced' : undefined}
          href={href('usage')}
        />
      </div>

      {monitoring.error && m && <LoadError what="the latest status" />}

      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Section>
            <SectionHeader
              title={
                <>
                  Needs you
                  {waiting + items.length > 0 && (
                    <Badge variant="secondary" className="tabular-nums">
                      {waiting + items.length}
                    </Badge>
                  )}
                </>
              }
              className="border-b"
            />
            {loading || (!decisions.data && !decisions.error) ? (
              <LoadingRows rows={3} />
            ) : items.length + decided.length === 0 ? (
              // Without Nocheh's status, or the waiting decisions, nobody can say that nothing needs the owner.
              m &&
              decisions.data && (
                <EmptyState icon={CheckCircle2} title="Nothing needs you right now">
                  When Nocheh wants to send a message, run something or share a fact, it asks here first.
                </EmptyState>
              )
            ) : (
              <List aria-label="What needs you">
                {items.map(item => (
                  <ListRow
                    key={item.text}
                    href={item.link}
                    icon={AlertTriangle}
                    tone={item.tone}
                    title={item.text}
                    detail={item.detail}
                    action={item.action}
                  />
                ))}
                {decided.map(item => {
                  const {title, summary, where, Icon} = decisionLine(item);
                  return (
                    <ListRow
                      key={item.kind + ':' + item.id}
                      href={href('inbox', {kind: item.kind, decision: item.id})}
                      icon={Icon}
                      title={title}
                      detail={<span className="line-clamp-1">{summary || where}</span>}
                      aside={fromNow(item.created_at)}
                      action="Review"
                    />
                  );
                })}
              </List>
            )}
            {waiting > decided.length && decided.length > 0 && (
              <p className="border-t px-4 py-2.5 text-sm">
                <a className="link" href={href('inbox')}>
                  {waiting - decided.length} more in the inbox
                </a>
              </p>
            )}
            {monitoring.error && !m && (
              <p className="flex flex-wrap items-center gap-2 border-t px-4 py-3 text-sm text-muted-foreground first-of-type:border-t-0">
                <CircleDashed className="size-3.5" aria-hidden /> What isn’t working couldn’t be checked.
                <a className="link" href={href('system')}>
                  Open System
                </a>
              </p>
            )}
            {decisions.error && !decisions.data && (
              <p className="flex flex-wrap items-center gap-2 border-t px-4 py-3 text-sm text-muted-foreground">
                <CircleDashed className="size-3.5" aria-hidden /> Waiting decisions couldn’t be checked.
                <a className="link" href={href('inbox')}>
                  Open inbox
                </a>
              </p>
            )}
          </Section>
        </div>

        <div className="space-y-4">
          {open.size > 0 && <GetStarted steps={setup} />}
          {finished.length > 0 && (
            <Section>
              <SectionHeader
                title="Done this week"
                className="border-b"
                action={
                  <a className="text-sm link" href={href('tasks', {view: 'done'})}>
                    All
                  </a>
                }
              />
              <List aria-label="Done this week">
                {finished.map(task => (
                  <ListRow
                    key={task.id}
                    href={href('tasks', {view: 'done', task: task.id})}
                    media={<Check className="size-4 text-success" aria-hidden />}
                    title={<span className="line-clamp-1 font-normal">{task.title}</span>}
                    aside={day(localDay(task.done_at!))}
                    className="py-2.5"
                  />
                ))}
              </List>
            </Section>
          )}
          <Section>
            <SectionHeader title="What Nocheh keeps" className="border-b" />
            <List aria-label="What Nocheh keeps">
              <ListRow
                href={href('messages')}
                title={<span className="font-normal">Messages</span>}
                aside={number(
                  !!status.data,
                  status.error,
                  Number(status.data?.archive?.events ?? 0).toLocaleString() + ' in all',
                )}
                className="py-2.5"
              />
              <ListRow
                href={href('memory', {view: 'longterm'})}
                title={<span className="font-normal">Long-term memory</span>}
                aside={number(
                  !!memory.data,
                  memory.error,
                  availability.state === 'ready'
                    ? memory.data?.syncing
                      ? 'Catching up'
                      : 'Up to date'
                    : availability.state === 'disabled'
                      ? 'Off'
                      : 'Limited',
                )}
                className="py-2.5"
              />
            </List>
          </Section>
        </div>
      </div>
    </Page>
  );
}

/** What a new installation still needs, in order. It goes away once every step is done. */
function GetStarted({steps}: {steps: SetupStep[]}) {
  const done = steps.filter(step => step.done).length;
  return (
    <Section>
      <SectionHeader
        id="get-started"
        title="Get started"
        action={
          <Badge variant="secondary">
            {done} of {steps.length} done
          </Badge>
        }
        className="border-b"
      />
      <ol aria-labelledby="get-started" className="divide-y">
        {steps.map(step => (
          <ListRow
            key={step.id}
            href={step.done ? undefined : step.link}
            media={
              step.done ? (
                <CheckCircle2 className="size-4 text-success" aria-hidden />
              ) : step.warning ? (
                <AlertTriangle className="size-4 text-warning" aria-hidden />
              ) : (
                <Circle className="size-4 text-muted-foreground" aria-hidden />
              )
            }
            title={
              <span className={step.done ? 'font-normal text-muted-foreground' : undefined}>
                <span className="sr-only">{step.done ? 'Done: ' : 'To do: '}</span>
                {step.title}
              </span>
            }
            detail={step.done ? undefined : <span className="block text-xs">{step.detail}</span>}
            meta={
              !step.done && (
                <span className="inline-flex items-center gap-1 font-medium text-foreground">
                  {step.action} <ArrowRight className="size-3" aria-hidden />
                </span>
              )
            }
            className="py-2.5"
          />
        ))}
      </ol>
    </Section>
  );
}
