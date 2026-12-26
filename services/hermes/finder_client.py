"""Hermes's side of nocheh-finder (ADR-0517), and the side-by-side run beside the model's secret check.

While the outside model still finds secrets, each text it checked is also sent to the local finder in the background,
after the check has answered, so a reply never waits for it. Only how the two compare is kept, per UTC day: how many
values each found, how many both found, and for a value only one found its length and the kinds of character in it
(digits, Latin, other letters, symbols, spaces). Never a text, a value or where it stood.

NOCHEH_FINDER=off stops the side-by-side run."""
import contextlib
import datetime
import json
import os
import re
import socket
import threading
from pathlib import Path

SOCKET = 'NOCHEH_FINDER_SOCKET'
SECONDS = 120
STATE = Path(os.environ.get('NOCHEH_FINDER_STATE', '/workspace/data/local/hermes/finder/side-by-side.json'))
# A day's record is kept this many days.
DAYS = 60
# Checks waiting for the finder at most; one more is counted as skipped, not queued.
WAITING = 4
SHAPES = (('digits', r'[0-9۰-۹٠-٩]'), ('latin', r'[A-Za-z]'), ('letters', r'[^\W\d_A-Za-z]'),
          ('symbols', r'[^\w\s]|_'), ('spaces', r'\s'))


class FinderUnavailable(Exception):
    pass


def path():
    return os.environ.get(SOCKET, '/run/finder/finder.sock')


def find(texts):
    """The secret spans the finder found in each text: a list of (start, end) lists, one per text."""
    from services.finder.server import HEAD
    try:
        with socket.socket(socket.AF_UNIX) as connection:
            connection.settimeout(SECONDS)
            connection.connect(path())
            connection.sendall(json.dumps({'texts': texts}).encode() + b'\n')
            answer = json.loads(connection.makefile('rb').readline(HEAD))
    except (OSError, ValueError) as error:
        raise FinderUnavailable(type(error).__name__) from None
    spans = answer.get('spans') if isinstance(answer, dict) else None
    if not isinstance(spans, list) or len(spans) != len(texts):
        raise FinderUnavailable(answer.get('error', 'invalid_answer') if isinstance(answer, dict) else 'invalid_answer')
    return spans, answer.get('ms')


def shape(value):
    """Length and the kinds of character in value, as one short code such as `12:digits+latin`: never the value."""
    kinds = [name for name, rule in SHAPES if re.search(rule, value)]
    return f'{len(value)}:{"+".join(kinds) or "none"}'


def compared(model_values, local_values):
    """How two finders' values compare. A value counts as found by both when one holds the other, as a model may
    give a key with its label or the finder a code without its dash."""
    model_values, local_values = list(dict.fromkeys(model_values)), list(dict.fromkeys(local_values))

    def matches(value, others):
        return any(value in other or other in value for other in others)
    model_only = [value for value in model_values if not matches(value, local_values)]
    local_only = [value for value in local_values if not matches(value, model_values)]
    return {'model': len(model_values), 'local': len(local_values), 'both': len(model_values) - len(model_only),
            'model_only': len(model_only), 'local_only': len(local_only),
            'model_only_shapes': [shape(value) for value in model_only], 'local_only_shapes': [shape(value) for value in local_only]}


def mode():
    """off: the finder reads nothing; shadow: it reads beside the outside model's secret check and only counts; on: it is
    the secret check, and no outside model reads a text to check it."""
    value = os.environ.get('NOCHEH_FINDER', 'shadow')
    return value if value in ('off', 'shadow', 'on') else 'shadow'


def literals(text, separator):
    """The secret check's answer from the local finder: each secret it finds in the parts of text, once, in order."""
    parts = text.split(separator)
    spans, _ = find(parts)
    found = []
    for part, places in zip(parts, spans):
        for start, end in places:
            value = part[start:end]
            if value and value not in found: found.append(value)
    return found


class SideBySide:
    def __init__(self, state=STATE, finder=find, today=None):
        self.state, self.finder = state, finder
        self.today = today or (lambda: datetime.datetime.now(datetime.UTC).date().isoformat())
        self.lock, self.waiting = threading.Lock(), threading.BoundedSemaphore(WAITING)

    def submit(self, parts, model_values):
        """Compare in the background; a full queue is counted, never waited for."""
        if mode() != 'shadow':
            return None
        if not self.waiting.acquire(blocking=False):
            return self.record({'skipped': 1})
        thread = threading.Thread(target=self._run, args=(parts, model_values), daemon=True)
        thread.start()
        return thread

    def _run(self, parts, model_values):
        try:
            self.run(parts, model_values)
        finally:
            self.waiting.release()

    def run(self, parts, model_values):
        parts = [part for part in parts if part]
        try:
            spans, ms = self.finder(parts) if parts else ([], 0)
        except FinderUnavailable:
            return self.record({'unavailable': 1})
        local = [part[start:end] for part, found in zip(parts, spans) for start, end in found]
        result = compared(model_values, local)
        return self.record({'checks': 1, 'texts': len(parts), 'characters': sum(map(len, parts)), 'ms': ms or 0,
                            **{key: value for key, value in result.items() if not key.endswith('_shapes')}},
                           {key: result[key] for key in ('model_only_shapes', 'local_only_shapes')}, ms or 0)

    def record(self, counts, shapes=None, ms=0):
        """Add to today's counts. A record that can't be written never fails the check it is about."""
        with self.lock, contextlib.suppress(Exception):
            try:
                days = json.loads(self.state.read_text())
            except (OSError, ValueError):
                days = {}
            day = days.setdefault(self.today(), {})
            for key, value in counts.items():
                day[key] = day.get(key, 0) + value
            day['ms_max'] = max(day.get('ms_max', 0), ms)
            for key, found in (shapes or {}).items():
                tally = day.setdefault(key, {})
                for item in found:
                    tally[item] = tally.get(item, 0) + 1
            for old in sorted(days)[:-DAYS]:
                del days[old]
            self.state.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.state.with_suffix('.tmp')
            temporary.write_text(json.dumps(days, sort_keys=True))
            temporary.replace(self.state)
            return day
        return None


SIDE_BY_SIDE = SideBySide()
