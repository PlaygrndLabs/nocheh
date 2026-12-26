/**
 * Plain owner-facing words and number formats for the System and Usage pages.
 * Internal names (service ids, workflow families, stage codes) never reach the
 * screen directly; unknown codes fall back to readable text.
 */
import type {Tone} from '../ui/status';

/** `snake_case` → "snake case", for codes without a known name. */
export const readable = (value: unknown): string =>
  String(value ?? '')
    .replaceAll('_', ' ')
    .replaceAll('-', ' ');

const counter = new Intl.NumberFormat();
export const count = (value: number | null | undefined): string => (value == null ? '—' : counter.format(value));

/** A short token count such as 48.2k or 1.3M. */
export function compact(value: number | null | undefined): string {
  if (value == null) return '—';
  if (value < 1000) return counter.format(value);
  if (value < 1e6) return (value / 1000).toFixed(value < 10000 ? 1 : 0) + 'k';
  return (value / 1e6).toFixed(1) + 'M';
}

export function money(value: number): string {
  if (value === 0) return '$0.00';
  if (value < 0.01) return '< $0.01';
  return '$' + value.toFixed(2);
}

/** A cost total. Unpriced calls make it "Unknown" or "At least …"; never zero. */
export function cost(total: {cost: number; unknown: boolean; calls: number}): string {
  if (!total.calls) return '—';
  if (total.unknown && total.cost === 0) return 'Unknown';
  return total.unknown ? 'At least ' + money(total.cost) : money(total.cost);
}

export function duration(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
  if (ms < 3600000) return (ms / 60000).toFixed(1) + ' min';
  return (ms / 3600000).toFixed(1) + ' h';
}

export function bytes(value: unknown): string {
  if (typeof value !== 'number') return '—';
  let size = value;
  for (const unit of ['B', 'KB', 'MB', 'GB']) {
    if (size < 1024 || unit === 'GB') return unit === 'B' ? size + ' B' : size.toFixed(1) + ' ' + unit;
    size /= 1024;
  }
  return '—';
}

export const dateTime = (value: string | null | undefined): string =>
  value ? new Date(value).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'}) : '—';

/** "just now", "5 min ago", "3 h ago", or the date for older times. */
export function ago(value: string | null | undefined, now = Date.now()): string {
  if (!value) return '—';
  const seconds = Math.round((now - new Date(value).getTime()) / 1000);
  if (seconds < 0) {
    const ahead = -seconds;
    if (ahead < 60) return 'in a moment';
    if (ahead < 3600) return `in ${Math.round(ahead / 60)} min`;
    return dateTime(value);
  }
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  if (seconds < 7 * 86400) return `${Math.round(seconds / 86400)} d ago`;
  return dateTime(value);
}

export const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';

/* ---------- Services ---------- */

const serviceNames: Record<string, [string, string]> = {
  'nocheh-dashboard': ['Dashboard', 'This page, settings, backups and recovery'],
  'nocheh-app': ['Message capture', 'Saves incoming messages and runs everyday background work'],
  'nocheh-executor': ['Imports and approved tools', 'Runs chat imports and actions you approved'],
  'nocheh-db': ['Database', 'Stores messages, settings and background work'],
  'nocheh-security': ['Secret check and permissions', 'Hides secrets and checks every action is allowed'],
  hermes: ['Assistant', 'Writes replies and keeps its own notes'],
  'nocheh-telegram': ['Telegram bot', 'Receives and sends every Telegram message'],
  'nocheh-whatsapp': ['WhatsApp link', 'Receives and sends every WhatsApp message, as a linked device'],
  'hermes-agent-sb': ['Tool sandbox', 'Starts isolated containers for tools'],
  'nocheh-machines': ['Machine control', 'Runs approved jobs on your machines over SSH'],
  'nocheh-reader': ['File reader', 'Reads the files people send, away from every key'],
  'inngest-server': ['Background work scheduler', 'Schedules, retries and waits for background work'],
  'inngest-redis': ['Background work queue', 'Holds queued background work'],
  'honcho-api': ['Long-term memory', 'Remembers people and facts across chats'],
  'honcho-deriver': ['Long-term memory learning', 'Learns from new messages in the background'],
  'honcho-postgres': ['Long-term memory database', 'Stores memories and search data'],
  'honcho-redis': ['Long-term memory cache', 'Speeds up memory lookups'],
  'honcho-provider-gateway': ['Long-term memory model access', 'Calls models for memory and tracks spending'],
  'nocheh-miniapp': ['Telegram mini app', 'Home, Inbox and Tasks for you inside Telegram'],
  'nocheh-tunnel': ['Mini app tunnel', 'Connects only the mini app to its public address'],
  'pgweb-archive': ['Archive viewer', 'Optional read-only look at the archive database'],
  'honcho-cli': ['Memory inspector', 'Optional one-off memory inspection'],
};

export const serviceName = (row: {service: string}): string => serviceNames[row.service]?.[0] ?? readable(row.service);
export const servicePurpose = (row: {service: string; purpose?: string}): string =>
  serviceNames[row.service]?.[1] ?? (row.purpose || '');

export function serviceState(state: string): {label: string; tone: Tone} {
  if (state === 'running') return {label: 'Running', tone: 'good'};
  if (state === 'completed') return {label: 'Finished', tone: 'good'};
  if (state === 'optional-stopped') return {label: 'Off', tone: 'neutral'};
  if (state === 'unhealthy') return {label: 'Needs a look', tone: 'bad'};
  return {label: readable(state) || 'Unknown', tone: 'neutral'};
}

/* ---------- Background work ---------- */

export const families: Record<string, string> = {
  telegram: 'Telegram replies',
  preparation: 'Preparing messages',
  browser: 'Browser chat',
  schedules: 'Scheduled runs',
  background: 'Background jobs',
  imports: 'Chat imports',
  memory_review: 'Memory notes',
  honcho: 'Long-term memory sync',
  actions: 'Approved messages',
  tools: 'Approved tools',
  organization: 'Organizing knowledge',
};
export const familyName = (family: string): string => families[family] ?? readable(family);

export const runStates: Record<string, {label: string; tone: Tone}> = {
  queued: {label: 'Queued', tone: 'neutral'},
  waiting: {label: 'Waiting', tone: 'warn'},
  running: {label: 'Running', tone: 'info'},
  retryable_failed: {label: 'Failed · will retry', tone: 'warn'},
  completed: {label: 'Done', tone: 'good'},
  failed: {label: 'Failed', tone: 'bad'},
  skipped: {label: 'Skipped', tone: 'neutral'},
  cancelled: {label: 'Cancelled', tone: 'neutral'},
  ambiguous: {label: 'Uncertain', tone: 'warn'},
  denied: {label: 'Denied', tone: 'neutral'},
};
export const runState = (state: string) => runStates[state] ?? {label: readable(state), tone: 'neutral' as Tone};

const reasons: Record<string, string> = {
  approval_required: 'Waiting for your approval',
  owner_paused: 'Paused',
  prerequisite: 'Waiting for an earlier step',
  guard_pending: 'Waiting for the secret check',
  receipt_pending: 'Checking whether it already ran',
  provider_unavailable: 'The model provider isn’t answering',
  provider_not_configured: 'No model is set up',
  provider_out_of_credit: 'The provider account is out of credit or over its limit',
  runtime_unavailable: 'The assistant isn’t answering',
  agent_unavailable: 'The assistant isn’t answering',
  agent_rejected: 'The assistant refused the request',
  agent_invalid_response: 'The assistant answered in a way Nocheh can’t read',
  agent_capability_unavailable: 'The connected agent can’t do this',
  workflow_execution_failed: 'It couldn’t start',
  legacy_owner: 'Handled by the older runner, so it can’t be retried or cancelled here',
  closed: 'It has finished, so there is nothing to retry or cancel',
  native_schedule_control: 'Pause or change this in the schedule itself',
  source_policy_control: 'Change this through the message’s memory or sharing settings',
  execution_in_progress: 'It is running right now; wait for it to finish',
  receipt_closed: 'It may already have had an effect, so it can’t be repeated',
  quota_paused: 'The provider paused requests (quota or rate limit)',
  subscription_unavailable: 'The model provider is unavailable',
  waiting_for_attachments: 'Waiting for files to download',
  waiting_for_transcription: 'Waiting for a voice transcription',
  delivery_unconfirmed: 'Telegram didn’t confirm delivery; it won’t be resent automatically',
  native_review_unconfirmed:
    'The notes review stopped without confirming it finished, so it isn’t repeated automatically',
  native_review_not_started: 'The notes review never started, so nothing changed',
  native_review_failed: 'The notes review failed without changing your notes',
  input_limit: 'The message and its context were too long to learn from',
  invalid_model_output: 'The model’s answer couldn’t be used',
  no_conversation: 'Not part of a chat, so there is nothing to learn',
  nocheh_message: 'Nocheh’s own card, notice or reminder: kept, not learned',
  bot_command: 'A bare command like /start, or Nocheh’s reply to it: kept, not learned',
  nocheh_membership: 'Telegram’s note that Nocheh joined or left a group: kept, not learned',
  sender_not_allowed: 'From someone not allowed there: kept out of your notes, still in group memory',
  target_not_allowed: 'A reaction to someone not allowed there: kept out of your notes, still in group memory',
  facts_off: 'Facts learning is off: long-term memory learned it, Facts and People facts did not',
};
export const reason = (value: string | null | undefined): string => (value ? (reasons[value] ?? readable(value)) : '');

/** The states in which a task has ended: its recorded reason says why it ended so, not what it waits for. */
const endedStates = new Set(['completed', 'failed', 'skipped', 'cancelled', 'denied']);
/** The heading of a task's recorded reason in its detail panel: what a task still open waits for, and a plain note on
 *  one that ended, such as a memory step that completed without learning Nocheh's own card. */
export const reasonHeading = (state: string): string => (endedStates.has(state) ? 'Note' : 'Waiting for');

/** The words for a waiting-reasons row from background work health. */
export const waitingReason = (row: {state: string; waiting_reason: string | null}): string =>
  row.waiting_reason ? reason(row.waiting_reason) : row.state === 'queued' ? 'Queued to start' : 'Reason not recorded';

export function controlError(code: string): string {
  if (/revision_changed|domain_changed/.test(code)) return 'This changed somewhere else. Reload to see the latest.';
  if (code === 'workflow_execution_in_progress') return 'It is running right now. Try again when it finishes.';
  if (code.startsWith('workflow_') && reasons[code.slice(9)]) return reasons[code.slice(9)]! + '.';
  return 'That didn’t work. Check its latest state and try again.';
}

/* ---------- Reply timing ---------- */

export const timingCategories: Record<string, {label: string; color: string}> = {
  internal: {label: 'Internal', color: 'var(--muted-foreground)'},
  workflow: {label: 'Waiting', color: 'var(--chart-2)'},
  third_party: {label: 'Outside service', color: 'var(--chart-3)'},
  llm: {label: 'Model', color: 'var(--chart-1)'},
  unmeasured: {label: 'Not measured', color: 'var(--input)'},
};
export const timingCategory = (category: string) =>
  timingCategories[category] ?? {label: readable(category), color: 'var(--muted-foreground)'};

const stages: Record<string, string> = {
  capture: 'Saving the message',
  'outbox:preparation': 'Handing over for preparation',
  'queue:preparation': 'Waiting to be prepared',
  'step:preparation': 'Preparing the message',
  'wait:preparation': 'Pauses while preparing',
  transcription: 'Voice transcription',
  'outbox:telegram': 'Handing over for a reply',
  'queue:telegram': 'Waiting to reply',
  'step:telegram': 'Reply steps',
  'wait:telegram': 'Pauses between reply steps',
  hermes_queue: 'Waiting for the assistant',
  hermes_turn: 'Assistant, other work',
  hermes_delivery: 'Recording the reply',
  bootstrap: 'Assistant start-up',
  memory_recall: 'Long-term memory context',
  history_prepare: 'Loading chat history',
  agent_init: 'Assistant setup',
  conversation: 'Tools and reasoning',
  llm: 'Model response',
  model_guard: 'Secret check',
  longterm_recall: 'Long-term memory lookup',
  longterm_search: 'Long-term memory search',
  telegram_send: 'Sending to Telegram',
  unmeasured: 'Not measured',
};
export const stageName = (stage: string): string => stages[stage] ?? readable(stage.replace(':', ' '));

/* ---------- Usage ---------- */

const parts: Record<string, string> = {
  reply: 'Telegram replies',
  browser: 'Browser chat',
  schedule: 'Scheduled runs',
  background: 'Background jobs',
  memory_review: 'Memory notes',
  guard: 'Secret check',
  task_updates: 'Task updates',
  file_summaries: 'File summaries',
  transcription: 'Voice notes',
  image: 'Images',
  memory: 'Long-term memory',
  embedding: 'Memory search',
};
export const partName = (id: string, label?: string): string => parts[id] ?? label ?? readable(id);

/** Model routes from monitoring: which provider and model each part uses. */
const routeParts: Record<string, string> = {
  reply: 'Replies',
  memory: 'Long-term memory',
  guard: 'Secret check',
  embedding: 'Memory search',
  transcription: 'Voice notes',
  image: 'Images',
};
export const routeName = (part: string, label?: string): string => routeParts[part] ?? label ?? readable(part);

/* ---------- Maintenance jobs ---------- */

const jobs: Record<string, string> = {
  'settings.apply': 'Apply settings',
  'settings.agent_login': 'New agent login',
  'operations.diagnose': 'Service check',
  'operations.export': 'Archive export',
  'operations.portable-export': 'Archive and memory export',
  'operations.backup': 'Backup',
  'operations.restart': 'Restart',
  'operations.restore': 'Restore',
  'operations.offsite': 'Off-site copy',
  'operations.offsite-check': 'Off-site restore test',
};
export const jobName = (kind: string): string => jobs[kind] ?? readable(kind.replace(/^operations\./, ''));

export function jobState(state: string): {label: string; tone: Tone} {
  if (state === 'running' || state === 'queued') return {label: 'Running', tone: 'info'};
  if (state === 'complete' || state === 'completed') return {label: 'Done', tone: 'good'};
  if (state === 'failed') return {label: 'Failed', tone: 'bad'};
  if (state === 'interrupted') return {label: 'Interrupted', tone: 'warn'};
  if (state === 'cancelled') return {label: 'Cancelled', tone: 'neutral'};
  return {label: readable(state) || 'Unknown', tone: 'neutral'};
}

/** One line saying what a finished maintenance job did. */
export function jobOutcome(job: {kind: string; state: string; error?: string | null; result?: any}): string {
  const result = job.result ?? {};
  if (job.state === 'failed') {
    if (result.status === 'apply_failed')
      return result.rolled_back
        ? 'Didn’t apply; the previous settings were put back.'
        : 'Didn’t apply. Check services in System › Health.';
    return job.error ? operationError(job.error) : 'It failed.';
  }
  if (job.state === 'interrupted') return 'Stopped when the dashboard restarted.';
  if (job.state === 'running') return 'In progress…';
  if (Array.isArray(result.containers)) {
    const bad = result.containers.filter((c: any) => c.state === 'unhealthy').length;
    return bad ? `${bad} ${bad === 1 ? 'service needs' : 'services need'} a look.` : 'All services are fine.';
  }
  switch (result.status) {
    case 'backed_up':
      return 'Backup saved.';
    case 'restored_inactive':
      return 'Restored into a separate installation that stays switched off.';
    case 'exported':
      return (
        [
          result.events != null && `${count(result.events)} messages`,
          result.files != null && `${count(result.files)} files`,
          result.native_profiles != null && `${count(result.native_profiles)} assistant profiles`,
        ]
          .filter(Boolean)
          .join(' · ') || 'Export ready to download.'
      );
    case 'restarted':
      return 'Services restarted and answering.';
    case 'offsite_sent':
      return (
        (result.encrypted === false ? 'Copy stored off-site, not encrypted.' : 'Encrypted copy stored off-site.') +
        (result.prune_error ? ' Old copies couldn’t be removed.' : '')
      );
    case 'offsite_checked':
      return 'The newest off-site copy opened and every file checked out.';
    case 'applied':
      return 'New settings are in use.';
    case 'apply_failed':
      return result.rolled_back
        ? 'Didn’t apply; the previous settings were put back.'
        : 'Didn’t apply. Check services in System › Health.';
  }
  return 'Finished.';
}

const offsiteErrors: Record<string, string> = {
  offsite_failed: 'The copy didn’t reach the storage.',
  offsite_not_configured: 'Off-site copies are off. Turn them on in Settings › Privacy & data.',
  offsite_no_backup: 'There is no finished backup to copy yet.',
  offsite_no_copy: 'No off-site copy was found in the bucket.',
  offsite_storage_unreachable: 'The storage couldn’t be reached. Check the address and the internet connection.',
  offsite_wrong_passphrase_or_damaged:
    'The copy couldn’t be opened: the passphrase is different, or the copy is damaged.',
  offsite_copy_truncated: 'The off-site copy is incomplete.',
  offsite_copy_damaged: 'The off-site copy is damaged.',
  offsite_backup_invalid: 'The copy opened, but a file inside didn’t match its checksum.',
  offsite_passphrase_missing: 'Off-site copies need a passphrase.',
  offsite_low_disk: 'Not enough free disk space to make the copy. Free some space, then try again.',
  offsite_copy_too_large: 'The backup is too large for one off-site copy.',
  offsite_needs_cryptography: 'This computer needs the Python cryptography package to open off-site copies.',
  offsite_storage_check_failed: 'The storage accepted a test file but gave back something else. Try again.',
  offsite_provider_unknown: 'Pick Cloudflare or Backblaze first.',
  offsite_cloudflare_token_invalid: 'Paste the whole token Cloudflare showed, without spaces.',
  offsite_cloudflare_token_refused: 'Cloudflare didn’t accept this token. Copy it again, or make a new one.',
  offsite_cloudflare_unreachable: 'Cloudflare couldn’t be reached. Check the internet connection and try again.',
  offsite_cloudflare_account_needed:
    'Cloudflare didn’t say which account this token is for. Paste the account ID below.',
  offsite_cloudflare_account_invalid: 'That isn’t one of the accounts this token reaches.',
  offsite_cloudflare_r2_off:
    'R2 isn’t turned on in this Cloudflare account yet. Turn on R2 in Cloudflare (free up to 10 GB), then connect again.',
  offsite_cloudflare_needs_r2_permission:
    'The token can’t make buckets. Use Open Cloudflare to make one with Workers R2 Storage: Edit.',
  offsite_cloudflare_needs_token_permission:
    'The token can’t make keys. Use Open Cloudflare to make one that also has Account API Tokens: Edit.',
  offsite_cloudflare_bucket_failed: 'Cloudflare didn’t make the bucket. Try again in a minute.',
  offsite_cloudflare_lock_failed:
    'Cloudflare didn’t let Nocheh read or set the lock on the bucket. Try again in a minute.',
  offsite_cloudflare_token_failed: 'Cloudflare didn’t make the bucket key. Try again in a minute.',
  offsite_backblaze_key_invalid: 'Paste the keyID and the applicationKey exactly as Backblaze showed them.',
  offsite_backblaze_key_refused: 'Backblaze didn’t accept this key. Check both values, or make a new key.',
  offsite_backblaze_key_not_limited:
    'This key reaches more than one bucket. Make a key for the backup bucket only, so it can’t touch anything else.',
  offsite_backblaze_key_read_only: 'This key can’t write. Make a key with Read and Write access.',
  offsite_backblaze_unavailable: 'Backblaze didn’t answer as expected. Try again in a minute.',
  offsite_backblaze_unreachable: 'Backblaze couldn’t be reached. Check the internet connection and try again.',
};

/** Why a backup didn't finish (ADR-0251). Older backups are always kept. */
const backupErrors: Record<string, string> = {
  backup_unsupported_link:
    'A file link outside a command workspace stopped the backup. Remove the link that System › Backups names, then back up again.',
  backup_disk_full: 'The disk filled up during the backup. Free some space, then back up again.',
  backup_interrupted: 'The backup was stopped before it finished, for example by a restart.',
  backup_failed: 'The backup didn’t finish. Check services in System › Health for details.',
};

export function operationError(code: string): string {
  if (code in backupErrors) return backupErrors[code]!;
  if (code === 'wait_for_active_jobs') return 'Another task is running. Try again when it finishes.';
  if (code === 'installation_maintenance') return 'A backup is running. Try again when it finishes.';
  if (code === 'operation_denied') return 'That task isn’t allowed.';
  if (code === 'export_not_ready') return 'The export isn’t ready yet.';
  if (code === 'removal_in_progress')
    return 'A message is being removed for good right now. Try the export again in a few minutes.';
  if (code === 'memory_still_forgetting')
    return 'Long-term memory still holds a message that was removed for good. If it is connected, try the export again in a few minutes; if not, connect it first.';
  if (code === 'dashboard_restarted') return 'Stopped when the dashboard restarted.';
  if (code === 'operation_failed') return 'The task failed. Check services in System › Health for details.';
  if (code in offsiteErrors) return offsiteErrors[code]!;
  if (code.startsWith('offsite_storage_'))
    return 'The storage refused the request (' + code.slice(16) + '). Check the address, bucket and keys.';
  return readable(code).replace(/^./, c => c.toUpperCase()) + '.';
}

/* ---------- Telegram ---------- */

export const telegramStates: Record<string, {label: string; tone: Tone}> = {
  connected: {label: 'Receiving', tone: 'good'},
  ready: {label: 'Ready', tone: 'good'},
  recovering: {label: 'Reconnecting', tone: 'warn'},
  not_started: {label: 'Starting', tone: 'info'},
  starting: {label: 'Starting', tone: 'info'},
  disabled: {label: 'Turned off', tone: 'neutral'},
  credentials_missing: {label: 'Bot token missing', tone: 'bad'},
  // nocheh-telegram's poller stopped after a fatal error; the reason says which.
  failed: {label: 'Stopped', tone: 'bad'},
  connection_failed: {label: 'Can’t connect', tone: 'bad'},
  runtime_failed: {label: 'Stopped', tone: 'bad'},
  // Nocheh couldn't reach the Telegram bot service itself.
  unavailable: {label: 'Not answering', tone: 'bad'},
};

const telegramReasons: Record<string, string> = {
  telegram_network_error: 'Telegram stopped after the network didn’t come back.',
  telegram_polling_conflict: 'Another program may be using this bot token.',
  telegram_adapter_failed: 'The Telegram connection stopped.',
  telegram_poll_or_capture_failed: 'The last check for new messages failed.',
  telegram_unauthorized: 'Telegram rejected the bot token.',
  invalid_token: 'Telegram rejected the bot token.',
  telegram_rate_limited: 'Telegram asked Nocheh to slow down.',
};
export const telegramReason = (code: string | null | undefined): string =>
  code ? (telegramReasons[code] ?? reason(code)) : '';

/* ---------- WhatsApp ---------- */

/** The WhatsApp door's link states (src/whatsapp/types.ts LinkState), and what Nocheh says when it can't reach it. */
export const whatsappStates: Record<string, {label: string; tone: Tone}> = {
  connected: {label: 'Receiving', tone: 'good'},
  recovering: {label: 'Reconnecting', tone: 'warn'},
  not_started: {label: 'Starting', tone: 'info'},
  starting: {label: 'Starting', tone: 'info'},
  disabled: {label: 'Turned off', tone: 'neutral'},
  unlinked: {label: 'Not linked', tone: 'bad'},
  pairing: {label: 'Waiting for code', tone: 'info'},
  paused: {label: 'Paused', tone: 'warn'},
  logged_out: {label: 'Logged out', tone: 'bad'},
  failed: {label: 'Stopped', tone: 'bad'},
  unavailable: {label: 'Not answering', tone: 'bad'},
};

const whatsappReasons: Record<string, string> = {
  whatsapp_logged_out: 'WhatsApp ended the link. Link the spare phone again in Settings › WhatsApp.',
  whatsapp_restricted:
    'WhatsApp restricted the spare number, or banned it. Check WhatsApp on that phone, then link it again.',
  whatsapp_version_refused: 'WhatsApp refused this version of Nocheh. Update Nocheh: it tries again once it restarts.',
  whatsapp_connection_replaced: 'Another copy of Nocheh connected with the same link. Stop it, then restart WhatsApp.',
  whatsapp_reconnect_paused: 'WhatsApp couldn’t reconnect many times in a row, so Nocheh waits before trying again.',
  whatsapp_connect_failed: 'The last connection attempt failed. Nocheh tries again.',
  whatsapp_adapter_failed: 'The WhatsApp door stopped after an error and restarted.',
  whatsapp_state_unreadable: 'The WhatsApp door couldn’t read its saved link.',
  whatsapp_pairing_expired: 'The code wasn’t typed in time. Get a new one.',
  whatsapp_pairing_failed: 'WhatsApp didn’t give a code. Check the number and try again.',
};
export const whatsappReason = (code: string | null | undefined): string =>
  code ? (whatsappReasons[code] ?? reason(code)) : '';

/* ---------- Sent to apps ---------- */

const sendApps: Record<string, string> = {telegram: 'Telegram', whatsapp: 'WhatsApp', slack: 'Slack'};
export const sendApp = (channel: string): string =>
  sendApps[channel] ?? readable(channel).replace(/^./, c => c.toUpperCase());

export const sendKinds: Record<string, string> = {
  reply: 'Reply',
  approved_send: 'Approved message',
  approval_card: 'Approval card',
  card_update: 'Card update',
  button_answer: 'Button answer',
  refusal: 'Not-allowed reply',
  notice: 'Notice',
  notice_update: 'Notice update',
  leave: 'Leave a group',
  topic_name: 'Topic name',
  status_message: 'Status message',
  group_notice: 'Branch notice',
  reaction: 'Reaction',
  setup: 'Bot setup',
  other: 'Other',
};
/** What a send was; a reaction names its emoji, or that it was cleared. */
export function sendWhat(row: {kind: string; detail?: string | null}): string {
  const label = sendKinds[row.kind] ?? readable(row.kind);
  return row.kind === 'reaction' && row.detail
    ? label + ' ' + (row.detail === 'clear' ? 'cleared' : row.detail)
    : label;
}

const sendStates: Record<string, {label: string; tone: Tone}> = {
  sent: {label: 'Sent', tone: 'good'},
  failed: {label: 'Failed', tone: 'bad'},
  uncertain: {label: 'Uncertain', tone: 'warn'},
  not_sent: {label: 'Not sent', tone: 'neutral'},
};
/** A refusal or no answer that storage doesn't count as a problem, such as an expected no-op or one a retry
 * delivered, keeps its label but not the alarm. */
export function sendState(row: {state: string; problem?: boolean}): {label: string; tone: Tone} {
  const state = sendStates[row.state] ?? {label: readable(row.state), tone: 'neutral' as Tone};
  return row.problem === false && ['failed', 'uncertain'].includes(row.state) ? {...state, tone: 'neutral'} : state;
}

const sendReasons: Record<string, string> = {
  bot_blocked: 'The person blocked the bot',
  user_deactivated: 'The person’s account is closed',
  bot_removed: 'The bot was removed from the chat',
  chat_not_found: 'Chat not found',
  topic_not_found: 'Topic closed or not found',
  message_not_found: 'Message no longer exists',
  message_not_modified: 'Already up to date',
  formatting_rejected: 'Formatting rejected',
  button_answer_expired: 'Button press expired',
  reaction_not_allowed: 'Reactions not allowed in this chat',
  // Any answer saying Nocheh is not there: it left before, was removed, or the group was deleted.
  already_left: 'Nocheh was no longer in the chat',
  no_permission: 'Bot lacks permission',
  message_too_long: 'Message too long',
  button_rejected: 'A button was rejected',
  rate_limited: 'Telegram asked to slow down',
  unauthorized: 'Bot token rejected',
  forbidden: 'Not allowed in this chat',
  conflict: 'Another program is using the bot',
  rejected: 'Refused by the app',
  timed_out: 'No answer in time',
  network_error: 'Network problem',
  server_error: 'Telegram server error',
  restart: 'Interrupted by a restart',
  cancelled: 'Cancelled',
  authority_revoked: 'No longer allowed',
  audience_changed: 'Blocked: wrong chat',
  reaction_unbound: 'Not tied to a current message',
  refused: 'Stopped by Nocheh’s own check',
  reminder_skipped: 'Reminders set in the members’ app could not reach the member',
};
/** Why a send didn't go through, in short plain words; an unknown code shows as it is. A recovered leave says
 * Nocheh left, since the stage may have learned that from Telegram rather than from a retry, a recovered reaction
 * says a later one replaced it (ADR-0344), and a recovered card or notice edit says a later edit went through, its own
 * retry or a later one (ADR-0347). */
export function sendReason(row: {
  state: string;
  kind?: string;
  error_code?: string | null;
  recovered?: boolean;
  detail?: string | null;
}): string {
  const code = row.error_code;
  if (!code) return '';
  // Reminders a member set in the members’ app that could not reach them: storage writes the day’s line itself.
  if (code === 'reminder_skipped') return row.detail || sendReasons[code]!;
  // Not sent and rate limited is Nocheh's own flood window, not the app asking.
  const reason =
    code === 'rate_limited' && row.state === 'not_sent' ? 'Held back: too many at once' : (sendReasons[code] ?? code);
  if (!row.recovered) return reason;
  return (
    reason +
    (row.kind === 'leave'
      ? '; Nocheh left'
      : row.kind === 'reaction'
        ? '; a later reaction replaced it'
        : row.kind === 'card_update' || row.kind === 'notice_update'
          ? '; a later edit went through'
          : '; sent on a retry')
  );
}

/* ---------- Databases ---------- */

const databaseNames: Record<string, string> = {
  archive: 'Archive',
  derived: 'Derived data',
  control: 'Control',
  workflow: 'Background work',
  honcho: 'Long-term memory',
  'honcho-ledger': 'Long-term memory budget',
  usage: 'Model usage',
};
export function databaseName(db: {id: string; name?: string}): string {
  if (db.id.startsWith('hermes:')) return 'Assistant notes · ' + db.id.slice(7);
  return databaseNames[db.id] ?? db.name ?? db.id;
}

const storeNames: Record<string, string> = {
  nocheh_archive: 'Archive (your originals)',
  nocheh_derived: 'Derived data',
  nocheh_control: 'Control',
  nocheh_inngest: 'Background work history',
  honcho_experiment: 'Long-term memory',
};
export const storeName = (row: {database: string; role?: string}): string =>
  storeNames[row.database] ?? row.role ?? row.database;

/** Plain words for what the connected agent can do. */
const capabilityNames: Record<string, string> = {
  telegram: 'Answer Telegram messages',
  browser: 'Answer in the dashboard chat',
  scheduler: 'Run scheduled tasks',
  background: 'Run background jobs',
  settings: 'Per-chat limits',
  persona: 'Per-chat role and skills',
  prompts: 'Built-in instructions you can replace',
  notes: 'Its own notes, for you to browse',
  recall: 'Search its own notes and past chats',
  review: 'Learn notes from finished conversations',
  schedules: 'Its own scheduled tasks',
};
export const capabilityName = (name: string): string => capabilityNames[name] ?? readable(name.replaceAll('.', ' '));
