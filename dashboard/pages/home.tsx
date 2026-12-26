/** Home: one line on how Nocheh is, a few numbers for today, what needs the owner, today's tasks, and what is left to set up. */
import type {ReactNode} from 'react';
import {AlertTriangle, ArrowRight, Check, CheckCircle2, Circle, CircleDashed} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Skeleton} from '@/components/ui/skeleton';
import {setupSteps, type SetupStep} from '../lib/get-started';
import {useResource} from '../lib/resource';
import {href} from '../lib/routes';
import {useSettings} from '../lib/settings';
import {memoryAvailability} from '../lib/supervision';
import {issues, needLook, type Issue} from '../lib/system-health';
import {cn} from '../lib/utils';
import {LinkButton} from '../ui/action';
import {List, ListRow} from '../ui/list';
import {Page} from '../ui/page';
import {Section, SectionHeader} from '../ui/section';
import {Stat} from '../ui/stat';
import {LoadError} from '../ui/states';
import {Dot, StatusBadge, type Tone} from '../ui/status';
import {useDecisionLine} from './inbox/decision-lines';
import {byNewest, fromNow, type DecisionList} from './inbox/shared';
import {MarkSeen} from './system/mark-seen';
import {day, localDay, localToday, taskQueries, type Task, type TaskPage} from './tasks/model';
import {TaskCheck, useTaskActions} from './tasks/row';

const money = (value: number) =>
  value === 0 ? '$0' : value < 0.01 ? '<$0.01' : '$' + value.toFixed(value < 10 ? 2 : 0);
/** Waiting decisions shown here; the inbox has the rest. */
const DECISIONS = 5;
/** Tasks for today, and tasks finished this week, shown here; the Tasks page has the rest. */
const TASKS = 5;

export default function Home() {
  const monitoring = useResource<any>('/monitoring', 15000);
  const decisions = useResource<DecisionList>('/decisions?limit=' + DECISIONS, 30000);
  const decisionLine = useDecisionLine();
  const due = useResource<TaskPage>(`/tasks?${taskQueries.today}&scope=all&limit=${TASKS}`, 60000);
  const done = useResource<TaskPage>(`/tasks?${taskQueries.done}&scope=all&limit=${TASKS}`, 60000);
  const memory = useResource<any>('/memory/longterm', 30000);
  const usage = useResource<any>('/usage?days=1', 60000);
  const settings = useSettings();
  const setup = settings.data ? setupSteps(settings.data, monitoring.data?.runtime?.status?.telegram_details) : [];
  // Steps still open are listed under Get started, so they aren't repeated as things that need you.
  const open = new Set(setup.filter(step => !step.done).map(step => step.id));

  const m = monitoring.data;
  const waiting = decisions.data?.total ?? 0;
  const availability = memoryAvailability(memory.data, !!memory.error && !memory.data);
  // The same list, and so the same count, as System › Health, System's badge and the foot of the menu.
  const problems = issues(m);
  const items: Issue[] = problems.filter(item => !item.step || !open.has(item.step));
  if (m?.runtime?.status?.telegram === 'disabled' && !open.has('telegram'))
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

  // The page's one line: how Nocheh is, then how much waits.
  const summary: {tone: Tone; text: string} | null =
    !m && !monitoring.error
      ? null
      : !m
        ? {tone: 'warn', text: 'Nocheh’s status couldn’t be read. It may be restarting.'}
        : {
            tone: problems.some(item => item.tone === 'bad')
              ? 'bad'
              : items.length || waiting || open.size
                ? 'warn'
                : 'good',
            text: [
              m.application?.ok === false
                ? 'Nocheh isn’t answering.'
                : problems.length
                  ? `Nocheh is running, but ${needLook(problems.length)}.`
                  : 'Nocheh is running.',
              waiting
                ? `${waiting === 1 ? '1 decision waits' : `${waiting} decisions wait`} for you.`
                : items.length
                  ? ''
                  : open.size
                    ? 'Finish setting it up below.'
                    : decisions.data && 'Nothing needs you.',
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
  const today = due.data?.tasks ?? [];
  const dueCount = due.data?.counts.today ?? 0;
  const week = new Date(Date.now() - 7 * 86400000).toISOString();
  const finished = (done.data?.tasks ?? []).filter(task => (task.done_at ?? '') >= week);

  // Each card shows only when it holds something; the line at the top already says that nothing waits.
  const unchecked = [
    monitoring.error && !m && {text: 'What isn’t working couldn’t be checked.', link: 'system', open: 'Open System'},
    decisions.error &&
      !decisions.data && {text: 'Waiting decisions couldn’t be checked.', link: 'inbox', open: 'Open inbox'},
  ].filter(item => !!item) as {text: string; link: 'system' | 'inbox'; open: string}[];
  const needs = items.length + decided.length + unchecked.length > 0;
  const main = needs || today.length > 0;
  const beside = open.size > 0 || finished.length > 0;

  return (
    <Page title="Home">
      {summary ? (
        <p className="flex items-start gap-2.5 text-lg font-medium text-balance">
          <Dot tone={summary.tone} className="mt-2.25 size-2.5" />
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
          href={href('usage', {days: '1'})}
        />
        <Stat
          label="Cost today"
          value={number(!!usage.data, usage.error, costKnown ? money(cost) : rows.length ? money(cost) + '+' : '$0')}
          hint={usage.data && !costKnown ? 'Some calls can’t be priced' : undefined}
          href={href('usage', {days: '1'})}
        />
      </div>

      {monitoring.error && m && <LoadError what="the latest status" />}

      <div className={cn('grid items-start gap-4', main && beside && 'lg:grid-cols-3')}>
        {main && (
          <div className={cn('space-y-4', beside && 'lg:col-span-2')}>
            {needs && (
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
                {items.length + decided.length > 0 && (
                  <List aria-label="What needs you">
                    {items.map(item => (
                      <ProblemRow key={item.text} item={item} />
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
                  <More href={href('inbox')}>{waiting - decided.length} more in the inbox</More>
                )}
                {unchecked.map(item => (
                  <p
                    key={item.link}
                    className="flex flex-wrap items-center gap-2 border-t px-4 py-3 text-sm text-muted-foreground"
                  >
                    <CircleDashed className="size-3.5" aria-hidden /> {item.text}
                    <a className="link" href={href(item.link)}>
                      {item.open}
                    </a>
                  </p>
                ))}
              </Section>
            )}
            {today.length > 0 && (
              <Section>
                <SectionHeader title="Today" className="border-b" action={<All href={href('tasks')}>All tasks</All>} />
                <List aria-label="Today">
                  {today.map(task => (
                    <TodayRow key={task.id} task={task} />
                  ))}
                </List>
                {dueCount > today.length && (
                  <More href={href('tasks', {view: 'today'})}>{dueCount - today.length} more for today</More>
                )}
              </Section>
            )}
          </div>
        )}

        {beside && (
          <div className="space-y-4">
            {open.size > 0 && <GetStarted steps={setup} />}
            {finished.length > 0 && (
              <Section>
                <SectionHeader
                  title="Done this week"
                  className="border-b"
                  action={<All href={href('tasks', {view: 'done'})}>All</All>}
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
          </div>
        )}
      </div>
    </Page>
  );
}

const All = (props: {href: string; children: string}) => <a className="text-sm link" {...props} />;
/** The last line of a card that shows only the first few. */
const More = ({href, children}: {href: string; children: ReactNode}) => (
  <p className="border-t px-4 py-2.5 text-sm">
    <a className="link" href={href}>
      {children}
    </a>
  </p>
);

/** Something that isn't right, with the way to where it is fixed and, as on System › Health, Mark as seen. */
function ProblemRow({item}: {item: Issue}) {
  const row = {icon: AlertTriangle, tone: item.tone, title: item.text, detail: item.detail};
  if (!item.seen) return <ListRow {...row} href={item.link} action={item.action} />;
  return (
    <ListRow
      {...row}
      // On a phone two buttons have no room beside the words, so they go under them.
      className="max-sm:flex-wrap [&_[data-slot=button]]:rounded-full max-sm:[&>[data-slot=item-actions]]:w-full max-sm:[&>[data-slot=item-actions]]:pl-11"
      controls={
        <>
          <MarkSeen target={item.seen} />
          {item.link && (
            <LinkButton href={item.link} size="sm">
              {item.action}
            </LinkButton>
          )}
        </>
      }
    />
  );
}

/** A task due today or before: ticked off here, opened by its name. */
function TodayRow({task}: {task: Task}) {
  const actions = useTaskActions(task);
  return (
    <ListRow
      media={<TaskCheck task={task} actions={actions} />}
      title={
        <a
          className="font-normal underline-offset-4 hover:underline"
          href={href('tasks', {view: 'today', task: task.id})}
        >
          {task.title}
        </a>
      }
      detail={actions.command.error && <span className="text-destructive">{actions.command.error}</span>}
      aside={
        task.due_on && task.due_on < localToday() ? (
          <StatusBadge tone="bad">
            <span>
              Overdue<span className="max-sm:sr-only"> · {day(task.due_on)}</span>
            </span>
          </StatusBadge>
        ) : (
          task.due_time
        )
      }
      className="py-2.5"
    />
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
