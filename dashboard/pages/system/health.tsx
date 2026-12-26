/** System › Health: is everything running, and if not, what needs a look. */
import {useState, type ReactNode} from 'react';
import {AlertTriangle, CheckCircle2, XCircle} from 'lucide-react';
import {Skeleton} from '@/components/ui/skeleton';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useSubTab} from '../../lib/navigation';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {issues} from '../../lib/system-health';
import {serviceTree} from '../../lib/system-services';
import {
  ago,
  bytes,
  capabilityName,
  count,
  dateTime,
  readable,
  storeName,
  telegramReason,
  whatsappReason,
} from '../../lib/system-format';
import {cn} from '../../lib/utils';
import {Action, LinkButton} from '../../ui/action';
import {Details, Technical} from '../../ui/details';
import {Segmented} from '../../ui/form';
import {Pager} from '../../ui/pager';
import {Section, SectionHeader} from '../../ui/section';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {Dot, StatusBadge, type Tone} from '../../ui/status';
import {SubPanel, SubTabs} from '../../ui/page';
import {Meter} from '../../ui/stat';
import {many, Tree, TreeRow} from '../../ui/tree';
import {MarkSeen} from './mark-seen';
import {JobDrawer, OperationNotices, useOperations} from './operations';

const subTabs = ['status', 'services', 'storage', 'diagnostics'] as const;

export function HealthView() {
  const monitoring = useResource<any>('/monitoring', 10000);
  const m = monitoring.data;
  const [tab, setTab] = useSubTab(subTabs);
  return (
    <>
      <SubTabs
        label="Health"
        value={tab}
        onChange={setTab}
        tabs={[
          {id: 'status', label: 'Status', count: issues(m).length || null},
          {id: 'services', label: 'Services'},
          {id: 'storage', label: 'Storage'},
          {id: 'diagnostics', label: 'Diagnostics'},
        ]}
      />
      {monitoring.error && m && <LoadError what="the latest status" />}
      {tab === 'status' && (
        <SubPanel id="status" current={tab}>
          <StatusCard m={m} error={!!monitoring.error} />
        </SubPanel>
      )}
      {tab === 'services' && (
        <SubPanel id="services" current={tab}>
          <Services m={m} error={!!monitoring.error} />
        </SubPanel>
      )}
      {tab === 'storage' && (
        <SubPanel id="storage" current={tab}>
          <Storage />
        </SubPanel>
      )}
      {tab === 'diagnostics' && (
        <SubPanel id="diagnostics" current={tab}>
          {m ? (
            <Diagnostics m={m} />
          ) : (
            <Section>
              {monitoring.error ? <LoadError what="diagnostics" className="m-5" /> : <LoadingRows rows={4} />}
            </Section>
          )}
        </SubPanel>
      )}
    </>
  );
}

/** A state as a dot and its words: lighter than a pill in a table. */
function State({tone, children}: {tone: Tone; children: ReactNode}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm whitespace-nowrap">
      <Dot tone={tone} />
      {children}
    </span>
  );
}

function StatusCard({m, error}: {m: any; error: boolean}) {
  const list = issues(m);
  const tone: Tone = !m
    ? error
      ? 'warn'
      : 'neutral'
    : list.some(i => i.tone === 'bad')
      ? 'bad'
      : list.length
        ? 'warn'
        : 'good';
  const Icon = tone === 'good' ? CheckCircle2 : tone === 'bad' ? XCircle : AlertTriangle;
  const headline = !m
    ? error
      ? 'Status couldn’t be checked'
      : null
    : list.length
      ? `${list.length} ${list.length === 1 ? 'thing needs' : 'things need'} a look`
      : 'Everything is running';
  return (
    <Section className="overflow-hidden">
      <div className="flex items-center gap-4 px-4 py-5">
        {headline === null ? (
          <div className="flex-1 space-y-2">
            <Skeleton className="h-6 w-56" />
            <Skeleton className="h-4 w-40" />
          </div>
        ) : (
          <>
            <span
              className={cn(
                'grid size-10 shrink-0 place-items-center rounded-full',
                tone === 'good' && 'bg-success/10 text-success',
                tone === 'warn' && 'bg-warning/10 text-warning',
                tone === 'bad' && 'bg-destructive/10 text-destructive',
              )}
            >
              <Icon className="size-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-lg font-semibold">{headline}</p>
              <p className="text-sm text-muted-foreground">
                {m
                  ? `Checked ${ago(m.checked_at)} · updates every 10 seconds`
                  : 'Nocheh may be restarting. This page keeps trying.'}
              </p>
            </div>
          </>
        )}
      </div>
      {list.length > 0 && (
        <div className="border-t">
          <Table stack aria-label="Things that need a look">
            <TableHeader className="sr-only">
              <TableRow>
                <TableHead scope="col">What</TableHead>
                <TableHead scope="col">More</TableHead>
                <TableHead scope="col">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map(item => (
                <TableRow key={item.text}>
                  <TableCell className="font-medium stacked:w-full">
                    <span className="flex items-baseline gap-2.5">
                      <Dot tone={item.tone} className="translate-y-[-1px]" />
                      {item.text}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground stacked:flex-1 stacked:pl-[18px]">
                    {item.detail}
                  </TableCell>
                  <TableCell className="py-1.5 text-right whitespace-nowrap">
                    <span className="inline-flex gap-2">
                      {item.seen && <MarkSeen target={item.seen} />}
                      {item.link && (
                        <LinkButton href={item.link} size="sm">
                          {item.action}
                        </LinkButton>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Section>
  );
}

/** The services as a tree: what each is a part of, folded until something in it needs a look. */
function Services({m, error}: {m: any; error: boolean}) {
  const agent = useResource<any>('/runtime', 30000);
  const operations = useOperations();
  const groups = serviceTree(m, agent);
  const on = (groups ?? []).flatMap(group => group.parts).filter(part => part.on);
  const well = on.filter(part => part.tone !== 'bad' && part.tone !== 'warn').length;
  const button = (action: 'diagnose' | 'restart', label: string) => (
    <Action
      variant="outline"
      size="sm"
      busy={operations.busy === action}
      disabled={!!operations.busy || !!operations.active}
      onClick={() => void operations.start(action)}
    >
      {label}
    </Action>
  );
  return (
    <>
      <OperationNotices operations={operations} />
      {operations.problem && <Notice tone="bad">{operations.problem.text}</Notice>}
      <Section>
        <SectionHeader
          title="Services"
          description={
            groups &&
            (well === on.length
              ? `All ${count(on.length)} are running.`
              : `${count(well)} of ${count(on.length)} are running.`)
          }
          action={
            <>
              {button('diagnose', 'Check services')}
              {button('restart', 'Restart Nocheh…')}
            </>
          }
        />
        {!m && !error ? (
          <LoadingRows rows={5} />
        ) : !groups ? (
          <LoadError what="services" className="m-4" />
        ) : (
          <Tree label="Services" columns={['Part', 'State']}>
            {groups.map(group => {
              const off = group.parts.filter(part => !part.on).length;
              return (
                <TreeRow
                  key={group.id}
                  // A group folded in quiet times, or over one problem, opens by itself for the next.
                  id={['services', group.id, ...group.trouble].join(':')}
                  name={group.name}
                  title={<span className="font-medium">{group.name}</span>}
                  holds={many(group.parts.length, 'part') + (off && off < group.parts.length ? `, ${off} off` : '')}
                  detail={group.detail}
                  cells={[<State tone={group.tone}>{group.state}</State>]}
                  open={group.trouble.length > 0}
                >
                  {group.parts.map(part => (
                    <TreeRow
                      key={part.id}
                      id={'services:' + part.id}
                      name={part.name}
                      title={part.name}
                      detail={<span className="whitespace-normal">{part.detail}</span>}
                      cells={[<State tone={part.tone}>{part.state}</State>]}
                      quiet={!part.on}
                    />
                  ))}
                </TreeRow>
              );
            })}
          </Tree>
        )}
      </Section>
      <JobDrawer tasks={operations.tasks} />
    </>
  );
}

const TABLES = 10;
const backupKinds: Record<string, {name: string; such?: string}> = {
  automatic: {name: 'Automatic backups'},
  command_line: {name: 'Command-line backups', such: ', such as before an update'},
  dashboard: {name: 'Backups you started'},
};

function Storage() {
  const {data, error} = useResource<any>('/storage');
  const [page, setPage] = useState(0);
  const databases: any[] = data?.databases ?? [];
  const measured = databases.filter(d => d.state === 'measured');
  const total = measured.reduce((n, d) => n + d.bytes, 0);
  const folders: any[] = data?.state_folders ?? [];
  const folderTotal = folders.reduce((n, f) => n + (f.bytes ?? 0), 0);
  const partial = folders.some(f => f.complete === false);
  // Backups you started are listed only once there is one; the other two make themselves.
  const backups: any[] = (data?.backups ?? []).filter((b: any) => b.bytes || b.kind !== 'dashboard');
  const used: {name: string; hint?: string; bytes: number; complete?: boolean}[] = [
    {name: 'Databases', bytes: total, complete: measured.length === databases.length},
    ...backups.map(b => ({
      name: backupKinds[b.kind]!.name,
      hint: `${count(b.count)} saved${backupKinds[b.kind]!.such ?? ''}`,
      bytes: b.bytes,
      complete: b.complete,
    })),
    {name: 'Other local files', bytes: folderTotal, complete: !partial},
  ];
  const disk = data?.disk ?? {total: 0, free: 0};
  const rest = disk.total - disk.free - used.reduce((n, row) => n + row.bytes, 0);
  if (rest > 0)
    used.push({
      name: 'Everything else',
      hint: used.some(row => row.complete === false)
        ? 'The system, Docker images, build files and what could not be measured'
        : 'The system, Docker images and build files',
      bytes: rest,
    });
  const max = Math.max(1, ...measured.map(d => d.bytes));
  const largest: {database: string; table: string; bytes: number; estimated_rows: number}[] = measured
    .flatMap(row => (row.largest_tables ?? []).map((table: any) => ({...table, database: storeName(row)})))
    .sort((a, b) => b.bytes - a.bytes);
  if (error && !data) return <LoadError what="storage" />;
  if (!data)
    return (
      <Section>
        <LoadingRows rows={4} />
      </Section>
    );
  return (
    <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
      <div className="space-y-5">
        <Section>
          <SectionHeader
            title="Disk"
            description={`${bytes(disk.total)} in all. Measured ${dateTime(data.measured_at)}.`}
            action={<span className="tabular text-xl font-semibold">{bytes(disk.free)} free</span>}
          />
          <div className="border-t">
            <Table aria-label="Disk">
              <TableBody>
                {used.map(row => (
                  <TableRow key={row.name}>
                    <TableHead scope="row" className="font-normal">
                      {row.name}
                      {row.hint && <span className="block text-xs text-muted-foreground">{row.hint}</span>}
                    </TableHead>
                    <TableCell className="w-1/4 max-sm:hidden">
                      <Meter value={row.bytes} max={disk.total} />
                    </TableCell>
                    <TableCell className="tabular text-right whitespace-nowrap text-muted-foreground">
                      {row.complete === false ? 'at least ' : ''}
                      {bytes(row.bytes)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Section>
        <Section>
          <SectionHeader
            title="Databases"
            description="Disk used by each database. Your original messages are kept forever."
            action={<span className="tabular text-xl font-semibold">{bytes(total)}</span>}
          />
          <div className="border-t">
            <Table aria-label="Databases">
              <TableBody>
                {databases.map(row => (
                  <TableRow key={row.database}>
                    <TableHead scope="row" className="font-normal">
                      {storeName(row)}
                    </TableHead>
                    <TableCell className="w-2/5 stacked:hidden">
                      {row.state === 'measured' && <Meter value={Math.max(max / 100, row.bytes)} max={max} />}
                    </TableCell>
                    <TableCell className="tabular text-right whitespace-nowrap text-muted-foreground">
                      {row.state === 'measured' ? bytes(row.bytes) : 'Not running'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Section>
        <Section>
          <SectionHeader
            title="Other local files"
            description={`Without backups. Logs keep at most ${data.docker_logs?.max_files_per_container ?? '—'} files of ${
              data.docker_logs?.max_size_per_file ?? '—'
            } per service. Background work history is kept for ${
              data.retention_days ? `${data.retention_days} days` : 'ever'
            }.`}
            action={
              <span className="tabular text-xl font-semibold">
                {partial && <span className="text-sm font-normal text-muted-foreground">at least </span>}
                {bytes(folderTotal)}
              </span>
            }
          />
          <div className="border-t">
            {!folders.length ? (
              <p className="px-4 py-4 text-sm text-muted-foreground">No local folders were measured.</p>
            ) : (
              <Table aria-label="Local folders">
                <TableBody>
                  {folders.map(row => (
                    <TableRow key={row.path}>
                      <TableHead scope="row" className="py-2 font-mono text-xs font-normal break-all">
                        {row.path}
                      </TableHead>
                      <TableCell className="tabular py-2 text-right text-sm whitespace-nowrap text-muted-foreground">
                        {row.complete === false ? 'at least ' : ''}
                        {bytes(row.bytes)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
        </Section>
      </div>
      <Section>
        <SectionHeader title="Largest tables" description="The biggest tables across the databases, largest first." />
        <div className="border-t">
          {!largest.length ? (
            <p className="px-4 py-4 text-sm text-muted-foreground">No table sizes were measured.</p>
          ) : (
            <>
              <Table aria-label="Largest tables">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Table</TableHead>
                    <TableHead scope="col">Database</TableHead>
                    <TableHead scope="col" className="text-right">
                      Size
                    </TableHead>
                    <TableHead scope="col" className="text-right">
                      Rows
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {largest.slice(page * TABLES, page * TABLES + TABLES).map(row => (
                    <TableRow key={row.database + ':' + row.table}>
                      <TableCell className="py-2 font-mono text-xs break-all">{row.table}</TableCell>
                      <TableCell className="py-2 text-sm text-muted-foreground">{row.database}</TableCell>
                      <TableCell className="tabular py-2 text-right text-sm whitespace-nowrap">
                        {bytes(row.bytes)}
                      </TableCell>
                      <TableCell className="tabular py-2 text-right text-sm whitespace-nowrap text-muted-foreground">
                        ~{count(row.estimated_rows)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <Pager
                page={page}
                hasNext={(page + 1) * TABLES < largest.length}
                onPage={setPage}
                summary={`${count(largest.length)} tables`}
              />
            </>
          )}
        </div>
      </Section>
    </div>
  );
}

const updateStates: Record<string, {label: string; tone: Tone}> = {
  pending: {label: 'Queued', tone: 'neutral'},
  running: {label: 'Running', tone: 'info'},
  failed: {label: 'Failed · will retry', tone: 'warn'},
  done: {label: 'Done', tone: 'good'},
  ambiguous: {label: 'Delivery uncertain', tone: 'warn'},
  suppressed: {label: 'No reply needed', tone: 'neutral'},
};

const UPDATES = 10;

function Diagnostics({m}: {m: any}) {
  const agent = useResource<any>('/runtime', 30000);
  // What the connected agent offers; Nocheh's own helper services are not listed.
  const capabilities = Object.entries(agent.data?.agent?.capabilities ?? {}).filter(([, v]) => typeof v === 'boolean');
  const keys: {name: string; service: string; usage: string; present: boolean}[] = Array.isArray(m.keys) ? m.keys : [];
  const missing = keys.filter(key => !key.present).length;
  const archive = m.archive?.archive ?? {};
  const updates: any[] = Array.isArray(archive.workflows) ? archive.workflows : [];
  const [filter, setFilter] = useState<'all' | 'attention'>('all');
  const [page, setPage] = useState(0);
  const shown = updates.filter(
    row => filter === 'all' || ['pending', 'running', 'failed', 'ambiguous'].includes(row.state),
  );
  const at = Math.min(page, Math.max(0, Math.ceil(shown.length / UPDATES) - 1));
  return (
    <>
      {m.telegram_incident && (
        <Notice
          tone={m.runtime?.status?.telegram === 'connected' ? 'info' : 'warn'}
          title={`Last Telegram problem · ${dateTime(m.telegram_incident.at)}`}
        >
          {telegramReason(m.telegram_incident.error_code) || 'Reason not recorded.'}
          {m.runtime?.status?.telegram === 'connected' && ' Telegram is working again.'}
        </Notice>
      )}
      {m.whatsapp_incident && (
        <Notice
          tone={m.runtime?.status?.whatsapp === 'connected' ? 'info' : 'warn'}
          title={`Last WhatsApp problem · ${dateTime(m.whatsapp_incident.at)}`}
        >
          {whatsappReason(m.whatsapp_incident.error_code) || 'Reason not recorded.'}
          {m.runtime?.status?.whatsapp === 'connected' && ' WhatsApp is working again.'}
        </Notice>
      )}
      <Section>
        <SectionHeader
          title="Latest Telegram messages"
          description="How the newest messages from Telegram were handled."
          action={
            <Segmented
              size="sm"
              label="Which messages"
              value={filter}
              onChange={next => {
                setFilter(next);
                setPage(0);
              }}
              options={[
                {value: 'all', label: 'All'},
                {value: 'attention', label: 'Needs attention'},
              ]}
            />
          }
        />
        <div className="border-t">
          {!Array.isArray(archive.workflows) ? (
            <p className="px-4 py-4 text-sm text-muted-foreground">Telegram history couldn’t be read.</p>
          ) : !shown.length ? (
            <p className="px-4 py-4 text-sm text-muted-foreground">
              {updates.length ? 'Nothing needs attention.' : 'No Telegram messages have arrived yet.'}
            </p>
          ) : (
            <>
              <Table aria-label="Latest Telegram messages">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Received</TableHead>
                    <TableHead scope="col" className="text-right">
                      Tries
                    </TableHead>
                    <TableHead scope="col">Status</TableHead>
                    <TableHead scope="col">
                      <span className="sr-only">Open</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.slice(at * UPDATES, at * UPDATES + UPDATES).map(row => {
                    const state = updateStates[row.state] ?? {label: readable(row.state), tone: 'neutral' as Tone};
                    return (
                      <TableRow key={row.event_id}>
                        <TableCell className="py-2 text-sm">{dateTime(row.received_at)}</TableCell>
                        <TableCell className="tabular py-2 text-right text-sm text-muted-foreground">
                          {row.attempts}
                        </TableCell>
                        <TableCell className="py-2">
                          <State tone={state.tone}>{state.label}</State>
                        </TableCell>
                        <TableCell className="py-2 text-right text-sm">
                          <a className="link" href={href('messages', {source: row.event_id})}>
                            Open
                          </a>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <Pager
                page={at}
                hasNext={(at + 1) * UPDATES < shown.length}
                onPage={setPage}
                summary={`${count(shown.length)} ${shown.length === 1 ? 'message' : 'messages'}`}
              />
            </>
          )}
        </div>
      </Section>
      <Section className="divide-y *:px-4 *:py-3">
        {capabilities.length > 0 && (
          <Details summary="What the assistant can do">
            <ul className="grid gap-1 sm:grid-cols-2">
              {capabilities.map(([name, on]) => (
                <li key={name} className="flex items-center gap-2 text-sm">
                  <Dot tone={on ? 'good' : 'neutral'} />
                  <span className={cn(!on && 'text-muted-foreground')}>{capabilityName(name)}</span>
                </li>
              ))}
            </ul>
          </Details>
        )}
        {keys.length > 0 && (
          <Details summary={'Internal keys' + (missing ? `, ${missing} missing` : '')}>
            <p className="mb-2 text-sm text-muted-foreground">
              Nocheh makes these for its own services. Their values never leave the installation.
            </p>
            <ul className="space-y-2">
              {keys.map(key => (
                <li key={key.name} className="flex items-start justify-between gap-3 text-sm">
                  <span className="min-w-0">
                    <span className="block font-medium">{key.service}</span>
                    <span className="block text-muted-foreground">{key.usage}</span>
                    <code className="text-xs break-all text-muted-foreground">{key.name}</code>
                  </span>
                  <StatusBadge tone={key.present ? 'good' : 'bad'}>{key.present ? 'Set' : 'Missing'}</StatusBadge>
                </li>
              ))}
            </ul>
          </Details>
        )}
        <Technical value={m} summary="Full status data" />
      </Section>
    </>
  );
}
