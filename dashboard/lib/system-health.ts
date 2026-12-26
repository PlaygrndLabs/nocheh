/** Pure reading of `GET /monitoring`: work counts and the list of things that need a look. */
import type {Tone} from '../ui/status';
import type {SetupStep} from './get-started';
import {href} from './routes';
import {
  count,
  operationError,
  routeName,
  sendKinds,
  serviceName,
  telegramReason,
  telegramStates,
  whatsappReason,
  whatsappStates,
  dateTime,
} from './system-format';

export type WorkCounts = {
  available: boolean;
  running: number;
  queued: number;
  waiting: number;
  retrying: number;
  failed: number;
  uncertain: number;
  /** Failed and uncertain tasks the owner marked seen: left out of the counts above (ADR-0388). */
  seen: number;
};

export function workCounts(health: any): WorkCounts {
  const available = !!health && !health.unavailable && Array.isArray(health.counts);
  const sum = (...states: string[]) =>
    available
      ? (health.counts as {state: string; count: number}[])
          .filter(row => states.includes(row.state))
          .reduce((n, row) => n + row.count, 0)
      : 0;
  return {
    available,
    running: sum('running'),
    queued: sum('queued'),
    waiting: sum('waiting'),
    retrying: sum('retryable_failed'),
    failed: sum('failed'),
    uncertain: sum('ambiguous'),
    seen: available ? (health.seen?.failed ?? 0) + (health.seen?.ambiguous ?? 0) : 0,
  };
}

/** Workers that should be connected (managed by the scheduler) and those that are. */
export function workers(health: any): {connected: number; total: number} {
  const list: any[] = Array.isArray(health?.workers) ? health.workers.filter((w: any) => w.owner !== 'legacy') : [];
  return {connected: list.filter(w => w.connected).length, total: list.length};
}

/** `seen` names the task state the owner can mark seen from this line, all at once (ADR-0388); `step` the Get started
 * step that clears it, so Home does not say it twice while that step is open. */
export type Issue = {
  step?: SetupStep['id'];
  tone: Tone;
  text: string;
  detail?: string;
  link?: string;
  action?: string;
  seen?: {state: 'failed' | 'ambiguous' | 'learning'; count: number};
};

/** "6 things need a look": the one count of problems, the same on Home, in the menu and on System › Health. */
export const needLook = (count: number) => `${count} ${count === 1 ? 'thing needs' : 'things need'} a look`;

/** One send as storage lists it: codes and ids only, never what was said. */
export type ChatSend = {
  id: string;
  at: string;
  channel: string;
  kind: string;
  method: string;
  /** The app's own chat id, as the send went out: a label. */
  chat: string | null;
  chat_title: string | null;
  /** The Nocheh chat (or topic) the send went to, when Nocheh knows it (ADR-0252): the one to link to. */
  chat_id?: string | null;
  /** The topic in the app: a Telegram thread id, or a Slack thread. */
  topic?: number | string | null;
  thread?: string | null;
  message_id: number | string | null;
  detail: string | null;
  state: string;
  status: number;
  error_code: string | null;
  reference: string | null;
  ms: number | null;
  /** Counts for Health: refused or unanswered, not an expected no-op, and not recovered. */
  problem?: boolean;
  /** A later try of the same send went through, or, for a leave, the stage settled that leave as left: then no later
   *  try may have gone. */
  recovered?: boolean;
};
export type ChatSends = {
  window_hours: number;
  sent: number;
  failed: number;
  uncertain: number;
  not_sent: number;
  problems: number;
  problem_kinds: Record<string, number>;
  last_problem_at: string | null;
  latest_problems: ChatSend[];
};

/** The last day's sends to chat apps, from storage status; null when storage didn't answer. */
export function chatSends(m: any): ChatSends | null {
  const sends = m?.archive?.chat_sends;
  return sends && typeof sends.problems === 'number' ? sends : null;
}

export const sendSummary = (s: ChatSends): string =>
  `Last day: ${count(s.sent)} sent, ${count(s.failed)} failed, ${count(s.uncertain)} uncertain, ${count(s.not_sent)} not sent`;

/** Sends a chat app refused or never answered in the last day; expected no-ops don't count. */
export function sendIssue(m: any): (Issue & {link: string; action: string}) | null {
  const s = chatSends(m);
  if (!s?.problems) return null;
  const latest = Array.isArray(s.latest_problems) ? s.latest_problems : [];
  // Only uncertain ones may still have arrived, so they warn; a refusal is a failure.
  const failed = latest.length ? latest.some(row => row.state === 'failed') : s.failed > 0;
  return {
    tone: failed ? 'bad' : 'warn',
    text: `${s.problems} ${s.problems === 1 ? 'send' : 'sends'} to chat apps failed in the last day`,
    detail:
      Object.entries(s.problem_kinds ?? {})
        .map(([kind, n]) => `${sendKinds[kind] ?? kind}: ${n}`)
        .join(' · ') || undefined,
    link: href('system', {view: 'sends', filter: 'problems'}),
    action: 'Review',
  };
}

/** One file, more files, and what reading one is, for each of Hermes's readers. */
const readerWords: Record<string, [string, string, string]> = {
  document: ['file', 'files', 'read'],
  image: ['image', 'images', 'read'],
  voice: ['recording', 'recordings', 'transcribed'],
};

/** Backups and off-site copies that didn't happen, from monitoring's counts; each opens System › Backups,
 * where the Telegram notice's Open button leads too (ADR-0251). */
export function backupIssues(m: any): Issue[] {
  const b = m?.backups;
  if (!b || b.unavailable) return [];
  const n = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0);
  const link = href('system', {view: 'backups'});
  const list: Issue[] = [];
  const add = (tone: Tone, text: string, detail: string) => list.push({tone, text, detail, link, action: 'Backups'});
  const failed = n(b.failed);
  if (failed)
    add(
      'bad',
      failed === 1 ? 'The last backup didn’t finish' : `The last ${failed} backups didn’t finish`,
      `${operationError(b.reason ?? 'backup_failed')} Older backups are kept.`,
    );
  const unreadable = n(b.unreadable);
  if (unreadable)
    add(
      'warn',
      `The newest backup left out ${unreadable} ${unreadable === 1 ? 'file or folder' : 'files or folders'}`,
      'A command made them unreadable in its workspace.',
    );
  const skipped = n(b.skipped_days);
  if (skipped)
    add(
      'warn',
      skipped === 1 ? 'The automatic backup was skipped' : `Automatic backups were skipped ${skipped} days in a row`,
      'Not enough free disk space.',
    );
  const offsite = n(b.offsite_failed);
  if (offsite)
    add(
      'bad',
      offsite === 1 ? 'The off-site copy failed' : `The last ${offsite} off-site copies failed`,
      operationError(b.offsite_reason ?? 'offsite_failed'),
    );
  const left = n(b.offsite_skipped);
  if (left)
    add(
      'warn',
      left === 1 ? 'The off-site copy was skipped' : `Off-site copies of ${left} backups were skipped`,
      'Not enough free disk space.',
    );
  return list;
}

export function issues(m: any): Issue[] {
  if (!m) return [];
  const list: Issue[] = [];
  // Where a stopped service is seen, checked and restarted.
  const services = href('system', {tab: 'services'});
  if (m.application?.ok === false || m.application?.unavailable)
    list.push({
      tone: 'bad',
      text: 'Nocheh’s main service isn’t answering',
      detail: 'Messages may not be saved or answered.',
      link: services,
      action: 'Services',
    });
  const telegram = m.runtime?.status?.telegram;
  if (m.telegram_enabled && telegram && telegram !== 'connected') {
    const state = telegramStates[telegram];
    list.push({
      step: 'token',
      tone: 'bad',
      text: 'Telegram isn’t receiving messages',
      detail: telegramReason(m.runtime?.status?.telegram_details?.error_code) || state?.label,
      link: href('settings', {view: 'telegram'}),
      action: 'Telegram settings',
    });
  }
  const whatsapp = whatsappIssue(m);
  if (whatsapp) list.push(whatsapp);
  const rows: any[] = Array.isArray(m.services) ? m.services : [];
  const down = rows.filter(s => s.state === 'unhealthy');
  if (down.length)
    list.push({
      tone: 'bad',
      text: down.length === 1 ? `${serviceName(down[0])} needs a look` : `${down.length} services need a look`,
      detail: down.length > 1 ? down.map(serviceName).join(', ') : 'It isn’t running as expected.',
      link: services,
      action: 'Services',
    });
  const routes: any[] = Array.isArray(m.routes) ? m.routes : [];
  const missing = routes.filter(r => !r.configured);
  if (missing.length)
    list.push({
      // Memory search and voice notes need only a key.
      step: missing.every(r => ['embedding', 'transcription'].includes(r.part)) ? 'key' : 'model',
      tone: 'warn',
      text: `No model is set up for ${missing.map(r => routeName(r.part, r.label).toLowerCase()).join(', ')}`,
      detail: 'That work waits until a model is chosen.',
      link: href('settings', {view: 'models'}),
      action: 'Choose a model',
    });
  const work = workCounts(m.workflows);
  if (work.failed || work.retrying)
    list.push({
      tone: work.failed ? 'bad' : 'warn',
      text: `${work.failed + work.retrying} background ${work.failed + work.retrying === 1 ? 'task' : 'tasks'} failed`,
      detail: work.retrying ? `${work.retrying} will be retried automatically.` : undefined,
      link: href('system', {view: 'work', tab: 'tasks', status: work.failed ? 'failed' : 'retryable_failed'}),
      action: 'Review',
      // Tasks that will retry clear on their own, so only those that failed for good can be marked seen.
      seen: work.failed ? {state: 'failed', count: work.failed} : undefined,
    });
  if (work.uncertain)
    list.push({
      tone: 'warn',
      text: `${work.uncertain} ${work.uncertain === 1 ? 'task has' : 'tasks have'} an uncertain result`,
      detail: 'It may or may not have happened, so it won’t be repeated automatically.',
      link: href('system', {view: 'work', tab: 'tasks', status: 'ambiguous'}),
      action: 'Review',
      seen: {state: 'ambiguous', count: work.uncertain},
    });
  const learning = learningIssue(m);
  if (learning) list.push(learning);
  if (m.workflows?.unavailable)
    list.push({
      tone: 'warn',
      text: 'Background work couldn’t be checked',
      detail: 'Counts and failures are unknown right now.',
      link: services,
      action: 'Services',
    });
  const team = workers(m.workflows);
  if (team.total && team.connected < team.total)
    list.push({
      tone: 'warn',
      text: `${team.total - team.connected} background ${team.total - team.connected === 1 ? 'worker isn’t' : 'workers aren’t'} connected`,
      detail: 'Their work waits until they reconnect.',
      link: href('system', {view: 'work', tab: 'tasks'}),
      action: 'Details',
    });
  const models: any[] = Array.isArray(m.model_problems) ? m.model_problems : [];
  for (const row of models) {
    const failed = row.failed
      ? `${row.failed} model ${row.failed === 1 ? 'call' : 'calls'} failed today` +
        (row.why ? `: ${row.why}` : row.refused ? `, ${row.refused} refused by the model` : '')
      : '';
    const hidden = row.hidden
      ? `${row.hidden} ${row.hidden === 1 ? 'text was' : 'texts were'} hidden whole because the model refused to check ${row.hidden === 1 ? 'it' : 'them'}`
      : '';
    list.push({
      tone: 'warn',
      text: `${routeName(row.part, row.label)}: ${[failed, hidden].filter(Boolean).join('; ')}`,
      detail: `Model ${row.model}.${row.refused || row.hidden ? ' If it keeps refusing, choose another model for this part.' : ''}`,
      link: href('usage', {days: '1'}),
      action: 'Usage',
    });
  }
  // Files Hermes's readers couldn't read today because a write failed in its locked-down container (ADR-0251).
  const readers: any[] = Array.isArray(m.reader_problems) ? m.reader_problems : [];
  for (const row of readers) {
    const [one, many, verb] = readerWords[row.reader] ?? ['file', 'files', 'read'];
    list.push({
      tone: 'warn',
      text: `${row.label}: ${row.failed} ${row.failed === 1 ? one : many} couldn’t be ${verb} today`,
      detail:
        (row.failure === 'temp_full'
          ? 'Hermes’s temporary space was full. Restarting Hermes empties it.'
          : 'Hermes’s locked-down container refused a file write.') +
        ` The originals are kept: Make a new version on a message’s page ${verb === 'read' ? 'reads' : 'transcribes'} one again.`,
      link: href('messages'),
      action: 'Messages',
    });
  }
  // Steps that failed today telling where notes came from, counted per attempt, not per note, and turns that read only
  // part of long-term memory (ADR-0257): Hermes's, then the stores' own lines for labelling notes, recall's ask of the
  // owner's forwards and files, the source tags of search hits and opened originals and a turn's note refs (ADR-0261),
  // each apart so one side working never hides the other's failure.
  const notes: any[] = Array.isArray(m.note_problems) ? m.note_problems : [];
  const times = (count: number) => `${count} ${count === 1 ? 'time' : 'times'} today`;
  for (const row of notes)
    list.push(
      row.kind === 'memory_read'
        ? {
            tone: 'warn',
            text: `Long-term memory couldn’t be read in full ${times(row.failed)}`,
            detail:
              'Your forwards and files, or your memory context, were left out; replies used the rest of your memory.',
          }
        : row.kind === 'forwards_read'
          ? {
              tone: 'warn',
              text: `Recall couldn’t ask your forwards and files ${times(row.failed)}`,
              detail: 'Recall answered from the rest of your memory.',
            }
          : row.kind === 'source_tags'
            ? {
                tone: 'warn',
                text: `Labelling where facts and search results came from failed ${times(row.failed)}`,
                detail:
                  'Those showed “source not available right now”. The messages and what was learned from them are kept.',
              }
            : row.kind === 'note_refs'
              ? {
                  tone: 'warn',
                  text: `Keeping note refs failed ${times(row.failed)}`,
                  detail:
                    'Those notes went out with their sources named but could not be opened by ref. The notes are kept.',
                }
              : row.kind === 'note_labels'
                ? {
                    tone: 'warn',
                    text: `Looking up where notes came from failed ${times(row.failed)}`,
                    detail:
                      'Recall and the Notes page showed those notes as “source not available right now” or without their chat, and replies may have seen them without their chat. The notes and what was recorded about them are kept.',
                    link: href('memory', {view: 'notes'}),
                    action: 'Notes',
                  }
                : {
                    tone: 'warn',
                    text: `Telling where notes came from failed ${times(row.failed)}`,
                    detail:
                      'Notes written while it failed show “Source not recorded” or a less exact source, and replies may have seen “source not available”. The notes themselves are kept.',
                    link: href('memory', {view: 'notes'}),
                    action: 'Notes',
                  },
    );
  const spool = m.archive?.archive?.spool_failures;
  if (Array.isArray(spool) && spool.length)
    list.push({
      tone: 'bad',
      text: `${spool.length} incoming ${spool.length === 1 ? 'message' : 'messages'} couldn’t be saved`,
      detail: 'Check services to see what stopped.',
      link: services,
      action: 'Services',
    });
  const sends = sendIssue(m);
  if (sends) list.push(sends);
  // The rest of what a problem notice tells about, so Health shows every problem with notices off.
  if (m.github?.reconnect)
    list.push({
      tone: 'bad',
      text: 'GitHub refused Nocheh’s app',
      detail: 'Jobs keep the copies they have until you connect GitHub again.',
      link: href('connections', {view: 'github'}),
      action: 'GitHub app',
    });
  const cleanup = m.machines?.cleanup_failed;
  if (typeof cleanup === 'number' && cleanup > 0)
    list.push({
      tone: 'bad',
      text: `Nocheh couldn’t end the programs of ${count(cleanup)} stopped ${cleanup === 1 ? 'job' : 'jobs'} in the last 7 days`,
      detail: 'They may still run on the machine. End them yourself.',
      link: href('system', {view: 'machines'}),
      action: 'Machine log',
    });
  // Nocheh's own program files the dashboard can't read, such as from a checkout written under a tight umask: a page
  // that needs one, such as Usage, shows only an error, and some of these checks go missing.
  const code = m.unreadable_code;
  if (typeof code?.count === 'number' && code.count > 0) {
    const them = code.count === 1 ? 'it' : 'them';
    const examples: string[] = Array.isArray(code.examples) ? code.examples : [];
    list.push({
      tone: 'bad',
      text: `The dashboard can’t read ${count(code.count)} ${code.count === 1 ? 'file' : 'files'} of Nocheh’s own code`,
      detail:
        `Pages that need ${them}, such as Usage, and some problem checks fail. Make ${them} readable to everyone, then rebuild with ./bin/nocheh up.` +
        (examples.length ? ` For example: ${examples.join(', ')}.` : ''),
    });
  }
  list.push(...backupIssues(m));
  list.push(...resourceIssues(m));
  return list;
}

/** What long-term memory gave up learning, until it is learned after all or the owner has seen it (ADR-0461). */
export function learningIssue(m: any): Issue | null {
  const lost = m?.archive?.memory_learning;
  if (!(lost?.failed > 0)) return null;
  const again = lost.again > 0 ? lost.again : 0;
  const left = lost.failed - again;
  return {
    tone: 'warn',
    text: `Long-term memory couldn’t finish ${count(lost.failed)} learning ${lost.failed === 1 ? 'task' : 'tasks'}`,
    detail: [
      again && `Nocheh tries ${left ? count(again) + ' of them ' : ''}again by itself.`,
      left && `Run ${again ? 'the rest' : left === 1 ? 'it' : 'them'} again in Memory.`,
      'The messages are kept.',
    ]
      .filter(Boolean)
      .join(' '),
    link: href('memory', {view: 'longterm', tab: 'actions'}),
    action: 'Memory',
    seen: {state: 'learning', count: lost.failed},
  };
}

/** Near out of disk or memory (ADR-0345), with the same limits as the problem notice. */
export function resourceIssues(m: any): Issue[] {
  const r = m?.resources;
  if (!r || r.unavailable) return [];
  const gb = (bytes: number, digits: number) => (bytes / 1024 ** 3).toFixed(digits);
  const list: Issue[] = [];
  if (r.disk_total && r.disk_free < Math.max(r.disk_total * 0.1, 5 * 1024 ** 3))
    list.push({
      tone: 'bad',
      text: `The disk is ${Math.floor(100 - (r.disk_free * 100) / r.disk_total)}% full`,
      detail: `${gb(r.disk_free, 1)} GB of ${gb(r.disk_total, 0)} GB left. Backups stop when it is too full. Free some space, such as Docker’s old build files, or make the disk bigger.`,
      link: href('system', {tab: 'storage'}),
      action: 'Storage',
    });
  const left = (r.memory_available ?? 0) + (r.swap_free ?? 0);
  if (r.memory_total && left < r.memory_total * 0.1)
    list.push({
      tone: 'bad',
      text: 'Memory is nearly used up',
      detail: `${gb(left, 1)} GB of ${gb(r.memory_total, 1)} GB left, swap included. Services may be stopped. Give the machine more memory or stop what you don’t need.`,
      link: href('system', {tab: 'services'}),
      action: 'Services',
    });
  return list;
}

/** WhatsApp turned on but not receiving: what it waits for, and what the owner can do. Starting and reconnecting are
 * moments that pass by themselves, so they only warn. */
export function whatsappIssue(m: any): Issue | null {
  const state = m?.runtime?.status?.whatsapp;
  if (!m?.whatsapp_enabled || !state || state === 'connected') return null;
  const details = m.runtime.status.whatsapp_details ?? {};
  const passing = ['starting', 'not_started', 'recovering'].includes(state);
  const detail =
    state === 'unlinked'
      ? 'No phone is linked yet. Link the spare phone in Settings › WhatsApp.'
      : state === 'pairing'
        ? 'Waiting for the code to be typed on the spare phone.'
        : state === 'logged_out'
          ? 'WhatsApp ended the link. Link the spare phone again in Settings › WhatsApp.'
          : state === 'paused'
            ? `WhatsApp couldn’t reconnect many times in a row. Nocheh tries again${details.retry_at ? ' at ' + dateTime(details.retry_at) : ' later'}.`
            : state === 'unavailable'
              ? 'Nocheh can’t reach its WhatsApp door. Check WhatsApp link under Services.'
              : state === 'failed'
                ? (whatsappReason(details.error_code) || 'The WhatsApp door stopped.') +
                  ' Nocheh doesn’t try again by itself.'
                : whatsappReason(details.error_code) || whatsappStates[state]?.label || 'Unknown state.';
  return {
    tone: passing ? 'warn' : 'bad',
    text: 'WhatsApp isn’t receiving messages',
    detail,
    link: href('settings', {view: 'whatsapp'}),
    action: 'WhatsApp settings',
  };
}
