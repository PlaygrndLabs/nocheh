/** The jobs that look after the installation, such as a backup, a service check or a restart: starting one and what came of it. */
import {useState} from 'react';
import {Download} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Spinner} from '@/components/ui/spinner';
import {apiPost, download} from '../../lib/api';
import {useParam} from '../../lib/navigation';
import {refreshResources, useResource} from '../../lib/resource';
import {setParams} from '../../lib/routes';
import {
  ago,
  count,
  dateTime,
  jobName,
  jobOutcome,
  jobState,
  operationError,
  serviceName,
  serviceState,
} from '../../lib/system-format';
import {Technical} from '../../ui/details';
import {List} from '../../ui/list';
import {Drawer, useFeedback} from '../../ui/overlay';
import {Notice} from '../../ui/states';
import {StatusBadge} from '../../ui/status';

export type Job = {
  id: string;
  kind: string;
  state: string;
  created_at: string;
  error?: string | null;
  result?: any;
  automatic?: boolean;
};
export type OperationAction =
  'backup' | 'export' | 'portable-export' | 'diagnose' | 'restart' | 'restore' | 'offsite' | 'offsite-check';
export const taskName = (job: Job) =>
  job.automatic
    ? job.kind === 'operations.offsite'
      ? 'Automatic off-site copy'
      : 'Automatic backup'
    : jobName(job.kind);
const running = (job: Job) => job.state === 'running' || job.state === 'queued';

/** What stops something for a moment is asked first. */
const reviews: Partial<Record<OperationAction, Parameters<ReturnType<typeof useFeedback>['confirm']>[0]>> = {
  backup: {
    title: 'Back up now?',
    body: 'Saving new messages pauses for a moment while the backup is made, and this page may be briefly unavailable. The backup includes your keys, so keep it private. The SSH keys of your machines stay out.',
    confirm: 'Back up',
  },
  restart: {
    title: 'Restart Nocheh?',
    body: 'The assistant and its workers restart. Replies pause for about a minute; nothing is lost.',
    confirm: 'Restart',
    danger: true,
  },
};

/** Every such job, newest first, and what starts one. Only one runs at a time. */
export function useOperations() {
  const jobs = useResource<Job[]>('/jobs', 5000);
  const {toast, confirm} = useFeedback();
  const [busy, setBusy] = useState<OperationAction | ''>('');
  const [problem, setProblem] = useState<{action: OperationAction; text: string} | null>(null);
  // The last one started from this page, so its result shows here when it ends.
  const [started, setStarted] = useState('');
  const tasks = (Array.isArray(jobs.data) ? jobs.data : [])
    .filter(job => job.kind !== 'import')
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  /** Starts it; false when it was refused or the owner thought better of it. */
  const start = async (action: OperationAction, options?: Record<string, unknown>): Promise<boolean> => {
    const review = reviews[action];
    if (review && !(await confirm(review))) return false;
    setBusy(action);
    setProblem(null);
    try {
      setStarted((await apiPost<Job>('/operations', {action, ...(options ? {options} : {})})).id);
      toast(jobName('operations.' + action) + ' started');
      return true;
    } catch (err) {
      setProblem({action, text: operationError(err instanceof Error ? err.message : '')});
      return false;
    } finally {
      setBusy('');
      void refreshResources();
    }
  };
  return {
    tasks,
    loaded: !!jobs.data,
    error: jobs.error,
    /** The one that runs now: another can start when it ends. */
    active: tasks.find(running),
    result: tasks.find(job => job.id === started && !running(job)),
    latest: (action: OperationAction) => tasks.find(job => job.kind === 'operations.' + action),
    busy,
    problem,
    start,
  };
}
export type Operations = ReturnType<typeof useOperations>;

/** The one that runs now, and how the last one started here ended. */
export function OperationNotices({operations: {active, result}}: {operations: Operations}) {
  const unwell = result?.result?.containers?.some((row: any) => row.state === 'unhealthy');
  return (
    <>
      {active && (
        <Notice tone="info" title={`${taskName(active)} is running`} action={<Spinner />}>
          Started {ago(active.created_at)}. Other tasks can start when it finishes.
        </Notice>
      )}
      {result && (
        <Notice
          tone={result.state !== 'complete' ? 'bad' : unwell ? 'warn' : 'good'}
          title={`${taskName(result)}: ${jobState(result.state).label.toLowerCase()}`}
          action={
            <Button variant="outline" size="sm" onClick={() => setParams({job: result.id})}>
              Details
            </Button>
          }
        >
          {jobOutcome(result)}
        </Notice>
      )}
    </>
  );
}

export const isExport = (job: Job) => job.kind === 'operations.export' || job.kind === 'operations.portable-export';
const zipName = (job: Job) =>
  job.kind === 'operations.portable-export' ? 'nocheh-archive-memory.zip' : 'nocheh-archive.zip';

export function DownloadButton({job, size = 'sm'}: {job: Job; size?: 'sm' | 'default'}) {
  return (
    <Button
      size={size}
      onClick={event => {
        event.stopPropagation();
        download('/exports/' + job.id + '/download', zipName(job));
      }}
    >
      <Download aria-hidden /> Download ZIP
    </Button>
  );
}

/** One job by the address's `job`: what it did, and each service a check looked at. */
export function JobDrawer({tasks}: {tasks: Job[]}) {
  const id = useParam('job');
  const job = tasks.find(task => task.id === id);
  const result = job?.result ?? {};
  const state = job ? jobState(job.state) : null;
  const containers: any[] = Array.isArray(result.containers) ? result.containers : [];
  return (
    <Drawer
      open={!!id}
      onOpenChange={open => !open && setParams({job: null})}
      title={job ? taskName(job) : 'Task'}
      description={job ? dateTime(job.created_at) : undefined}
      footer={
        job && isExport(job) && job.state === 'complete' ? <DownloadButton job={job} size="default" /> : undefined
      }
    >
      {!job ? (
        <Notice tone="warn" title="This task isn’t in the list">
          It may have been removed, or the list hasn’t loaded yet.
        </Notice>
      ) : (
        <div className="space-y-5">
          <div className="flex items-center gap-2">
            <StatusBadge tone={state!.tone} dot>
              {state!.label}
            </StatusBadge>
            <span className="text-sm">{jobOutcome(job)}</span>
          </div>
          {result.execution_holds && Object.values(result.execution_holds).some(Boolean) && (
            <Notice tone="info">The restored copy is on hold so you can check waiting work before using it.</Notice>
          )}
          {result.status === 'restored_inactive' && (
            <p className="text-sm text-muted-foreground">
              {count(result.verified_tables?.length ?? 0)} tables and {count(result.verified_state_files ?? 0)} files
              checked.
            </p>
          )}
          {containers.length > 0 && (
            <List bordered>
              {containers.map(row => {
                const service = serviceState(row.state);
                return (
                  <li key={row.service} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">{serviceName(row)}</span>
                    <StatusBadge tone={service.tone}>{service.label}</StatusBadge>
                  </li>
                );
              })}
            </List>
          )}
          <Technical value={job} />
        </div>
      )}
    </Drawer>
  );
}
