/** System › Health: is everything running, and if not, what needs a look. */
import {useState, type ReactNode} from 'react';
import {AlertTriangle, ArrowRight, ArrowUpRight, CheckCircle2, XCircle} from 'lucide-react';
import {Skeleton} from '@/components/ui/skeleton';
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from '@/components/ui/table';
import {useSubTab} from '../../lib/navigation';
import {useResource} from '../../lib/resource';
import {href} from '../../lib/routes';
import {issues, workCounts, workers} from '../../lib/system-health';
import {MarkSeen} from './mark-seen';
import {
  ago,
  bytes,
  count,
  dateTime,
  expectedState,
  capabilityName,
  readable,
  routeName,
  serviceName,
  servicePurpose,
  serviceState,
  storeName,
  telegramReason,
  telegramStates,
  waitingReason,
  whatsappReason,
  whatsappStates,
} from '../../lib/system-format';
import {cn} from '../../lib/utils';
import {LinkButton} from '../../ui/action';
import {Details, Technical} from '../../ui/details';
import {Segmented} from '../../ui/form';
import {Pager} from '../../ui/pager';
import {Section, SectionHeader, SectionBody} from '../../ui/section';
import {LoadError, LoadingRows, Notice} from '../../ui/states';
import {Dot, StatusBadge, type Tone} from '../../ui/status';
import {SubPanel, SubTabs} from '../../ui/page';
import {Meter} from '../../ui/stat';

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
          {id: 'services', label: 'Services and connections'},
          {id: 'storage', label: 'Storage'},
          {id: 'diagnostics', label: 'Diagnostics'},
        ]}
      />
      {monitoring.error && m && <LoadError what="the latest status" />}
      {tab === 'status' && (
        <SubPanel id="status" current={tab}>
          <StatusCard m={m} error={!!monitoring.error} />
          <WorkSummary m={m} />
        </SubPanel>
      )}
      {tab === 'services' && (
        <SubPanel id="services" current={tab}>
          <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
            <Services m={m} error={!!monitoring.error} />
            <div className="space-y-5">
              <Connections m={m} />
              <Models m={m} />
            </div>
          </div>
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

function Services({m, error}: {m: any; error: boolean}) {
  const services: any[] | null = Array.isArray(m?.services) ? m.services : null;
  // What needs a look first, then what runs, then the optional services that are off.
  const rank = (s: any) =>
    s.state === 'unhealthy' ? 0 : s.state === 'running' ? 1 : s.state === 'optional-stopped' ? 3 : 2;
  const rows = [...(services ?? [])].sort((a, b) => rank(a) - rank(b));
  return (
    <Section>
      <SectionHeader title="Services" description="The programs that make up Nocheh on this machine." />
      <div className="border-t">
        {!m && !error ? (
          <LoadingRows rows={5} />
        ) : !services ? (
          <div className="p-4">
            <LoadError what="services" />
          </div>
        ) : (
          <Table stack aria-label="Services">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Service</TableHead>
                <TableHead scope="col">Runs</TableHead>
                <TableHead scope="col">State</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(row => {
                const state = serviceState(row.state);
                const runs = [
                  row.location === 'docker'
                    ? 'In a container'
                    : row.location === 'host'
                      ? 'On this computer'
                      : row.location,
                  expectedState(row.expected_state),
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <TableRow key={row.service}>
                    <TableCell className="stacked:w-full">
                      <p className="font-medium">{serviceName(row)}</p>
                      <p className="text-sm text-muted-foreground">{servicePurpose(row)}</p>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground stacked:order-last">{runs}</TableCell>
                    <TableCell>
                      <State tone={state.tone}>{state.label}</State>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </div>
    </Section>
  );
}

function WorkSummary({m}: {m: any}) {
  const health = m?.workflows;
  const counts = workCounts(health);
  const team = workers(health);
  const reasons: any[] = Array.isArray(health?.waiting_reasons) ? health.waiting_reasons : [];
  const figure = (label: string, value: number, tone?: Tone) => (
    <div className="rounded-lg bg-muted px-3 py-2.5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={cn(
          'tabular text-xl font-semibold',
          tone === 'bad' && value > 0 && 'text-destructive',
          tone === 'info' && value > 0 && 'text-info',
        )}
      >
        {counts.available ? count(value) : '—'}
      </p>
    </div>
  );
  return (
    <Section>
      <SectionHeader
        title="Background work"
        description="Replies, imports, memory updates and other tasks Nocheh runs in the background."
        action={
          <LinkButton href={href('system', {view: 'work', tab: 'tasks'})} variant="ghost" size="sm">
            Open <ArrowRight aria-hidden />
          </LinkButton>
        }
      />
      <SectionBody className="space-y-3">
        {!m ? (
          <Skeleton className="h-16 w-full" />
        ) : !counts.available ? (
          <p className="text-sm text-muted-foreground">Background work couldn’t be checked right now.</p>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2">
              {figure('Running', counts.running, 'info')}
              {figure('Waiting', counts.queued + counts.waiting)}
              {figure('Failed', counts.failed + counts.retrying, 'bad')}
            </div>
            <p className="text-sm text-muted-foreground">
              {team.total ? `${team.connected} of ${team.total} workers connected` : 'No workers registered'}
              {' · '}
              {health.last_success_at ? `last finished ${ago(health.last_success_at)}` : 'nothing finished yet'}
            </p>
            {counts.queued + counts.waiting > 0 && reasons.length > 0 && (
              <ul className="space-y-1 text-sm">
                {reasons.slice(0, 3).map((row, index) => (
                  <li key={index} className="flex justify-between gap-3">
                    <span className="text-muted-foreground">{waitingReason(row)}</span>
                    <span className="tabular font-medium">{count(row.count)}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </SectionBody>
    </Section>
  );
}

function ConnectionRow({name, tone, state, detail}: {name: string; tone: Tone; state: string; detail?: ReactNode}) {
  return (
    <TableRow>
      <TableHead scope="row">
        {name}
        {detail && <span className="block text-sm font-normal break-words text-muted-foreground">{detail}</span>}
      </TableHead>
      <TableCell className="text-right">
        <State tone={tone}>{state}</State>
      </TableCell>
    </TableRow>
  );
}

function Connections({m}: {m: any}) {
  const runtime = useResource<any>('/runtime', 30000);
  const status = m?.runtime?.status ?? {};
  const telegram = m?.telegram_enabled
    ? (telegramStates[status.telegram] ?? {label: readable(status.telegram) || 'Unknown', tone: 'neutral' as Tone})
    : {label: 'Turned off', tone: 'neutral' as Tone};
  const whatsapp = m?.whatsapp_enabled
    ? (whatsappStates[status.whatsapp] ?? {label: readable(status.whatsapp) || 'Unknown', tone: 'neutral' as Tone})
    : {label: 'Turned off', tone: 'neutral' as Tone};
  const linked = status.whatsapp_details ?? {};
  // What the connected agent offers; Nocheh's own helper services are not listed.
  const agent = runtime.data?.agent;
  const capabilities = Object.entries(agent?.capabilities ?? {}).filter(([, v]) => typeof v === 'boolean');
  const worker = (value: string | undefined) =>
    ['ready', 'connected', 'running'].includes(String(value))
      ? {tone: 'good' as Tone, label: 'Working'}
      : value
        ? {tone: 'warn' as Tone, label: readable(value)}
        : {tone: 'neutral' as Tone, label: 'Unknown'};
  const capture = worker(m?.application?.workers?.capture);
  const scheduler = worker(m?.application?.workers?.workflows);
  return (
    <Section>
      <SectionHeader
        title="Connections"
        description="Telegram, WhatsApp, the assistant and the workers behind them."
        action={
          <LinkButton href="/hermes/nocheh" variant="ghost" size="sm" external>
            Assistant console <ArrowUpRight aria-hidden />
          </LinkButton>
        }
      />
      <div className="border-t">
        {!m ? (
          <LoadingRows rows={4} />
        ) : (
          <Table aria-label="Connections">
            <TableBody>
              <ConnectionRow
                name="Telegram"
                tone={telegram.tone}
                state={telegram.label}
                detail={
                  !m.telegram_enabled
                    ? 'Nocheh doesn’t receive or answer Telegram messages.'
                    : [
                        status.telegram_details?.bot_username ? '@' + status.telegram_details.bot_username : '',
                        telegramReason(status.telegram_details?.error_code) ||
                          (status.telegram_details?.last_poll_at
                            ? `Last checked for messages ${ago(status.telegram_details.last_poll_at)}`
                            : ''),
                        // Messages marked off the record are never kept; only their number since the bot started shows (ADR-0404).
                        status.telegram_details?.off_record_skipped
                          ? `${status.telegram_details.off_record_skipped} off the record, skipped since start`
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ') || undefined
                }
              />
              <ConnectionRow
                name="WhatsApp"
                tone={whatsapp.tone}
                state={whatsapp.label}
                detail={
                  !m.whatsapp_enabled
                    ? 'Nocheh doesn’t receive or answer WhatsApp messages.'
                    : [
                        linked.account_name ?? '',
                        whatsappReason(linked.error_code) ||
                          (status.whatsapp === 'paused' && linked.retry_at
                            ? `Tries again at ${dateTime(linked.retry_at)}`
                            : linked.last_message_at
                              ? `Last message ${ago(linked.last_message_at)}`
                              : ''),
                      ]
                        .filter(Boolean)
                        .join(' · ') || undefined
                }
              />
              <ConnectionRow
                name="Assistant"
                tone={runtime.data ? (runtime.data.status?.ok ? 'good' : 'bad') : runtime.error ? 'warn' : 'neutral'}
                state={
                  runtime.data
                    ? runtime.data.status?.ok
                      ? 'Connected'
                      : 'Not answering'
                    : runtime.error
                      ? 'Unknown'
                      : 'Checking…'
                }
                detail={
                  [
                    agent?.name && `Agent: ${agent.name}`,
                    runtime.data?.status?.model && `Model: ${runtime.data.status.model}`,
                  ]
                    .filter(Boolean)
                    .join(' · ') || undefined
                }
              />
              <ConnectionRow name="Message capture" tone={capture.tone} state={capture.label} />
              <ConnectionRow name="Background work scheduler" tone={scheduler.tone} state={scheduler.label} />
            </TableBody>
          </Table>
        )}
        {capabilities.length > 0 && (
          <Details summary="What the assistant can do" className="border-t px-4 py-3">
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
      </div>
    </Section>
  );
}

function Models({m}: {m: any}) {
  const routes: any[] | null = Array.isArray(m?.routes) ? m.routes : null;
  return (
    <Section>
      <SectionHeader
        title="Models"
        description="The model each part uses."
        action={
          <LinkButton href={href('settings', {view: 'models'})} variant="ghost" size="sm">
            Settings › Models <ArrowRight aria-hidden />
          </LinkButton>
        }
      />
      <div className="border-t">
        {!m ? (
          <LoadingRows rows={4} />
        ) : !routes ? (
          <p className="px-4 py-4 text-sm text-muted-foreground">Model settings couldn’t be read.</p>
        ) : (
          <Table aria-label="Models">
            <TableBody>
              {routes.map(route => (
                <TableRow key={route.part}>
                  <TableHead scope="row" className="py-2 font-normal">
                    {routeName(route.part, route.label)}
                  </TableHead>
                  <TableCell className="py-2 text-right text-sm text-muted-foreground">
                    {route.configured ? (
                      `${route.provider_name || route.provider} · ${route.model || 'default model'}`
                    ) : (
                      <State tone="warn">Not set up</State>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {Array.isArray(m?.keys) && m.keys.length > 0 && (
          <Details summary="Internal keys" className="border-t px-4 py-3">
            <p className="mb-2 text-sm text-muted-foreground">
              Nocheh makes these for its own services. Their values never leave the installation.
            </p>
            <ul className="space-y-2">
              {m.keys.map((key: {name: string; service: string; usage: string; present: boolean}) => (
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
      </div>
    </Section>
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
        <div className="border-t px-4 py-3">
          <Technical value={m} summary="Full status data" />
        </div>
      </Section>
    </>
  );
}
