/** Inbox wording, shapes and small helpers shared by its tabs and drawers. */
import {useCallback, useRef, useState} from 'react';
import {useChatDirectory} from '../../lib/chat-directory';
import {Globe, Plug, Send, Terminal, type LucideIcon} from 'lucide-react';
import {apiPost} from '../../lib/api';
import {privateChatErrors} from '../../lib/chats-model';
import {refreshResources, useResource} from '../../lib/resource';
import type {DecisionKind} from '../../lib/supervision';
import type {Tone} from '../../ui/core';

export type Action = {
  id: string;
  event_id?: string;
  fingerprint: string;
  kind: string;
  scope: string;
  profile?: string;
  logical_profile?: string;
  arguments: any;
  /** What the assistant says the operation does, in its own words; the exact arguments are what runs. */
  summary?: string | null;
  result?: unknown;
  state: string;
  revision?: number;
  error_code?: string | null;
  /** How an unclear outcome was closed: the owner's word, or a page read that closed itself. */
  resolution?: 'ran' | 'not_run' | 'dismissed' | 'read_closed' | null;
  resolved_at?: string | null;
  created_at: string;
  /** Why it ran, from the authority Nocheh allowed it under; absent while it waits. */
  because?: Because | null;
  /** Who or what asked for it: someone's message, a schedule or a job. */
  asked?: Because | null;
};
/** Why an action ran or who asked for it (ADR-0294), as storage names it. */
export type Because =
  | {kind: 'said'; who: 'owner' | 'member'; name: string | null; words: string | null}
  | {kind: 'approved'}
  | {
      kind: 'rule';
      what: 'site' | 'file' | 'command' | 'tool' | 'sheet' | 'exact';
      target: string | null;
      chat: string | null;
      until: string | null;
    }
  | {kind: 'setting'; connection: 'gmail' | 'github' | 'notion' | 'sheets'}
  | {kind: 'group_tools'; who: 'owner' | 'member'; name: string | null}
  | {kind: 'schedule'; name: string | null; words: string | null}
  | {kind: 'job'; title: string | null};
const quoted = (text: string) => '“' + text + '”';
const connectionNames = {gmail: 'Gmail', github: 'GitHub', notion: 'Notion', sheets: 'Google Sheets'} as const;
/** One plain line saying why an action ran, or who asked: "You said “read example.com”", "Your rule: example.com in Sales". */
export function becauseText(because: Because | null | undefined, chat: (id: string) => string): string {
  if (!because) return '';
  switch (because.kind) {
    case 'said': {
      const who = because.who === 'owner' ? 'You' : (because.name ?? 'A member');
      return because.words ? `${who} said ${quoted(because.words)}` : `${who} asked for it`;
    }
    case 'approved':
      return 'You approved its card';
    case 'rule': {
      const where = because.chat ? ' in ' + chat(because.chat) : '';
      if (because.what === 'site') return `Your rule: ${because.target ?? 'this site'}${where}`;
      if (because.what === 'file')
        return `Your rule: this file on ${because.target?.split('/')[0] ?? 'a shared site'}${where}`;
      if (because.what === 'tool') return `Your rule: this tool on ${because.target ?? 'its server'}${where}`;
      if (because.what === 'command') return `Your rule: this command${where}`;
      if (because.what === 'sheet') return `Your rule: this person’s changes to this sheet${where}`;
      return 'Allowed on an earlier card';
    }
    case 'setting':
      return `Your ${connectionNames[because.connection]} setting`;
    case 'group_tools':
      return because.who === 'owner'
        ? 'You asked in this group'
        : `${because.name ?? 'A member'}’s group permission for web pages and tools`;
    case 'schedule': {
      const name = because.name ? ' ' + quoted(because.name) : '';
      return because.words
        ? `Your schedule${name}, set when you said ${quoted(because.words)}`
        : `Your schedule${name}`;
    }
    case 'job':
      return because.title ? `Your approved job ${quoted(because.title)}` : 'A job you approved';
  }
}
export type Permission = {
  id: string;
  kind: string;
  scope: string;
  arguments: any;
  remaining: number;
  expires_at: string;
  revoked_at?: string | null;
  revision?: number;
  created_at?: string;
  /** "chat" for a rule from a card's Allow button: one site or exact command in one chat or topic. */
  grain?: 'exact' | 'chat';
  match_key?: string | null;
  space_id?: string | null;
};
export type ActionQueue = {actions: Action[]; telegram?: Action[]; permissions: Permission[]};
export type Run = {
  event_id: string;
  state: string;
  created_at: string;
  updated_at?: string;
  channel: string;
  job_name?: string;
  job_id?: string;
  profile?: string;
  scope: string;
  error_code?: string | null;
};
export type DecisionItem = {
  kind: DecisionKind;
  id: string;
  title: string;
  state: string;
  revision?: number;
  source_scope?: string | null;
  destination?: string | null;
  fingerprint?: string | null;
  /** One line on what it would do, from the server; null when the record can't say. */
  summary?: string | null;
  /** A person or project card: which one it is, and the other names folded into it. */
  subject_kind?: string | null;
  also_called?: string[];
  created_at: string;
};
export type DecisionList = {
  items: DecisionItem[];
  total: number;
  totals: Record<string, number>;
  next_cursor: string | null;
  state?: string;
};
export type DecisionDetail = DecisionItem & {detail?: any; observation?: string};

/** Short owner-facing names for each kind of decision, used on filter chips. */
export const kindNames: Record<DecisionKind, string> = {
  controlled_action: 'Actions',
  telegram_action: 'Messages',
  memory_access: 'Memory sharing',
  entity: 'People',
  knowledge: 'Organization',
};
export const decisionKinds = Object.keys(kindNames) as DecisionKind[];

export const actionNames: Record<string, string> = {
  shell: 'Run a command',
  browser: 'Open a web page',
  mcp: 'Use a connected tool',
  telegram_message: 'Send a Telegram message',
};
export const actionName = (kind: string) => actionNames[kind] ?? 'Do something outside Nocheh';
const actionIcons: Record<string, LucideIcon> = {shell: Terminal, browser: Globe, mcp: Plug, telegram_message: Send};
export const actionIcon = (kind: string): LucideIcon => actionIcons[kind] ?? Terminal;

/** The one line that says exactly what an action will do. */
export function actionSummary(action: Pick<Action, 'kind' | 'arguments'>): string {
  const args = action.arguments && typeof action.arguments === 'object' ? action.arguments : {};
  if (action.kind === 'telegram_message') return typeof args.text === 'string' ? args.text : '';
  if (action.kind === 'shell') return typeof args.command === 'string' ? args.command : '';
  if (action.kind === 'browser') return typeof args.url === 'string' ? args.url : '';
  if (action.kind === 'mcp' && args.connection === 'sheets')
    return `${String(args.tool ?? 'A call').replaceAll('_', ' ')} in Google Sheets ${args.name ?? args.input?.sheet ?? ''}`.trim();
  if (action.kind === 'mcp')
    return args.operation === 'list'
      ? `List the tools at ${args.url ?? 'a connected service'}`
      : `${args.tool ?? 'A tool'} at ${args.url ?? 'a connected service'}`;
  return '';
}

/** What a permission covers: a chat rule for a web read covers every page on its site, or of one file on a shared site
 *  (written after the site); one for another server's tool covers its calls with short input. */
export function permissionSummary(permission: Permission): string {
  if (
    permission.grain === 'chat' &&
    permission.kind === 'browser' &&
    permission.match_key?.startsWith('nocheh_browser:')
  ) {
    const covered = permission.match_key.slice('nocheh_browser:'.length);
    return (covered.includes('/') ? 'Any page of the shared file ' : 'Any page on ') + covered;
  }
  // A sheet's rule covers the changes one person asks for in one chat or topic (ADR-0332).
  if (permission.grain === 'chat' && permission.match_key?.startsWith('nocheh_sheets:'))
    return (
      'Changes by the same person to the Google Sheet ' +
      (permission.arguments?.name ?? permission.arguments?.input?.sheet ?? '')
    );
  if (permission.grain === 'chat' && permission.kind === 'mcp')
    return 'Calls with short input: ' + actionSummary(permission);
  return actionSummary(permission);
}

/** Where a Telegram message goes, or where an action was asked for. */
export const actionPlace = (action: Action) =>
  action.kind === 'telegram_message' && typeof action.arguments?.destination === 'string'
    ? action.arguments.destination
    : action.scope;

const stateText: Record<string, [string, Tone]> = {
  proposed: ['Needs you', 'warn'],
  pending: ['Needs you', 'warn'],
  review: ['Needs you', 'warn'],
  ambiguous: ['Unclear if it ran', 'warn'],
  approved: ['Approved, starting', 'info'],
  queued: ['Approved, waiting to apply', 'info'],
  waiting: ['Waiting to apply', 'info'],
  running: ['Running', 'info'],
  captured: ['Not started', 'neutral'],
  done: ['Done', 'good'],
  applied: ['Done', 'good'],
  delivered: ['Shared', 'good'],
  confirmed: ['Confirmed', 'good'],
  rejected: ['Denied', 'neutral'],
  cancelled: ['Cancelled', 'neutral'],
  undone: ['Undone', 'neutral'],
  expired: ['Expired', 'neutral'],
  failed: ['Failed', 'bad'],
  stale: ['Can’t be applied', 'bad'],
  interrupted: ['Interrupted', 'warn'],
  suspended: ['Paused', 'warn'],
};
export const stateLabel = (state: string): [string, Tone] =>
  stateText[state] ?? [
    state ? state.charAt(0).toUpperCase() + state.slice(1).replaceAll('_', ' ') : 'Unknown',
    'neutral',
  ];

const resolutionText: Record<string, [string, Tone]> = {
  read_closed: ['Closed, no answer', 'neutral'],
  ran: ['You marked it ran', 'good'],
  not_run: ['You marked it didn’t run', 'neutral'],
  dismissed: ['Dismissed', 'neutral'],
};
const messageResolutionText: Record<string, [string, Tone]> = {
  ran: ['You marked it sent', 'good'],
  not_run: ['You marked it not sent', 'neutral'],
};
/** An action's label: an unclear one that was closed says how. */
export const actionStateLabel = (action: Pick<Action, 'kind' | 'state' | 'resolution'>): [string, Tone] => {
  const closed = action.state === 'ambiguous' && action.resolution ? action.resolution : null;
  if (!closed) return stateLabel(action.state);
  return (
    (action.kind === 'telegram_message' && messageResolutionText[closed]) ||
    resolutionText[closed] ||
    stateLabel(action.state)
  );
};

/** Plain words for an error code from the API. */
export function problemText(error: unknown): string {
  const code = error instanceof Error ? error.message : String(error ?? '');
  if (privateChatErrors[code]) return privateChatErrors[code]!;
  if (/expired/.test(code)) return 'This request expired. Nocheh will ask again if it is still needed.';
  if (code === 'memory_fact_changed')
    return 'The fact changed after this was suggested, so it can’t be shared in this form.';
  if (/context_changed/.test(code))
    return 'Something it used changed after it was asked. It can’t be approved now. Ask again if you still want it.';
  if (code === 'action_already_started_or_closed') return 'This was already decided, or it has started.';
  if (code === 'action_delivery_denied') return 'Your security settings don’t allow sending this message.';
  if (code === 'destination_not_served')
    return 'Nocheh doesn’t serve that chat now, so nothing was sent. Select the group on the Chats page, or make the person a member in a selected group on the Members page.';
  if (code === 'job_report_not_served')
    return 'The job finished, but its chat is not served now, so its report was not sent.';
  if (code === 'job_report_not_delivered') return 'The job finished, but its report could not be delivered.';
  if (code === 'invalid_permission_bounds') return 'Choose up to 30 days and up to 1000 uses.';
  if (code === 'entity_target_required' || code === 'active_entity_required')
    return 'Enter the ID of a person Nocheh already knows.';
  if (code === 'entity_kind_mismatch') return 'That ID belongs to something of a different kind.';
  if (code === 'member_changed')
    return 'Not sent: the member who asked was paused or removed, or a switch for them was turned off.';
  if (/changed|conflict/.test(code)) return 'This changed somewhere else. Reload to see the latest, your text is kept.';
  if (/not_found/.test(code)) return 'This no longer exists. It may have been handled already.';
  if (/pending|busy|in_progress/.test(code)) return 'Nocheh is busy with this right now. Try again in a moment.';
  if (code === 'tools_operation_unavailable' || code === 'fixture_capability_unavailable')
    return 'This can’t be reached right now. Try again in a moment.';
  if (!code || code === 'request_failed' || /fetch|network|JSON/i.test(code))
    return 'Couldn’t reach Nocheh. Try again.';
  return 'It didn’t go through: ' + code.replaceAll('_', ' ') + '.';
}

function newOperationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'op-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
}

/**
 * Sends an owner command. Retrying the exact same request reuses its
 * operation id, so a request that reached the server is never applied twice.
 */
export function useCommand() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const last = useRef<{signature: string; id: string} | null>(null);
  const run = useCallback(
    async <T = any>(
      path: string,
      body: Record<string, unknown>,
      tag = 'default',
      idempotent = true,
    ): Promise<T | null> => {
      const signature = JSON.stringify([path, body]);
      if (!last.current || last.current.signature !== signature) last.current = {signature, id: newOperationId()};
      setBusy(tag);
      setError('');
      try {
        const result = await apiPost<T>(path, idempotent ? {...body, operation_id: last.current.id} : body);
        last.current = null;
        void refreshResources();
        return result;
      } catch (caught) {
        setError(problemText(caught));
        return null;
      } finally {
        setBusy(null);
      }
    },
    [],
  );
  return {busy, error, run, clear: () => setError('')};
}

/** Chat names, for saying where something happens. What a chat is comes from the chat directory (ADR-0252). */
export function useChatNames(): (space: string | null | undefined) => string {
  const chats = useChatDirectory(60000);
  return (space: string | null | undefined) => {
    if (!space) return 'Unknown chat';
    const row = chats.find(space);
    if (!row) return 'Unknown chat';
    if (row.owner && row.kind === 'private') return 'your private chat';
    if (row.name) return row.kind === 'topic' && row.parent_name ? `${row.name} · ${row.parent_name}` : row.name;
    if (row.kind === 'topic') return 'A topic in a group';
    return row.kind === 'group' ? 'A group chat' : 'A private chat';
  };
}

const units: [Intl.RelativeTimeFormatUnit, number][] = [
  ['day', 86400],
  ['hour', 3600],
  ['minute', 60],
];
const relative = new Intl.RelativeTimeFormat(undefined, {numeric: 'auto', style: 'short'});
/** "5 min. ago" or "in 2 hr." */
export function fromNow(iso: string | null | undefined): string {
  if (!iso) return '';
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return '';
  if (Math.abs(seconds) < 60) return seconds < 0 ? 'just now' : 'in under a minute';
  for (const [unit, size] of units)
    if (Math.abs(seconds) >= size || unit === 'minute') return relative.format(Math.round(seconds / size), unit);
  return '';
}
export const fullTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : '');

export const byNewest = <T extends {created_at: string}>(a: T, b: T) =>
  String(b.created_at).localeCompare(String(a.created_at));
