"""Problems worth telling the owner about, and the Telegram notice that tells them.

The dashboard runs `check` every two minutes. It reads what System › Health reads, plus
today's model usage and the files Hermes's readers could not read, and, only when Settings › Telegram › Tell me about
problems is on (off by default), sends the owner's private chat one message that lists every problem that is new or worse.
System › Health and the count on System in the dashboard's menu show the same problems either way. A problem repeats at most once an hour, and only when it got
worse; one that goes away and comes back is new again. A memory-label step that fails is told only once it lasts:
it is held until a check finds it still failing ten minutes on, or failing three more times, and a step that works
before then drops it without a message (ADR-0315). Failed and uncertain background
tasks are kept forever, so only their growth is news: the first check after an
installation that can read them records the totals it finds without a message.

When a problem clears, the notice that told the owner about it is edited in place: its line is
marked ✅ with the time, and once every line has cleared the notice loses its buttons."""
import hashlib
import json
import os
import re
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

RECORD = 'admin/problem-notices.json'
QUIET_SECONDS = 3600
# Problems a restart causes for a moment.
STEADY = ('application', 'service', 'workers', 'work_unchecked')
# Counts kept forever, so only their growth is news.
TOTALS = ('failed:', 'uncertain:')
# Counts over a rolling day drop as old ones age out, so the highest count told stays the bar until they clear.
ROLLING = ('sends',)
MAX_LINES = 20
# Sent notices are followed for a week, so a problem that clears later still marks its line.
FOLLOW_SECONDS = 7 * 86400
MAX_FOLLOWED = 50
# What each kind of problem needs to read before it may count as cleared.
SOURCES = {'application': 'application', 'service': 'services', 'models': 'routes', 'work_unchecked': 'work', 'workers': 'work',
           'failed': 'work', 'uncertain': 'work', 'spool': 'spool', 'sends': 'sends', 'github': 'github', 'telegram': 'telegram',
           'whatsapp': 'whatsapp',
           'reader': 'readers', 'notes': 'notes', 'memory_read': 'notes', 'note_labels': 'store_notes', 'forwards_read': 'store_notes',
           'source_tags': 'store_notes', 'note_refs': 'store_notes',
           'backup': 'backups', 'backup_unreadable': 'backups', 'backup_skipped': 'backups', 'offsite': 'backups', 'offsite_skipped': 'backups',
           'machine_cleanup': 'machines', 'disk_low': 'resources', 'memory_low': 'resources', 'unreadable_code': 'code'}
# Near out of room (ADR-0345): free disk under a tenth of the disk or 5 GiB, whichever is more, or free memory and swap
# together under a tenth of the memory, where the machine starts to stop programs.
DISK_FREE_SHARE = 0.10
DISK_FREE_MINIMUM = 5 * 1024 ** 3
MEMORY_FREE_SHARE = 0.10
GIB = 1024 ** 3
# A part's model calls, a reader's files, the steps that tell where notes came from and turns that read long-term
# memory, counted per day with those that worked: they clear once one works after the last failure a check saw. Hermes's
# steps (notes, memory_read) and the stores' (note_labels, forwards_read, source_tags, note_refs) are lines of their own, so a step
# that works on one side never clears the other's.
COUNTED_TODAY = ('model', 'reader', 'notes', 'memory_read', 'note_labels', 'forwards_read', 'source_tags', 'note_refs')
NOTE_LINES = ('notes', 'memory_read', 'note_labels', 'forwards_read', 'source_tags', 'note_refs')
# A note line falls back to a less exact source and usually works again on the next try, so a new or worse one is held:
# told once it still fails HOLD_SECONDS after it was first held, or failed HOLD_FAILURES more times since it was last
# told; dropped without a message when a step works after its last failure first (ADR-0315).
HOLD_SECONDS = 600
HOLD_FAILURES = 3
# Sends of the notices themselves, left out of the 'sends' count so a notice that fails cannot feed itself.
OWN_SENDS = ('notice', 'notice_update')
# Background work families, as System › Work names them.
FAMILIES = {
    'telegram': 'Telegram replies', 'preparation': 'Preparing messages', 'browser': 'Browser chat',
    'schedules': 'Scheduled runs', 'imports': 'Chat imports', 'memory_review': 'Memory notes',
    'honcho': 'Long-term memory sync', 'actions': 'Approved messages', 'tools': 'Approved tools',
    'organization': 'Organizing knowledge',
}
# Why model calls failed, by the usage tracker's codes (services/hermes/usage.py REASONS).
MODEL_REASONS = {
    'refused': 'refused by the model', 'rate_limited': 'over the provider’s rate or usage limit',
    'key_rejected': 'the provider refused the key', 'model_not_found': 'the provider doesn’t know this model',
    'too_long': 'too long for the model', 'timed_out': 'took too long', 'provider_error': 'the provider had an error',
    'interrupted': 'stopped before finishing', 'empty_answer': 'the model gave an empty answer',
    'input_limit': 'reached its input limit without saving a note, and won’t run again',
    'bad_answer': 'the model’s answer couldn’t be used', 'nocheh_error': 'Nocheh’s own error', 'unknown': 'reason not known',
}
# The provider's exact error, by Hermes's names for it (services/hermes/usage.py causes), when it says more than the reason.
CAUSES = {
    'overloaded': 'the provider was overloaded', 'server_error': 'the provider had a server error',
    'upstream_blocked': 'a proxy in front of the provider blocked the call',
    'incomplete_response': 'the provider stopped before answering', 'format_error': 'the provider rejected the request',
    'connection': 'couldn’t reach the provider or lost the connection', 'timeout': 'took too long',
    'rate_limit': 'over the provider’s rate limit', 'upstream_rate_limit': 'over the provider’s rate limit',
    'billing': 'the provider account is out of credit or over its limit', 'auth': 'the provider refused the key',
    'auth_permanent': 'the provider refused the key', 'model_entitlement': 'the provider account can’t use this model',
    'model_not_found': 'the provider doesn’t know this model', 'context_overflow': 'too long for the model',
    'payload_too_large': 'too long for the model', 'content_policy_blocked': 'refused by the model',
    'provider_policy_blocked': 'the provider account’s privacy settings blocked this model',
    'data_policy_denied': 'a connected app’s data can’t go to a model that may train on it',
    # The assistant stopped a run itself (services/hermes/usage.py LOOP_STOP), not the provider.
    'loop_error': 'the assistant stopped the run after errors',
    'pending_tool_result': 'the model stopped after a tool call without answering',
    'local_processing_error': 'the assistant failed while handling the model’s answer',
    'repeated_outer_errors': 'the assistant stopped after repeated errors',
    'error_near_max_iterations': 'an error came near the run’s step limit',
    'redirect_restart_limit_exceeded': 'the run restarted too often and stopped',
    'rebuilt_restart_limit_exceeded': 'the run restarted too often and stopped',
}
CAUSE = re.compile(r'([a-z][a-z0-9_]{0,47})(?::([1-5][0-9]{2}))?')
# Hermes's file readers (services/hermes/usage.py READERS): the part, one file, more files, and what reading one is.
READERS = {'document': ('Documents', 'file', 'files', 'read'), 'image': ('Images', 'image', 'images', 'read'),
           'voice': ('Voice notes', 'recording', 'recordings', 'transcribed')}
# Why a reader could not read a file in Hermes's locked-down container (ADR-0251; services/hermes/usage.py WRITE_FAILURES).
WRITE_FAILURES = {
    'temp_full': 'Hermes’s temporary space was full. Restarting Hermes empties it',
    'read_only': 'Hermes’s locked-down container refused a file write',
}
# Why a backup did not finish, by its fixed code; never a file name, which a command may choose (ADR-0251).
BACKUP_REASONS = {
    'backup_unsupported_link': 'a file link outside a command workspace', 'backup_disk_full': 'the disk filled up',
    'backup_interrupted': 'it was stopped before it finished', 'backup_failed': 'see System › Backups',
}
OFFSITE_REASONS = {'offsite_low_disk': 'not enough free disk space'}
WHATSAPP_REASONS = {'whatsapp_adapter_failed': 'the WhatsApp door stopped after an error'}
TELEGRAM_REASONS = {
    'telegram_network_error': 'it couldn’t reach Telegram', 'telegram_polling_conflict': 'another copy of the bot was running',
    'invalid_token': 'Telegram refused the bot token', 'missing_credentials': 'no bot token is set',
}


def _plural(count, one, many):
    return f'{count} {one if count == 1 else many}'


def _family(name):
    return FAMILIES.get(name, str(name).replace('_', ' ').capitalize())


def _sends(monitoring):
    """Sends to chat apps that failed in storage's last-day window, without the notices' own, or None when
    storage's summary could not be read."""
    sends = (monitoring.get('archive') or {}).get('chat_sends')
    if not isinstance(sends, dict) or type(sends.get('problems')) is not int or not isinstance(sends.get('problem_kinds'), dict):
        return None
    own = sum(count for kind, count in sends['problem_kinds'].items() if kind in OWN_SENDS and type(count) is int)
    return max(sends['problems'] - own, 0)


def problems(monitoring, usage_rows, today):
    """The current problems: a key, a count that grows when the problem gets worse, and
    `total` for counts that only ever grow. Texts are built when a notice is sent."""
    found = []

    def add(key, count, kind, total=False, **detail):
        # A total is listed even at zero, so a cleared history counts its growth from zero.
        if count > 0 or total:
            found.append({'key': key, 'count': count, 'kind': kind, 'total': total, **detail})

    application = monitoring.get('application') or {}
    if application.get('unavailable') or application.get('ok') is False:
        add('application', 1, 'application')
    for service in monitoring.get('services') or []:
        if service.get('state') == 'unhealthy':
            add('service:' + service['service'], 1, 'service', name=service.get('tool') or service['service'])
    missing = [route.get('label') or route.get('part') for route in monitoring.get('routes') or [] if isinstance(route, dict) and not route.get('configured')]
    add('models', len(missing), 'models', parts=missing)
    work = monitoring.get('workflows') or {}
    if work.get('unavailable'):
        add('work_unchecked', 1, 'work_unchecked')
    failed, uncertain, retryable = {}, {}, {}
    for row in work.get('counts') or []:
        if row.get('state') in ('failed', 'retryable_failed'):
            failed[row['family']] = failed.get(row['family'], 0) + row['count']
            # The tasks Retry failed can start now; the rest are closed for good.
            if row['state'] == 'retryable_failed' or row['family'] == 'organization':
                retryable[row['family']] = retryable.get(row['family'], 0) + row['count']
        elif row.get('state') == 'ambiguous':
            uncertain[row['family']] = uncertain.get(row['family'], 0) + row['count']
    for family, count in failed.items():
        add('failed:' + family, count, 'failed', total=True, label=_family(family), family=family, retryable=retryable.get(family, 0))
    for family, count in uncertain.items():
        add('uncertain:' + family, count, 'uncertain', total=True, label=_family(family), family=family)
    workers = [w for w in work.get('workers') or [] if w.get('owner') != 'legacy']
    add('workers', sum(1 for w in workers if not w.get('connected')), 'workers')
    spool = ((monitoring.get('archive') or {}).get('archive') or {}).get('spool_failures')
    add('spool', len(spool) if isinstance(spool, list) else 0, 'spool')
    add('sends', _sends(monitoring) or 0, 'sends')
    incident = monitoring.get('telegram_incident')
    if incident and incident.get('at'):
        add('telegram:' + str(incident['at']), 1, 'telegram', at=str(incident['at']), reason=incident.get('error_code'))
    incident = monitoring.get('whatsapp_incident')
    if incident and incident.get('at'):
        add('whatsapp:' + str(incident['at']), 1, 'whatsapp', at=str(incident['at']), reason=incident.get('error_code'))
    for row in usage_rows:
        if row.get('day') != today:
            continue
        hidden, failed = row.get('hidden') or 0, row.get('failed') or 0
        runs = row.get('runs')
        add(f"model:{today}:{row['part']}:{row['provider']}:{row['model']}", failed + hidden, 'model',
            label=row.get('label') or row['part'], model=row['model'], failed=failed,
            refused=row.get('refused') or 0, hidden=hidden, reasons=row.get('reasons') or {}, causes=row.get('causes') or {},
            # Calls that worked today, so a notice can say when the model works again. A run Nocheh stopped, such as
            # one cut by a new safety epoch, did not work.
            ok=runs - failed - (row.get('stopped') or 0) if type(runs) is int else None)
    # Files a reader could not read because a write failed; not model calls, so never a model line too.
    readers = monitoring.get('reader_problems')
    for row in readers if isinstance(readers, list) else []:
        if row.get('day') == today and row.get('failure') in WRITE_FAILURES and type(row.get('failed')) is int:
            add(f"reader:{today}:{row['reader']}:{row['failure']}", row['failed'], 'reader', reader=row['reader'],
                label=row.get('label') or row['reader'], failure=row['failure'],
                # Reads that worked today, so a notice can say when reading works again.
                ok=row.get('ok') if type(row.get('ok')) is int else None)
    # Steps that failed to record or look up where notes came from, counted per attempt so a failure that comes back
    # grows the count, and turns that could not read long-term memory in full (ADR-0257; services/hermes/usage.py NOTE_KINDS),
    # then the stores' own: labelling notes, recall's ask of the owner's forwards and files, and source tags
    # (monitoring.STORE_NOTE_KINDS).
    notes = monitoring.get('note_problems')
    for row in notes if isinstance(notes, list) else []:
        if row.get('day') == today and row.get('kind') in NOTE_LINES and type(row.get('failed')) is int:
            add(f"{row['kind']}:{today}", row['failed'], row['kind'], ok=row.get('ok') if type(row.get('ok')) is int else None)
    # Nocheh's GitHub app: its key never expires, so only a refused one gives a notice.
    if (monitoring.get('github') or {}).get('reconnect'):
        add('github', 1, 'github', reason='reconnect')
    # Each count grows with every backup or copy that did not happen, so each one is news again.
    backups = monitoring.get('backups')
    if isinstance(backups, dict) and not backups.get('unavailable'):
        count = lambda name: backups.get(name) if type(backups.get(name)) is int and backups[name] > 0 else 0
        add('backup', count('failed'), 'backup', reason=backups.get('reason'))
        add('backup_unreadable', count('unreadable'), 'backup_unreadable')
        add('backup_skipped', count('skipped_days'), 'backup_skipped')
        add('offsite', count('offsite_failed'), 'offsite', reason=backups.get('offsite_reason'))
        add('offsite_skipped', count('offsite_skipped'), 'offsite_skipped')
    # Stopped machine jobs whose programs Nocheh could not end, over the last 7 days: each one is news, since programs a
    # job started may still run on the owner's machine (machine jobs' start-up files).
    machines = monitoring.get('machines')
    if isinstance(machines, dict) and not machines.get('unavailable') and type(machines.get('cleanup_failed')) is int:
        add('machine_cleanup', machines['cleanup_failed'], 'machine_cleanup')
    # The disk counts in whole percent used, so a disk that keeps filling is news again (at most once an hour).
    room = monitoring.get('resources')
    if isinstance(room, dict) and not room.get('unavailable'):
        total, free = room.get('disk_total') or 0, room.get('disk_free') or 0
        if total and free < max(total * DISK_FREE_SHARE, DISK_FREE_MINIMUM):
            add('disk_low', int(100 - free * 100 / total), 'disk_low', free=free, total=total)
        memory, left = room.get('memory_total') or 0, (room.get('memory_available') or 0) + (room.get('swap_free') or 0)
        if memory and left < memory * MEMORY_FREE_SHARE:
            add('memory_low', 1, 'memory_low', free=left, total=memory)
    # Nocheh's own program files the dashboard can't read: pages and checks that import one fail with only an error.
    code = monitoring.get('unreadable_code')
    if isinstance(code, dict) and type(code.get('count')) is int:
        add('unreadable_code', code['count'], 'unreadable_code')
    return found


def _cause_words(reason, code, status):
    """A cause in the owner's words, such as 'the provider was overloaded (HTTP 529)'."""
    # A status Hermes has no name for: a 4xx means the provider would not take the request.
    words = CAUSES.get(code) or (CAUSES['format_error'] if code == 'http_error' and str(status or '').startswith('4')
                                 else MODEL_REASONS.get(reason, MODEL_REASONS['unknown']))
    notes = [] if code in CAUSES or code == 'http_error' else [code.replace('_', ' ')]
    if status:
        notes.append('HTTP ' + status)
    return words + (f" ({', '.join(notes)})" if notes else '')


def why(problem):
    """Why a part's model calls failed, most common first, such as '2 refused by the model, 1 took too long',
    with the provider's exact error where it is known, such as '1 the provider was overloaded (HTTP 529)',
    or '' when nothing is known."""
    reasons = {key: count for key, count in (problem.get('reasons') or {}).items() if isinstance(count, int) and count > 0}
    # Calls counted before reasons were kept: only their refusals are known.
    refused = problem.get('refused') or 0
    if refused > reasons.get('refused', 0):
        reasons['refused'] = refused
    known = sum(reasons.values())
    if known < (problem.get('failed') or 0) and reasons:
        reasons['unknown'] = reasons.get('unknown', 0) + problem['failed'] - known
    # Each reason's calls by the provider's exact error, such as {'provider_error': {('overloaded', '529'): 1}}.
    causes = {}
    for key, count in (problem.get('causes') or {}).items():
        reason, _, detail = str(key).partition(':')
        found = CAUSE.fullmatch(detail)
        if reason in reasons and found and isinstance(count, int) and count > 0:
            causes.setdefault(reason, {})[found.groups()] = count
    if not reasons or list(reasons) == ['unknown'] and not causes:
        return ''
    # Counts by their words, so a cause that says no more than its reason joins it.
    pieces = {}
    def add(words, count, rank):
        total, first = pieces.get(words, (0, rank))
        pieces[words] = (total + count, min(first, rank))
    for reason, count in reasons.items():
        rank = list(MODEL_REASONS).index(reason) if reason in MODEL_REASONS else 99
        for (code, status), found in sorted(causes.get(reason, {}).items(), key=lambda item: -item[1]):
            found = min(found, count)
            if found:
                add(_cause_words(reason, code, status), found, rank)
                count -= found
        if count:
            add(MODEL_REASONS.get(reason, MODEL_REASONS['unknown']), count, rank)
    ordered = sorted(pieces.items(), key=lambda item: (-item[1][0], item[1][1]))
    return ', '.join(f'{count} {words}' for words, (count, _) in ordered)


def text(problem, new, zone='UTC'):
    """One plain line for the owner, its times in the owner's time zone. `new` is how much the count grew since the
    last notice."""
    kind, count = problem['kind'], problem['count']
    if kind == 'application':
        return 'Nocheh’s main service isn’t answering. Messages may not be saved or answered.'
    if kind == 'service':
        return f"{problem['name']} isn’t running as expected."
    if kind == 'models':
        return f"No model is set up for {', '.join(problem['parts'])}. That work waits until a model is chosen."
    if kind == 'work_unchecked':
        return 'Background work couldn’t be checked.'
    if kind == 'failed':
        return f"{problem['label']}: {_plural(new, 'task', 'tasks')} failed ({count} so far)."
    if kind == 'uncertain':
        return (f"{problem['label']}: {_plural(new, 'task', 'tasks')} ended with an uncertain result "
                f"({count} so far). Nocheh doesn’t repeat these automatically.")
    if kind == 'workers':
        return f"{_plural(count, 'background worker isn’t', 'background workers aren’t')} connected. Their work waits."
    if kind == 'spool':
        return f"{_plural(count, 'incoming message', 'incoming messages')} couldn’t be saved."
    if kind == 'sends':
        return f"{_plural(count, 'send to a chat app', 'sends to chat apps')} failed in the last day."
    if kind == 'telegram':
        reason = TELEGRAM_REASONS.get(problem.get('reason'), 'the connection failed')
        return f"Telegram stopped working at {_moment(problem['at'], zone)}: {reason}."
    if kind == 'whatsapp':
        reason = WHATSAPP_REASONS.get(problem.get('reason'), 'the connection failed')
        return f"WhatsApp stopped working at {_moment(problem['at'], zone)}: {reason}."
    if kind == 'github':
        return 'GitHub refused Nocheh’s app. Jobs keep the copies they have; connect GitHub again in Connections › GitHub app.'
    if kind == 'reader':
        label, one, many, verb = READERS.get(problem['reader'], (problem['label'], 'file', 'files', 'read'))
        return (f"{label}: {_plural(count, one, many)} couldn’t be {verb} today because {WRITE_FAILURES[problem['failure']]}. "
                f"The originals are kept: Make a new version on a message’s page {'reads' if verb == 'read' else 'transcribes'} one again.")
    if kind == 'notes':
        return (f"Memory labels: telling where notes came from failed {_plural(count, 'time', 'times')} today. Notes written "
                'while it failed show “Source not recorded” or a less exact source, and replies may have seen “source not '
                'available”. The notes themselves are kept.')
    if kind == 'memory_read':
        return (f"Long-term memory: Nocheh couldn’t read memory from your forwards and files, or your memory context, "
                f"{_plural(count, 'time', 'times')} today; replies used the rest of your memory.")
    if kind == 'note_labels':
        return (f"Memory labels: looking up where notes came from failed {_plural(count, 'time', 'times')} today. Recall and "
                'the Notes page showed those notes as “source not available right now” or without their chat, and replies may '
                'have seen them without their chat. The notes and what was recorded about them are kept.')
    if kind == 'forwards_read':
        return (f"Long-term memory: recall couldn’t ask your forwards and files {_plural(count, 'time', 'times')} today; "
                'it answered from the rest of your memory.')
    if kind == 'source_tags':
        return (f"Memory labels: labelling where facts and search results came from failed {_plural(count, 'time', 'times')} "
                'today; those showed “source not available right now”. The messages and what was learned from them are kept.')
    if kind == 'note_refs':
        return (f"Memory labels: note refs couldn’t be kept {_plural(count, 'time', 'times')} today; those notes went out "
                'with their sources named but could not be opened by ref. The notes are kept.')
    if kind == 'machine_cleanup':
        return (f"Machines: Nocheh couldn’t end the programs of {_plural(count, 'stopped job', 'stopped jobs')} in the last 7 days. "
                'They may still run on the machine: see System › Machine log, and end them yourself.')
    if kind == 'disk_low':
        return (f"The disk is {count}% full: {problem['free'] / GIB:.1f} GB of {problem['total'] / GIB:.0f} GB left. "
                'Backups stop when it is too full. Free some space, such as Docker’s old build files, or make the disk bigger.')
    if kind == 'memory_low':
        return (f"Memory is nearly used up: {problem['free'] / GIB:.1f} GB of {problem['total'] / GIB:.1f} GB left, swap "
                'included. Services may be stopped. Give the machine more memory or stop what you don’t need.')
    if kind == 'unreadable_code':
        return (f"The dashboard can’t read {_plural(count, 'file', 'files')} of Nocheh’s own code, so pages that need "
                f"{'it' if count == 1 else 'them'}, such as Usage, and some problem checks fail. Make "
                f"{'it' if count == 1 else 'them'} readable to everyone, then rebuild with ./bin/nocheh up.")
    if kind == 'backup':
        reason = BACKUP_REASONS.get(problem.get('reason'), BACKUP_REASONS['backup_failed'])
        if count == 1:
            return f'The last backup didn’t finish ({reason}). Older backups are kept.'
        return f'Backups stopped: the last {count} didn’t finish ({reason}). Older backups are kept.'
    if kind == 'backup_unreadable':
        return (f"The newest backup left out {_plural(count, 'file or folder', 'files or folders')} that a command made "
                'unreadable in its workspace. See System › Backups.')
    if kind == 'backup_skipped':
        if count == 1:
            return 'Today’s automatic backup was skipped: not enough free disk space.'
        return f'Automatic backups were skipped {count} days in a row: not enough free disk space.'
    if kind == 'offsite':
        reason = OFFSITE_REASONS.get(problem.get('reason'), 'see System › Backups')
        if count == 1:
            return f'The off-site copy of the newest backup failed ({reason}).'
        return f'The last {count} off-site copies failed ({reason}).'
    if kind == 'offsite_skipped':
        if count == 1:
            return 'The off-site copy of the newest backup was skipped: not enough free disk space.'
        return f'The off-site copies of the last {count} backups were skipped: not enough free disk space.'
    parts = []
    if problem['failed']:
        reasons = why(problem)
        parts.append(f"{_plural(problem['failed'], 'model call', 'model calls')} failed today" + (': ' + reasons if reasons else ''))
    if problem['hidden']:
        parts.append(f"{_plural(problem['hidden'], 'text was', 'texts were')} hidden whole because the model refused to check "
                     f"{'it' if problem['hidden'] == 1 else 'them'}")
    return f"{problem['label']} ({problem['model']}): " + '; '.join(parts) + '.'


def due(current, record, now, first=False, seen=None, rows=True):
    """Which problems to report now, each with how much it grew, and the record after reporting them.
    A problem that went away counts from zero when it comes back, but still waits out the quiet hour.
    A down service or worker is reported only when the previous check saw it too, so a restart
    is not news. `seen` is what this check could read (see readable), and `rows` whether it read
    today's model usage: a problem missing only because its source could not be read keeps its count."""
    seen = set(SOURCES.values()) if seen is None else seen
    keys = {problem['key'] for problem in current}
    # Failed and uncertain task counts seen by the previous check that read background work.
    totals = record.get('totals') or {}

    def unread(key):
        kind = key.split(':')[0]
        return not rows if kind == 'model' else kind not in ('application', 'telegram', 'whatsapp') and SOURCES.get(kind) not in seen

    def lowest(key, count):
        # A task being retried leaves the failed count for a moment, so a total drops only when two checks
        # in a row see it lower; otherwise a task that keeps failing would be news again after every retry.
        return max(count, totals.get(key, 0)) if key.startswith(TOTALS) else count

    sent = {}
    for key, value in (record.get('sent') or {}).items():
        if key in keys or unread(key):
            sent[key] = value
        elif key.startswith(TOTALS):
            # A total missing from a check that read background work is zero, such as after its tasks were retried and done.
            sent[key] = {**value, 'count': min(value['count'], lowest(key, 0))}
        elif now - value['at'] < QUIET_SECONDS:
            sent[key] = {**value, 'count': 0}
    before = set(record.get('seen') or [])
    # Note lines waiting to show they last; a held one stays until it is told, works again, or its day is over.
    held = {key: dict(value) for key, value in (record.get('held') or {}).items() if key in keys or unread(key)}
    report = []
    for problem in current:
        previous = sent.get(problem['key'])
        if previous is None and problem['total'] and first:
            sent[problem['key']] = {'count': problem['count'], 'at': 0}
            continue
        if problem['kind'] in STEADY and problem['key'] not in before:
            continue
        if not problem['count'] or previous and problem['count'] < previous['count'] and problem['kind'] not in ROLLING:
            # Cleared history: count growth from what is left.
            left = lowest(problem['key'], problem['count'])
            sent[problem['key']] = {**(previous or {'at': 0}), 'count': min(previous['count'], left) if previous else left}
            continue
        if previous and (problem['count'] <= previous['count'] or now - previous['at'] < QUIET_SECONDS):
            continue
        if problem['kind'] in NOTE_LINES and type(problem.get('ok')) is int:
            hold = held.get(problem['key'])
            if hold is None:
                hold = held[problem['key']] = {'since': now, 'count': problem['count'], 'ok': problem['ok'],
                                               'told': previous['count'] if previous else 0}
            elif problem['count'] > hold['count']:
                # It failed again: wait for a step that works after this failure.
                hold.update(count=problem['count'], ok=problem['ok'])
            elif problem['ok'] > hold['ok']:
                # It worked again before it lasted: these failures are no news, and later ones count from here.
                del held[problem['key']]
                sent[problem['key']] = {**(previous or {'at': 0}), 'count': problem['count']}
                continue
            if now - hold['since'] < HOLD_SECONDS and problem['count'] - hold['told'] < HOLD_FAILURES:
                continue
        report.append((problem, problem['count'] - (previous['count'] if previous and problem['total'] else 0)))
    kept = {'sent': sent, 'seen': sorted(keys), 'held': held}
    kept['totals'] = {problem['key']: problem['count'] for problem in current if problem['total']} if 'work' in seen else totals
    return report, kept


def readable(monitoring):
    """What this check could read, so a problem missing from it counts as cleared only when its source
    was read; 'telegram' and 'whatsapp' mean that app's door is connected now."""
    work = monitoring.get('workflows') or {}
    found = {'application'}
    if isinstance(monitoring.get('services'), list):
        found.add('services')
    if isinstance(monitoring.get('routes'), list):
        found.add('routes')
    if isinstance(work.get('counts'), list) and not work.get('unavailable'):
        found.add('work')
    if isinstance(((monitoring.get('archive') or {}).get('archive') or {}).get('spool_failures'), list):
        found.add('spool')
    if _sends(monitoring) is not None:
        found.add('sends')
    github = monitoring.get('github')
    if isinstance(github, dict) and not github.get('unavailable'):
        found.add('github')
    backups = monitoring.get('backups')
    if isinstance(backups, dict) and not backups.get('unavailable'):
        found.add('backups')
    machines = monitoring.get('machines')
    if isinstance(machines, dict) and not machines.get('unavailable') and type(machines.get('cleanup_failed')) is int:
        found.add('machines')
    room = monitoring.get('resources')
    if isinstance(room, dict) and not room.get('unavailable'):
        found.add('resources')
    code = monitoring.get('unreadable_code')
    if isinstance(code, dict) and type(code.get('count')) is int:
        found.add('code')
    if ((monitoring.get('runtime') or {}).get('status') or {}).get('telegram') == 'connected':
        found.add('telegram')
    if ((monitoring.get('runtime') or {}).get('status') or {}).get('whatsapp') == 'connected':
        found.add('whatsapp')
    if isinstance(monitoring.get('reader_problems'), list):
        found.add('readers')
    if isinstance(monitoring.get('note_problems'), list):
        found.add('notes')
        # The stores' lines only when their counts were read too: an archive that could not be read clears none of them.
        if isinstance((monitoring.get('archive') or {}).get('memory_problems'), list):
            found.add('store_notes')
    return found


def _watch(problem, new):
    """What a notice line remembers about its problem, to tell later when it cleared."""
    watch = {'key': problem['key'], 'kind': problem['kind']}
    if problem['total']:
        watch['base'] = problem['count'] - new
    if problem['kind'] in COUNTED_TODAY:
        watch.update(count=problem['count'], ok=problem.get('ok'))
    return watch


def back(watch, current, seen, before):
    """Whether a problem whose line was marked cleared is back, such as a retried task that failed again.
    A down service or worker counts as back only when the previous check (`before`) saw it too."""
    kind, problem = watch['kind'], current.get(watch['key'])
    if kind in COUNTED_TODAY:
        if not problem or problem['count'] <= watch['count']:
            return False
        watch.update(count=problem['count'], ok=problem.get('ok'))
        return True
    if kind in ('failed', 'uncertain'):
        return SOURCES[kind] in seen and (problem['count'] if problem else 0) > watch['base']
    if kind in STEADY:
        return problem is not None and watch['key'] in before
    # A new Telegram or WhatsApp outage is a problem of its own, with its own notice.
    return problem is not None and kind not in ('telegram', 'whatsapp')


def cleared(watch, current, seen, totals=None):
    """Whether a problem a notice told about has cleared. Background tasks clear when their count is back
    to what it was before the notice, such as after Retry failed; a part's model calls clear once a call
    works after the last failure a check saw; anything else clears when a check that could read it no
    longer finds it. A part's model calls from an earlier day stay as they were."""
    kind, problem = watch['kind'], current.get(watch['key'])
    if kind in COUNTED_TODAY:
        if not problem or type(problem.get('ok')) is not int or type(watch.get('ok')) is not int:
            return False
        if problem['count'] > watch['count']:
            # It failed again since: wait for a call that works after this failure.
            watch.update(count=problem['count'], ok=problem['ok'])
            return False
        return problem['ok'] > watch['ok']
    if SOURCES.get(kind) not in seen:
        return False
    if kind in ('failed', 'uncertain'):
        # As in due(), a drop counts only when the previous check saw it too, so a task being retried is not cleared.
        return max(problem['count'] if problem else 0, (totals or {}).get(watch['key'], 0)) <= watch['base']
    # The incident stays recorded; the app's door connected again is what clears it.
    return kind in ('telegram', 'whatsapp') or problem is None


def _moment(at, zone):
    """An ISO time as a date and minute in the owner's time zone; UTC is named, since it is nobody's own clock."""
    try: moment = datetime.fromisoformat(at.replace('Z', '+00:00'))
    except (AttributeError, ValueError): return str(at)[:16].replace('T', ' ') + ' UTC'
    if moment.tzinfo is None: moment = moment.replace(tzinfo=timezone.utc)
    shown = moment.astimezone(ZoneInfo(zone)).strftime('%Y-%m-%d %H:%M')
    return shown + ' UTC' if zone == 'UTC' else shown


def _when(at, since, zone='UTC'):
    """A time in the notice's words, in the owner's time zone (ADR-0312): the hour on the notice's own day, else with
    the date. UTC is named, since it is nobody's own clock."""
    place = ZoneInfo(zone)
    moment, start = datetime.fromtimestamp(at, place), datetime.fromtimestamp(since, place)
    shown = moment.strftime('%H:%M' if moment.date() == start.date() else '%Y-%m-%d %H:%M')
    return shown + ' UTC' if zone == 'UTC' else shown


def resolution(line, since, zone='UTC'):
    """The short status shown on its own line under a notice line whose problem cleared, or None while it is open."""
    if line.get('done') is None:
        return None
    worked = all(watch['kind'] in COUNTED_TODAY for watch in line['watch'])
    return f"{'Working again since' if worked else 'Fixed at'} {_when(line['done'], since, zone)}"


def follow_up(record, current, seen, now, values, send, zone='UTC'):
    """Marks ✅ the lines of sent notices whose problem cleared, by editing each notice in place, and takes the ✅
    back when the problem returns before a new notice may tell about it. A notice whose lines have all cleared
    loses its buttons, and is followed until its quiet hour is over. An edit that does not go through is tried
    again on the next check. Returns how many notices were edited."""
    found = {problem['key']: problem for problem in current}
    before, totals = set(record.get('seen') or []), record.get('totals') or {}
    followed, edited = [], 0
    for notice in record.get('notices') or []:
        if now - notice['at'] > FOLLOW_SECONDS:
            continue
        # After the quiet hour a problem that returns gets a new notice, so the ✅ stays.
        quiet = now - notice['at'] < QUIET_SECONDS
        for line in notice['lines']:
            if line.get('done') is not None and quiet and any([back(watch, found, seen, before) for watch in line['watch']]):
                line['done'] = None
            elif line.get('done') is None and all([cleared(watch, found, seen, totals) for watch in line['watch']]):
                line['done'] = now
        texts = [line['text'] for line in notice['lines']]
        statuses = [resolution(line, notice['at'], zone) for line in notice['lines']]
        # Each line as the owner sees it: the problem as sent, and under it how it cleared.
        lines = [[text, mark] for text, mark in zip(texts, statuses)]
        done = [mark is not None for mark in statuses]
        if lines != notice.get('shown'):
            body = {'id': notice['id'], 'problems': texts, 'resolved': statuses, 'open': None if all(done) else opening(values),
                    'retry': any(line.get('retry') and line.get('done') is None for line in notice['lines']), 'edit': True}
            try:
                outcome = send(body).get('state')
            except Exception:
                outcome = 'unavailable'
            if outcome == 'not_found':
                continue  # Sent before notices kept their message, or not sent at all: nothing to edit.
            if outcome == 'done':
                notice['shown'] = lines
                edited += 1
        # Until the quiet hour is over, a problem that returns gets no new notice, so its ✅ may need taking back.
        if not all(done) or lines != notice.get('shown') or quiet:
            followed.append(notice)
    record['notices'] = followed[-MAX_FOLLOWED:]
    return edited


def _read(state):
    try:
        return json.loads((Path(state) / RECORD).read_text())
    except (OSError, ValueError):
        return None


def _write(state, record):
    path = Path(state) / RECORD
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as file:
        json.dump(record, file)
    os.replace(file.name, path)


def opening(values):
    """Where the notice's Open button goes: the mini app's Problems page when the mini app is set up,
    else System › Health at the dashboard address from Settings, or this computer's own."""
    from tools.operations.installation import mini_app
    if mini_app.enabled(values):
        return {'kind': 'web_app', 'url': values['NOCHEH_MINI_APP_URL'].rstrip('/') + '/?page=problems'}
    address = values.get('NOCHEH_DASHBOARD_URL') or 'http://127.0.0.1:' + os.environ.get('NOCHEH_DASHBOARD_PORT', '8783')
    return {'kind': 'url', 'url': address.rstrip('/') + '/#system'}


def check(state, monitoring=None, usage_rows=None, send=None, now=None, enabled=None, values=None):
    """Report new or worse problems to the owner. Returns what was reported and how it went."""
    from tools.operations.installation.configuration import load
    now = now if now is not None else datetime.now(timezone.utc).timestamp()
    today = datetime.fromtimestamp(now, timezone.utc).strftime('%Y-%m-%d')
    if values is None:
        values = load(state)
    if enabled is None:
        enabled = values.get('TELEGRAM_PROBLEM_NOTICES', 'false') == 'true'
    if monitoring is None:
        from tools.operations.provider.monitoring import status
        monitoring = status(state)
    record = _read(state) or {}
    # Totals are recorded without a message the first time they can be read.
    first = not record.get('baseline')
    if isinstance((monitoring.get('workflows') or {}).get('counts'), list):
        record['baseline'] = True
    rows = usage_rows is not None or isinstance(monitoring.get('model_problems'), list)
    if usage_rows is None:
        usage_rows = monitoring.get('model_problems') if rows else []
    current, seen = problems(monitoring, usage_rows, today), readable(monitoring)
    report, kept = due(current, record, now, first, seen, rows)
    sent = kept['sent']
    result = {'reported': len(report), 'state': 'nothing_new'}
    if send is None:
        from tools.operations.archive.archive import API
        send = lambda body: API().call('/v1/runtime/owner-notice', body, timeout=60)
    # The owner's time zone, asked once and only when a notice shows a time (ADR-0312).
    zone = None
    if enabled and (record.get('notices') or report):
        from tools.operations.installation.owner_zone import owner_zone
        zone = owner_zone(state)
    if enabled:
        result['edited'] = follow_up(record, current, seen, now, values, send, zone or 'UTC')
    if report and enabled:
        lines = [text(problem, new, zone or 'UTC') for problem, new in report][:MAX_LINES]
        # Each line and the problems it tells about; the last line may stand for the rest.
        groups = [[item] for item in report[:MAX_LINES]]
        if len(report) > MAX_LINES:
            lines[-1] = f'…and {len(report) - MAX_LINES + 1} more. See System › Health.'
            groups[-1] = report[MAX_LINES - 1:]
        sequence = record.get('sequence', 0)
        notice = hashlib.sha256(json.dumps([sequence, lines]).encode()).hexdigest()
        try:
            retry = any(problem['kind'] == 'failed' and problem['retryable'] for problem, _ in report)
            outcome = send({'id': notice, 'problems': lines, 'open': opening(values), 'retry': retry}).get('state')
        except Exception:
            outcome = 'unavailable'
        result['state'] = outcome
        # Telegram not connected, or Nocheh not answering: the same problems are tried on the next check.
        # An unclear send is never repeated.
        if outcome not in ('done', 'ambiguous'):
            _write(state, {**record, **kept})
            return result
        record['sequence'] = sequence + 1
        if outcome == 'done':
            record['notices'] = [*(record.get('notices') or []), {'id': notice, 'at': now, 'shown': [[line, None] for line in lines], 'lines': [
                {'text': line, 'retry': any(problem['kind'] == 'failed' and problem['retryable'] for problem, _ in group),
                 'watch': [_watch(problem, new) for problem, new in group]} for line, group in zip(lines, groups)]}][-MAX_FOLLOWED:]
    elif report:
        result['state'] = 'turned_off'
    for problem, _ in report:
        sent[problem['key']] = {'count': problem['count'], 'at': now}
        kept['held'].pop(problem['key'], None)
    _write(state, {**record, **kept})
    return result
