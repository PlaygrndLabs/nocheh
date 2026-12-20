"""Read a project's real group messages again with different amounts of chat before each one (ADR-0438), and compare.

Runs on the install itself, as the owner. For each message auto update read in the project between two times, oldest
first, it asks the install for a trial read with each chat window (POST /v1/tasks/reads/trial): the same question a read
builds, with that much chat, answered by the same reader, and nothing kept or applied. The board is the board as it is
now, so a change the board already shows may come back as no change. With --variant, a module's own reader answers the
question of the widest window too, in the same pass: it has configure(spec, model, effort) and answer(question) ->
{"changes": [...], "usage": {...}}, and gets the questions oldest first.

The report holds the messages' words, so it stays in an ignored directory on the install; what is printed here holds
counts and times only.

    python3 -m tools.acceptance.task_read_replay --project <id> --since 2031-03-10T00:00:00Z --until 2031-03-11T00:00:00Z \\
        --window 1:0:6 --window 24:30 --window 168:30
"""
import argparse
import importlib
import json
import statistics
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode

from tools.paths import ROOT


def window(text):
    """A chat window as HOURS[:LEAST[:MOST]]."""
    parts = text.split(':')
    if not 1 <= len(parts) <= 3 or not all(part.isdigit() for part in parts):
        raise argparse.ArgumentTypeError('a window is HOURS[:LEAST[:MOST]]')
    hours, least, most = int(parts[0]), int(parts[1]) if len(parts) > 1 else 0, int(parts[2]) if len(parts) > 2 else None
    return {'name': text, 'hours': hours, 'least': least, **({'most': most} if most is not None else {})}


def moment(text):
    """A time as ISO 8601, as the route takes it."""
    try:
        return datetime.fromisoformat(text.replace('Z', '+00:00')).isoformat()
    except ValueError as error:
        raise argparse.ArgumentTypeError('a time is ISO 8601') from error


def shown(question, changes):
    """The changes as a person reads them: each task by its title, each field set to its value, and whether the reader
    was sure. The reason is left out: it is worded anew each time."""
    titles = {task['id']: task['title'] for task in question.get('tasks', ())}
    titles.update({task['id']: task['title'] for task in question.get('other_tasks', ())})
    names = {person['id']: person['name'] for person in question.get('people', ())}
    result = []
    for change in changes:
        fields = {field: change.get(field) for field in change.get('set', ())}
        if 'waits_on' in fields:
            fields['waits_on'] = sorted(names.get(person, person) for person in fields['waits_on'] or ())
        result.append({'task': titles.get(change['task'], change['task']), **({'item': change['item']} if change.get('item') else {}),
                       'set': fields, 'sure': change['sure']})
    return sorted(result, key=lambda entry: json.dumps(entry, ensure_ascii=False, sort_keys=True))


def tokens(usage):
    """The input tokens a call took, by either name a provider gives them."""
    usage = usage or {}
    for name in ('input_tokens', 'prompt_tokens'):
        if isinstance(usage.get(name), int):
            return usage[name]
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--project', required=True, help="The project's id.")
    parser.add_argument('--since', required=True, type=moment)
    parser.add_argument('--until', required=True, type=moment)
    parser.add_argument('--limit', type=int, default=60, help='At most this many messages, the oldest first.')
    parser.add_argument('--window', action='append', type=window, help='Chat window HOURS[:LEAST[:MOST]]; repeat for each.')
    parser.add_argument('--variant', help="A module with configure(spec, model, effort) and answer(question), e.g. tools.acceptance.task_session_variant.")
    parser.add_argument('--upstream', type=Path, help="The variant's owner-authorized private provider file; never printed.")
    parser.add_argument('--model', default='claude-haiku-5-5', help="The variant's model.")
    parser.add_argument('--reasoning-effort', default='low', help="The variant's effort.")
    parser.add_argument('--output', type=Path, default=ROOT / 'data/acceptance/results/task-read-replay')
    args = parser.parse_args()
    windows = args.window or [window('1:0:6'), window('24:30'), window('168:30')]
    if not 1 <= args.limit <= 500:
        parser.error('--limit is 1 to 500')
    variant = None
    if args.variant:
        if not args.upstream:
            parser.error('--variant needs --upstream')
        from tools.acceptance.model_rehearsal import read_upstream
        spec = json.loads(read_upstream(args.upstream).read_text())['chat']
        variant = importlib.import_module(args.variant)
        variant.configure(spec, args.model, args.reasoning_effort)
    from tools.operations.archive.archive import API
    api = API()
    events = api.call('/v1/tasks/reads/trial?' + urlencode({'scope': args.project, 'since': args.since, 'until': args.until, 'limit': args.limit}))['events']
    widest = max(windows, key=lambda entry: (entry['hours'], entry['least']))
    args.output.mkdir(parents=True, exist_ok=True, mode=0o700)
    rows = []
    for event in events:
        row = {'event': event['event'], 'at': event['at'], 'reads': {}}
        question = None
        for entry in windows:
            body = {'event': event['event'], **{key: value for key, value in entry.items() if key != 'name'}}
            started = time.monotonic()
            try:
                result = api.call('/v1/tasks/reads/trial', body, timeout=300)
            except (OSError, ValueError) as error:  # A read that fails is counted and the replay goes on.
                row['reads'][entry['name']] = {'error': type(error).__name__, 'seconds': round(time.monotonic() - started, 3)}
                continue
            if result.get('state') != 'trial':
                row['reads'][entry['name']] = {'state': result.get('state'), 'reason': result.get('reason')}
                continue
            if entry is widest:
                question = result['question']
            row.setdefault('message', result['question'].get('message'))
            row['reads'][entry['name']] = {'changes': shown(result['question'], result['changes']), 'chat': result['chat'],
                                           'characters': result['characters'], 'seconds': result['seconds'], 'tokens': tokens(result.get('usage')),
                                           'cost_usd': (result.get('usage') or {}).get('cost_usd')}
        if variant and question is not None:
            started = time.monotonic()
            try:
                answer = variant.answer(question)
                row['reads']['variant'] = {'changes': shown(question, answer.get('changes', [])), 'seconds': round(time.monotonic() - started, 3),
                                           'tokens': tokens(answer.get('usage')), 'cost_usd': (answer.get('usage') or {}).get('cost_usd')}
            except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
                row['reads']['variant'] = {'error': type(error).__name__, 'seconds': round(time.monotonic() - started, 3)}
        rows.append(row)
        print(json.dumps({'event': len(rows), 'of': len(events), **{name: ('error' if 'error' in read else read.get('state') or len(read['changes']))
                                                                   for name, read in row['reads'].items()}}), flush=True)
    names = [entry['name'] for entry in windows] + (['variant'] if variant else [])
    summary = {}
    for name in names:
        reads = [row['reads'][name] for row in rows if 'changes' in row['reads'].get(name, {})]
        seconds = [read['seconds'] for read in reads]
        counted = [read['tokens'] for read in reads if read.get('tokens') is not None]
        cost = [read['cost_usd'] for read in reads if isinstance(read.get('cost_usd'), (int, float))]
        summary[name] = {'answered': len(reads), 'with_changes': sum(bool(read['changes']) for read in reads),
                         'sure_changes': sum(change['sure'] for read in reads for change in read['changes']),
                         'mean_chat_messages': round(statistics.mean(read['chat'] for read in reads), 1) if reads and 'chat' in reads[0] else None,
                         'mean_characters': round(statistics.mean(read['characters'] for read in reads)) if reads and 'characters' in reads[0] else None,
                         'mean_input_tokens': round(statistics.mean(counted)) if counted else None,
                         'median_seconds': statistics.median(seconds) if seconds else None,
                         'cost_usd': round(sum(cost), 4) if cost else None}
    # How often each reading differs from the first window's, by the changes it would make.
    base = names[0]
    for name in names[1:]:
        both = [row for row in rows if 'changes' in row['reads'].get(base, {}) and 'changes' in row['reads'].get(name, {})]
        summary[name]['differs_from_' + base] = sum(row['reads'][base]['changes'] != row['reads'][name]['changes'] for row in both)
    path = args.output / f'task-read-replay-{time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())}.json'
    path.write_text(json.dumps({'project': args.project, 'since': args.since, 'until': args.until, 'windows': windows, 'variant': args.variant,
                                'summary': summary, 'rows': rows}, ensure_ascii=False, indent=2) + '\n')
    path.chmod(0o600)
    print(json.dumps({'messages': len(rows), 'summary': summary, 'saved': str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path)}))


if __name__ == '__main__':
    main()
