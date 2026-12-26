/** Small pieces shared by the Memory tabs: saving, plain error words, chat names and evidence links. */
import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {apiPost} from '../../lib/api';
import {currentAppId, privateChatErrors, type Chat} from '../../lib/chats-model';
import {useChatDirectory} from '../../lib/chat-directory';
import {refreshResources} from '../../lib/resource';
import {OriginalItem, useNamedOriginals} from '../../lib/originals';
import {cn} from '../../lib/utils';

export const CONFLICT_TEXT = 'This changed somewhere else. Reload to see the latest, your text is kept.';

/** Plain words for an error code the owner API returns. */
export function errorWords(error: unknown): string {
  const code = String((error as Error)?.message ?? error ?? '');
  if (privateChatErrors[code]) return privateChatErrors[code]!;
  if (/conflict|changed/.test(code)) return CONFLICT_TEXT;
  const known: Record<string, string> = {
    honcho_live_acceptance_pending: 'Long-term memory hasn’t passed its checks yet, so it can’t be connected.',
    honcho_budget_requires_accepted_memory: 'Connect long-term memory first, then change the limit.',
    invalid_thinking_limit: 'Enter an amount in dollars, $0 or more.',
    memory_detached: 'Connect long-term memory first.',
    memory_engine_unavailable: 'Long-term memory can’t be reached right now. Try again in a minute.',
    memory_engine_rejected: 'Long-term memory turned this down, so nothing changed. Try again in a minute.',
    memory_engine_invalid_response: 'Long-term memory gave an answer Nocheh couldn’t read. Try again in a minute.',
    memory_engine_unsupported: 'The memory engine in use can’t do this.',
    memory_workspace_missing: 'Long-term memory hasn’t learned anything yet.',
    invalid_memory_scope: 'Choose at least one chat, or every chat.',
    active_project_required: 'Choose a project that isn’t archived.',
    sharing_rule_limit:
      'That goes past a sharing limit: at most ten automatic rules can share into one group, and at most 100 chats into one chat. Turn one off first.',
    project_topic_follows_group: 'A topic always follows its group’s project. Change the group’s project instead.',
    memory_fact_not_found: 'This fact was retired or removed.',
    entity_rename_invalid: 'Only active people can be renamed.',
    entity_note_invalid: 'Only active people can have a private note.',
    memory_correction_required: 'Type the corrected wording first.',
    invalid_entity_relationship: 'That kind of relationship can’t be used here.',
    invalid_grant_expiration: 'Choose an end date in the future.',
    invalid_organization_delegation: 'Give it a name, pick at least one chat, and an end date in the future.',
    owner_required: 'Only the owner can do this.',
    task_title_required: 'Type the task first.',
    invalid_task_due: 'Choose a real day for the due date.',
    task_not_found: 'This task isn’t there any more. Reload to see the latest.',
    invalid_task_time: 'Choose a real time of day.',
    invalid_task_start: 'Choose a real day for the start.',
    task_start_after_due: 'The start can’t be after the due day.',
    task_due_time_needs_day: 'Choose a due day before a due time.',
    task_start_time_needs_day: 'Choose a start day before a start time.',
    task_reminder_past: 'A new reminder has to be in the future.',
    invalid_task_reminder: 'Choose a day and time for each reminder.',
    task_reminder_limit:
      'A task keeps up to 10 reminders of your own, and one save can add at most 10. Remove one first.',
    invalid_task_reminders: 'These reminder times could not be saved. Check the list and try again.',
    destination_not_served: 'Nocheh doesn’t serve that chat now. Select the group on the Chats page first.',
    invalid_task_repeat: 'Check how often the task repeats.',
    task_parent_cycle: 'A task can’t sit under itself or under one of its own subtasks.',
    task_parent_other_list: 'A subtask stays in its parent’s list. Take it out from under its parent first.',
    task_in_trash: 'This task is in the trash. Restore it first.',
    task_changed_since: 'These fields changed again after that. Undo the later change first, or restore a version.',
    task_version_unavailable:
      'This can’t be put back: something it needs is gone, or a later change, such as a move to another list, can’t be undone.',
    task_change_not_found: 'That history entry is gone. Reload and try again.',
    task_topic_tracked: 'Another task already tracks this topic. Stop tracking there first.',
    task_topic_required:
      'A task that tracks a topic stays in its project, keeps its topic and has no parent task. Stop tracking first.',
    task_not_in_trash: 'Move the task to the trash before deleting it for good.',
    task_project_archived: 'That project is archived, so tasks can’t be added to it.',
    task_person_not_found: 'One of the people isn’t in Memory › People any more.',
    invalid_task_url: 'Links have to start with http:// or https://.',
    invalid_task_property_value: 'One of your columns has a value it can’t take.',
    task_status_category_required: 'Keep at least one status of each kind: not started, in progress, done and dropped.',
    duplicate_task_status: 'Two statuses have the same name.',
    duplicate_task_property: 'Two columns have the same name.',
    duplicate_task_option: 'Two choices in a column have the same name.',
    duplicate_task_priority: 'Two priorities have the same name.',
    invalid_task_time_zone: 'Choose a time zone from the list.',
    task_comment_required: 'Write the comment first.',
    wait_for_active_jobs: 'Nocheh is busy with another job. Try again in a minute.',
    operation_in_progress: 'Nocheh is busy with another job. Try again in a minute.',
    fixture_capability_unavailable: 'This server doesn’t offer that yet.',
    not_found: 'This server doesn’t offer that yet.',
    request_failed: 'Nocheh didn’t answer. Try again.',
  };
  if (known[code]) return known[code]!;
  if (/^invalid_/.test(code)) return 'Something in the form isn’t accepted. Check it and try again.';
  if (/pending|busy/.test(code)) return 'Nocheh is busy right now. Try again in a minute.';
  if (/Failed to fetch|NetworkError|JSON/.test(code))
    return 'Couldn’t reach Nocheh. Check that it is running and try again.';
  const words = code.replace(/_/g, ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) + '.' : 'Something went wrong. Try again.';
}

/**
 * Sends one owner change. A retry of the very same change reuses its
 * operation id so the server applies it once. On success every visible list
 * refreshes; on failure the plain error is kept for the form to show.
 */
export function useCommand() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const last = useRef<{key: string; id: string} | null>(null);
  const run = useCallback(async <T = any,>(path: string, body: Record<string, unknown>): Promise<T | null> => {
    const key = path + '\u0000' + JSON.stringify(body);
    const id = last.current?.key === key ? last.current.id : crypto.randomUUID();
    last.current = {key, id};
    setBusy(true);
    setError('');
    try {
      const result = await apiPost<T>(path, {...body, operation_id: id});
      last.current = null;
      void refreshResources();
      return result;
    } catch (failure) {
      setError(errorWords(failure));
      return null;
    } finally {
      setBusy(false);
    }
  }, []);
  return {busy, error, run, clear: () => setError('')};
}

export type Conversation = Chat;

/**
 * Chat names by their id, for showing a chat instead of a number, and what each chat is, from the chat directory
 * (ADR-0252): never from the id.
 */
export function useChats() {
  const chats = useChatDirectory(60000);
  const name = (space: string | null | undefined): string => {
    if (!space) return 'Unknown chat';
    const row = chats.find(space);
    return row ? chatName(row) : 'Unknown chat';
  };
  return {
    items: chats.items,
    name,
    find: chats.find,
    isGroup: chats.isGroup,
    settled: chats.settled,
    notGroup: chats.notGroup,
    parentOf: chats.parentOf,
    error: chats.directory.error,
    loading: chats.directory.loading,
  };
}

export function chatName(row: Conversation): string {
  const own = row.name?.trim();
  if (row.kind === 'topic') return (row.parent_name?.trim() || 'Group') + ' › ' + (own || 'topic');
  const label = currentAppId(row);
  return (
    own ||
    (row.kind === 'private' ? 'Private chat' : row.kind === 'group' ? 'Group' : 'Chat') + (label ? ' ' + label : '')
  );
}

/**
 * Links to the original messages a fact came from, each with a short label in your words and when it was sent; a
 * retired message is never linked (ADR-0261 step 4). Until the labels come, or if they can't, the links show alone.
 */
export function EvidenceLinks({sources, className}: {sources?: {id: string}[] | null; className?: string}) {
  const list = (sources ?? []).filter(source => source?.id);
  const shown = list.slice(0, 12);
  const named = useNamedOriginals(shown.map(source => source.id));
  if (!list.length) return <p className={cn('text-sm text-muted-foreground', className)}>No linked messages.</p>;
  return (
    <ul className={cn('space-y-0.5 text-sm', className)} aria-label="Original messages">
      {shown.map((source, index) => {
        const text = 'Original message' + (list.length > 1 ? ' ' + (index + 1) : '');
        const original = named.get(source.id);
        return (
          <li key={source.id + index} className="break-words">
            {original ? (
              <OriginalItem original={original} linkText={text} />
            ) : (
              <a className="link" href={'#messages?source=' + encodeURIComponent(source.id)}>
                {text}
              </a>
            )}
          </li>
        );
      })}
      {list.length > 12 && <li className="text-muted-foreground">and {list.length - 12} more</li>}
    </ul>
  );
}

/** A short date such as "12 Oct 2026, 14:05". */
export function when(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
}

/** The value once it has stopped changing for `ms`, so typing doesn't send a request per key. */
export function useDebounced(value: string, ms = 300) {
  const [current, setCurrent] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setCurrent(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return current;
}

/** Cursor pages: the stack of `after` values seen so far. */
export function useCursorPages(reset: string) {
  const [state, setState] = useState<{reset: string; pages: string[]}>({reset, pages: ['']});
  const pages = state.reset === reset ? state.pages : [''];
  return {
    after: pages.at(-1)!,
    page: pages.length - 1,
    go: (page: number, next: string | null | undefined) =>
      setState({
        reset,
        pages: page > pages.length - 1 && next ? [...pages, next] : pages.slice(0, Math.max(1, page + 1)),
      }),
  };
}

/** How many rows a Memory table shows at once. */
const ROWS = 10;
/** More tables than one server page makes, so its first table's number is never another page's. */
const SPAN = 100;

/**
 * One server page of a list cut into tables of ROWS, so the list stays near one screen: the rows to show, and what the
 * pager needs to step through both the tables and the server's pages. A new `reset` starts at the first table.
 */
export function useTableRows<T>(
  rows: readonly T[],
  cursor: ReturnType<typeof useCursorPages>,
  next: string | null | undefined,
  reset: string,
) {
  const [at, setAt] = useState({reset, page: 0, index: 0});
  const parts = Math.max(1, Math.ceil(rows.length / ROWS));
  const index = at.reset === reset && at.page === cursor.page ? Math.min(at.index, parts - 1) : 0;
  const number = cursor.page * SPAN + index;
  return {
    shown: rows.slice(index * ROWS, (index + 1) * ROWS),
    pager: {
      page: number,
      hasNext: index + 1 < parts || !!next,
      onPage: (to: number) => {
        const step = to > number ? 1 : -1;
        if (index + step >= 0 && index + step < parts) return setAt({reset, page: cursor.page, index: index + step});
        cursor.go(cursor.page + step, next);
        // Stepping back lands on the last rows of the page before, which is where the owner came from.
        setAt({reset, page: cursor.page + step, index: step > 0 ? 0 : SPAN - 1});
      },
    },
  };
}

export const certainty: Record<string, {label: string; tone: 'good' | 'info' | 'warn'}> = {
  explicit: {label: 'Stated', tone: 'good'},
  supported: {label: 'Likely', tone: 'info'},
  uncertain: {label: 'Unsure', tone: 'warn'},
};

/** The row over each list on Memory › Facts: which list on the left, its own filters on the right. */
export function FactsBar({choice, children}: {choice: ReactNode; children?: ReactNode}) {
  return (
    <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-end md:justify-between">
      <div className="min-w-0">{choice}</div>
      {children}
    </div>
  );
}
