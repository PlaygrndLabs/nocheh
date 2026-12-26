/** System › Backups: the saved backups, each with Restore, copies and exports of them, and a history of past tasks. */
import {useState, type ReactNode} from 'react';
import {Archive, History, Settings} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {NativeSelect, NativeSelectOption} from '@/components/ui/native-select';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useSubTab} from '../../lib/navigation';
import {useResource} from '../../lib/resource';
import {href, setParams} from '../../lib/routes';
import {ago, count, dateTime, jobOutcome, jobState, operationError} from '../../lib/system-format';
import {cn} from '../../lib/utils';
import {Action} from '../../ui/action';
import {FormField} from '../../ui/form';
import {RowName} from '../../ui/list';
import {Dialog} from '../../ui/overlay';
import {SubPanel, SubTabs} from '../../ui/page';
import {Pager} from '../../ui/pager';
import {ActionRow, Section, SectionHeader} from '../../ui/section';
import {EmptyState, LoadError, LoadingRows, Notice} from '../../ui/states';
import {Dot} from '../../ui/status';
import {
  DownloadButton,
  isExport,
  JobDrawer,
  OperationNotices,
  taskName,
  useOperations,
  type Job,
  type OperationAction,
  type Operations,
} from './operations';

type Backup = {id: string; created_at: string; files: number; automatic?: boolean; offsite?: boolean};
type OffsiteStatus = {
  enabled: boolean;
  keep: number;
  bucket: string | null;
  last?: {state: string; at: string; error?: string; bytes?: number; prune_error?: string} | null;
  check?: {state: string; at: string; error?: string} | null;
  last_sent?: {at: string; bytes?: number} | null;
};
type Schedule = {
  enabled: boolean;
  time: string;
  time_zone: string;
  keep: number;
  next_at: string | null;
  skipped?: string | null;
  /** Less free space than another backup needs; Back up now still runs. */
  low_disk?: boolean | null;
};
/** How the latest backups ended (ADR-0251). Names are escaped by the server and shown only here. */
type BackupHealth = {
  failed: number;
  reason?: string | null;
  path?: string | null;
  unreadable: number;
  unreadable_paths?: string[];
};
type Listing = {backups: Backup[]; schedule?: Schedule; offsite?: OffsiteStatus; health?: BackupHealth};
function offsiteSummary(offsite: OffsiteStatus | undefined, sending: boolean): string {
  if (!offsite) return '';
  if (!offsite.enabled) return 'Off. Backups stay only on this machine.';
  const last = offsite.last,
    good = offsite.last_sent;
  const stored = good
    ? `Last copy ${dateTime(good.at)}${good.bytes != null ? ` (${size(good.bytes)})` : ''}${offsite.bucket ? ` in ${offsite.bucket}` : ''}.`
    : 'No copy sent yet.';
  const latest = sending
    ? 'Sending a copy now.'
    : last?.state === 'failed'
      ? `The last try failed ${dateTime(last.at)}: ${operationError(last.error ?? 'offsite_failed')}`
      : last?.state === 'running'
        ? `A copy started ${dateTime(last.at)} didn’t finish.`
        : '';
  return [latest, stored].filter(Boolean).join(' ');
}

function checkSummary(offsite: OffsiteStatus | undefined): string {
  const check = offsite?.check;
  if (!offsite?.enabled) return '';
  if (!check) return 'Not tested yet.';
  return check.state === 'passed'
    ? `Passed ${dateTime(check.at)}.`
    : `Failed ${dateTime(check.at)}: ${operationError(check.error ?? 'offsite_failed')}`;
}

const size = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : bytes >= 1024 ** 2
      ? `${Math.round(bytes / 1024 ** 2)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const subTabs = ['saved', 'history'] as const;

export function BackupsView() {
  const operations = useOperations();
  const listing = useResource<Listing>('/operations', 10000);
  // The backup the Restore dialog opens with.
  const [restoring, setRestoring] = useState<string | null>(null);
  const [tab, setTab] = useSubTab(subTabs);
  const {tasks, busy, problem} = operations;
  return (
    <>
      <OperationNotices operations={operations} />
      {operations.error && !operations.loaded && <LoadError what="tasks" />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SubTabs
          label="Backups"
          value={tab}
          onChange={setTab}
          tabs={[
            {id: 'saved', label: 'Saved'},
            {id: 'history', label: 'History'},
          ]}
        />
        {/* Automatic backups and off-site copies are set up in Settings › Privacy & data. */}
        <Button asChild size="sm" variant="ghost">
          <a href={href('settings', {view: 'privacy', tab: 'records'})}>
            <Settings aria-hidden />
            Settings
          </a>
        </Button>
      </div>
      {tab === 'saved' && (
        <SubPanel id="saved" current={tab}>
          <Saved listing={listing} operations={operations} onRestore={setRestoring} />
          <Copies listing={listing.data} operations={operations} />
        </SubPanel>
      )}
      {tab === 'history' && (
        <SubPanel id="history" current={tab}>
          <JobHistory tasks={tasks} loading={!operations.loaded && !operations.error} />
        </SubPanel>
      )}
      <RestoreDialog
        key={restoring}
        first={restoring ?? ''}
        open={restoring !== null}
        onOpenChange={open => !open && setRestoring(null)}
        backups={listing.data?.backups ?? []}
        busy={busy === 'restore'}
        problem={problem?.action === 'restore' ? problem.text : ''}
        onRestore={async (backup, port) => {
          if (await operations.start('restore', {backup, port})) setRestoring(null);
        }}
      />
      <JobDrawer tasks={tasks} />
    </>
  );
}

/** When the last backup was made, when the next one is, and whether copies leave this machine: one line. */
function savedSummary({backups, schedule, offsite}: Listing): string {
  const newest = backups[0];
  return (
    [
      newest ? `Last backup ${ago(newest.created_at)}` : 'No backup yet',
      schedule &&
        (schedule.enabled
          ? (schedule.next_at ? `next ${dateTime(schedule.next_at)}` : `every day at ${schedule.time}`) +
            `, keeping the last ${schedule.keep}`
          : 'automatic backups are off'),
      offsite?.enabled &&
        (offsite.last_sent ? `off-site copy sent ${ago(offsite.last_sent.at)}` : 'no off-site copy sent yet'),
    ]
      .filter(Boolean)
      .join(' · ') + '.'
  );
}

const BACKUPS = 10;

/** Every saved backup, newest first, with what stands in the way of the next one above them. */
function Saved({
  listing: {data, error},
  operations: {active, busy, problem, start},
  onRestore,
}: {
  listing: {data: Listing | null; error: string};
  operations: Operations;
  onRestore: (backup: string) => void;
}) {
  const [page, setPage] = useState(0);
  const backups = data?.backups ?? [];
  const at = Math.min(page, Math.max(0, Math.ceil(backups.length / BACKUPS) - 1));
  // Copies off this machine are a column only where there are some, or should be.
  const copied = !!data?.offsite?.enabled || backups.some(backup => backup.offsite);
  const notices = [
    problem?.action === 'backup' && (
      <Notice key="problem" tone="bad">
        {problem.text}
      </Notice>
    ),
    data?.health && (data.health.failed > 0 || data.health.unreadable > 0) && (
      <BackupHealthNotice key="health" health={data.health} />
    ),
    data?.schedule?.skipped === 'low_disk' && (
      <Notice key="skipped" tone="warn">
        The last automatic backup was skipped: not enough free disk space.
      </Notice>
    ),
    data?.schedule?.low_disk && (
      <Notice key="disk" tone="warn">
        Free disk space is low. Back up now still runs, but the backup may fill the disk.
      </Notice>
    ),
  ].filter(Boolean);
  return (
    <Section>
      <SectionHeader
        title="Saved backups"
        description={data && savedSummary(data)}
        action={
          <Action size="sm" busy={busy === 'backup'} disabled={!!busy || !!active} onClick={() => void start('backup')}>
            Back up now
          </Action>
        }
      />
      {notices.length > 0 && <div className="space-y-2 px-4 pb-3">{notices}</div>}
      <div className="border-t">
        {!data ? (
          error ? (
            <LoadError what="saved backups" className="m-4" />
          ) : (
            <LoadingRows rows={3} />
          )
        ) : !backups.length ? (
          <EmptyState icon={Archive} title="No backups saved yet">
            A backup holds your messages, files, settings and the assistant’s state, with your keys. It stays on this
            machine.
          </EmptyState>
        ) : (
          <>
            <Table stack aria-label="Saved backups">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Made</TableHead>
                  <TableHead scope="col">By</TableHead>
                  <TableHead scope="col">Files</TableHead>
                  {copied && <TableHead scope="col">Off-site</TableHead>}
                  <TableHead scope="col">
                    <span className="sr-only">Restore</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {backups.slice(at * BACKUPS, at * BACKUPS + BACKUPS).map(backup => (
                  // On a phone the date and Restore share a line, and the rest sits under them.
                  <TableRow key={backup.id}>
                    <TableHead scope="row" className="whitespace-nowrap stacked:flex-1 stacked:basis-[calc(100%-7rem)]">
                      <time dateTime={backup.created_at} title={ago(backup.created_at)}>
                        {dateTime(backup.created_at)}
                      </time>
                    </TableHead>
                    <TableCell className="text-muted-foreground stacked:order-2">
                      {backup.automatic ? 'Automatic' : 'You'}
                    </TableCell>
                    <TableCell className="tabular text-muted-foreground stacked:order-2">
                      {count(backup.files)}
                      <span className="hidden stacked:inline"> {backup.files === 1 ? 'file' : 'files'}</span>
                    </TableCell>
                    {copied && (
                      <TableCell
                        className={cn('text-muted-foreground stacked:order-2', !backup.offsite && 'stacked:hidden')}
                      >
                        {backup.offsite ? 'Copied' : '—'}
                        <span className="hidden stacked:inline"> off-site</span>
                      </TableCell>
                    )}
                    <TableCell className="py-1.5 text-right stacked:order-1 stacked:py-0">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!!active}
                        aria-label={`Restore… the backup of ${dateTime(backup.created_at)}`}
                        onClick={() => onRestore(backup.id)}
                      >
                        Restore…
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Pager
              page={at}
              hasNext={(at + 1) * BACKUPS < backups.length}
              onPage={setPage}
              summary={backups.length > BACKUPS && `${count(backups.length)} backups`}
            />
          </>
        )}
      </div>
    </Section>
  );
}

/** What can be taken out of this machine: the off-site copy, and exports to keep anywhere. */
function Copies({listing, operations}: {listing: Listing | null; operations: Operations}) {
  const {active, busy, latest, problem, start} = operations;
  const offsite = listing?.offsite;
  /** One action: what it does and how its last run went, then its button. */
  const row = (action: OperationAction, title: string, text: ReactNode, label: string, unavailable = false) => {
    const last = latest(action);
    const state = last && isExport(last) ? jobState(last.state) : null;
    return (
      <ActionRow
        title={title}
        detail={
          <>
            <p>{text}</p>
            {last && state && (
              <p className="flex items-center gap-1.5 text-xs">
                Last run {ago(last.created_at)}
                <span className="inline-flex items-center gap-1.5 text-foreground">
                  <Dot tone={state.tone} />
                  {state.label}
                </span>
              </p>
            )}
            {problem?.action === action && <Notice tone="bad">{problem.text}</Notice>}
          </>
        }
      >
        <span className="inline-flex items-center justify-end gap-2">
          {last && isExport(last) && last.state === 'complete' && <DownloadButton job={last} />}
          <Action
            variant="outline"
            size="sm"
            busy={busy === action}
            disabled={!!busy || !!active || unavailable}
            onClick={() => void start(action)}
          >
            {label}
          </Action>
        </span>
      </ActionRow>
    );
  };
  const setUp = (
    <a className="link" href={href('settings', {view: 'privacy', tab: 'offsite'})}>
      {offsite?.enabled ? 'Change' : 'Set up'}
    </a>
  );
  return (
    <Section>
      <SectionHeader title="Copies and exports" />
      <Table stack aria-label="Copies and exports">
        <TableHeader className="sr-only">
          <TableRow>
            <TableHead scope="col">Action</TableHead>
            <TableHead scope="col">What it does</TableHead>
            <TableHead scope="col">Start</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {row(
            'offsite',
            'Off-site copy',
            offsite ? (
              <>
                {offsiteSummary(offsite, active?.kind === 'operations.offsite')} {setUp}
              </>
            ) : (
              'Sends the newest backup to your own storage.'
            ),
            'Send copy now',
            !offsite?.enabled || !listing?.backups.length,
          )}
          {/* With off-site copies off there is nothing to test. */}
          {offsite?.enabled !== false &&
            row(
              'offsite-check',
              'Test the off-site copy',
              `Opens the newest copy and checks every file. ${checkSummary(offsite)}`,
              'Run test',
              !offsite,
            )}
          {row('export', 'Export your archive', 'A ZIP of your original messages and files.', 'Prepare ZIP')}
          {row(
            'portable-export',
            'Export archive and memory',
            'The same with the assistant’s notes and chat history, without keys and passwords.',
            'Prepare ZIP',
          )}
        </TableBody>
      </Table>
    </Section>
  );
}

/** Why the latest backups didn't finish, and what a command made unreadable, with the entries they name. */
function BackupHealthNotice({health}: {health: BackupHealth}) {
  const paths = health.unreadable_paths ?? [];
  return (
    <>
      {health.failed > 0 && (
        <Notice
          tone="bad"
          title={
            health.failed === 1 ? 'The last backup didn’t finish' : `The last ${health.failed} backups didn’t finish`
          }
        >
          {operationError(health.reason ?? 'backup_failed')} Older backups are kept.
          {health.path && (
            <span className="mt-1 block break-all font-mono text-xs">
              {health.reason === 'backup_unsupported_link' ? 'Link: ' : 'At: '}
              {health.path}
            </span>
          )}
        </Notice>
      )}
      {health.unreadable > 0 && (
        <Notice tone="warn">
          The newest backup left out {count(health.unreadable)} {health.unreadable === 1 ? 'entry' : 'entries'} that a
          command made unreadable in its workspace. Make them readable again to back them up.
          {paths.map((path, index) => (
            <span key={index} className="mt-1 block break-all font-mono text-xs">
              {path}
            </span>
          ))}
          {health.unreadable > paths.length && (
            <span className="mt-1 block text-xs">…and {count(health.unreadable - paths.length)} more.</span>
          )}
        </Notice>
      )}
    </>
  );
}

/** `first` is the backup whose Restore was pressed; another can still be picked. */
function RestoreDialog({
  first,
  open,
  onOpenChange,
  backups,
  busy,
  problem,
  onRestore,
}: {
  first: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  backups: Backup[];
  busy: boolean;
  problem: string;
  onRestore: (backup: string, port: number) => void;
}) {
  const [backup, setBackup] = useState(first);
  const [port, setPort] = useState('8795');
  const [typed, setTyped] = useState('');
  const chosen = backups.find(b => b.id === backup) ?? backups[0];
  const portNumber = Number(port);
  const portOk = Number.isInteger(portNumber) && portNumber >= 1024 && portNumber <= 65535;
  const ready = !!chosen && portOk && typed.trim().toLowerCase() === 'restore';
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        onOpenChange(next);
        if (!next) setTyped('');
      }}
      title="Restore a backup"
      description="This makes a second, switched-off copy of Nocheh from the backup. Telegram and scheduled work stay off in it."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Action
            variant="destructive"
            busy={busy}
            disabled={!ready}
            onClick={() => chosen && onRestore(chosen.id, portNumber)}
          >
            Restore backup
          </Action>
        </>
      }
    >
      <div className="space-y-4">
        <FormField label="Backup" htmlFor="restore-backup">
          <NativeSelect id="restore-backup" value={chosen?.id ?? ''} onChange={e => setBackup(e.target.value)}>
            {backups.map(b => (
              <NativeSelectOption key={b.id} value={b.id}>
                {dateTime(b.created_at)} · {count(b.files)} files{b.automatic ? ' · automatic' : ''}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </FormField>
        <FormField
          label="Address for the restored copy"
          htmlFor="restore-port"
          hint="A free local port between 1024 and 65535. The copy opens there so you can check it."
          error={port && !portOk ? 'Choose a number between 1024 and 65535.' : undefined}
        >
          <Input
            id="restore-port"
            inputMode="numeric"
            value={port}
            onChange={e => setPort(e.target.value.replace(/\D/g, ''))}
          />
        </FormField>
        <Notice tone="warn">Restoring uses disk space and runs extra services until you remove the copy.</Notice>
        <FormField label={<>Type “restore” to confirm</>} htmlFor="restore-confirm">
          <Input id="restore-confirm" value={typed} autoComplete="off" onChange={e => setTyped(e.target.value)} />
        </FormField>
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    </Dialog>
  );
}

const HISTORY = 10;

function JobHistory({tasks, loading}: {tasks: Job[]; loading: boolean}) {
  const [page, setPage] = useState(0);
  const at = Math.min(page, Math.max(0, Math.ceil(tasks.length / HISTORY) - 1));
  return (
    <Section>
      <SectionHeader
        title="History"
        description="Backups, exports, checks, restarts and settings changes being applied."
      />
      <div className="border-t">
        {loading ? (
          <LoadingRows rows={3} />
        ) : !tasks.length ? (
          <EmptyState icon={History} title="Nothing here yet">
            Backups, exports and service checks, and settings you apply, are listed here with their result.
          </EmptyState>
        ) : (
          <>
            <Table stack aria-label="History">
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Task</TableHead>
                  <TableHead scope="col">Result</TableHead>
                  <TableHead scope="col">When</TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col">
                    <span className="sr-only">Download</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {tasks.slice(at * HISTORY, at * HISTORY + HISTORY).map(job => {
                  const state = jobState(job.state);
                  return (
                    <TableRow key={job.id} className="cursor-pointer" onClick={() => setParams({job: job.id})}>
                      <TableCell className="stacked:w-full">
                        <RowName onClick={() => setParams({job: job.id})}>{taskName(job)}</RowName>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground stacked:w-full">{jobOutcome(job)}</TableCell>
                      <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                        <time dateTime={job.created_at} title={dateTime(job.created_at)}>
                          {ago(job.created_at)}
                        </time>
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">
                        <span className="inline-flex items-center gap-1.5">
                          <Dot tone={state.tone} />
                          {state.label}
                        </span>
                      </TableCell>
                      <TableCell className="py-1.5 text-right whitespace-nowrap stacked:ml-auto">
                        {isExport(job) && job.state === 'complete' && <DownloadButton job={job} />}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            <Pager
              page={at}
              hasNext={(at + 1) * HISTORY < tasks.length}
              onPage={setPage}
              summary={`${count(tasks.length)} ${tasks.length === 1 ? 'task' : 'tasks'} · open one for its details`}
            />
          </>
        )}
      </div>
    </Section>
  );
}
