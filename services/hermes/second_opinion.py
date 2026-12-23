"""A change to the task list counts when two answers to the same question make it (ADR-0467)."""
import re
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context

FIELDS = ('title', 'stage', 'priority', 'waits_on', 'blocked_by', 'due', 'notes')
# Free words: two answers never put them alike, so they agree once both write the field.
WORDS = ('title', 'notes')
EMPTY = {'title': '', 'stage': '', 'priority': 0, 'waits_on': [], 'blocked_by': [], 'due': '', 'notes': ''}


def settle(ask, at_once=False):
    """Each call of `ask` gives one answer, a list of changes. The first stands when it changes nothing, as most do. One that
    changes something is asked for again, and a third time when the two differ: what two answers make is sure, and the rest is
    a guess, which changes nothing. `at_once` asks for all three at the same time, for a question whose answer nearly always
    changes something: they settle it as they would one after the other, only sooner (ADR-0473)."""
    if at_once:
        with ThreadPoolExecutor(3) as pool:
            # Each is asked in the caller's own context, which holds the pass of its run. A failed one fails the question when it is needed.
            answers = iter([pool.submit(copy_context().run, ask) for _ in range(3)])
            return settle(lambda: next(answers).result())
    first = ask()
    if not makes(first):
        return first
    second = ask()
    return first if makes(first) == makes(second) else agreed([first, second, ask()])


def listed(change):
    """The item of a to-do list a change names, or ''. A message a scan names is none."""
    item = change.get('item') or ''
    return item if re.fullmatch(r'n\d+', item) else ''


def work(change):
    """What a change is about: its task. An item of a to-do list with no task yet goes by its own id."""
    return change['task'] == 'new' and listed(change) or change['task']


def fields(change):
    """What a change sets, to compare, with the item it says a listed task stands for. In new work each field it filled
    counts, whether "set" names it or not (ADR-0435)."""
    own = change['task'].startswith('t')
    named = [field for field in FIELDS if field in change['set'] or not own and change.get(field)]
    return {**{field: True if field in WORDS else sorted(change.get(field), key=str) if isinstance(change.get(field), list) else change.get(field) for field in named},
            **({'item': listed(change)} if own and listed(change) else {})}


def makes(answer):
    """What an answer changes, to compare: its sure changes, without those that only say a listed task is talked about."""
    return sorted(((work(change), sorted((field, repr(value)) for field, value in fields(change).items()))
                   for change in answer if change.get('sure') is True and (fields(change) or not change['task'].startswith('t'))), key=repr)


def alike(one, other):
    """How much two changes have in common: nothing when they are about other work. New work has no id, so it is the same when
    both name the same message, or their titles share half their words."""
    if work(one) != work(other):
        return 0
    a, b = (set(re.findall(r'\w{3,}', (change.get('title') or '').casefold())) for change in (one, other))
    shared, place = len(a & b) / min(len(a), len(b)) if a and b else 0, (one.get('item') or '') == (other.get('item') or '')
    if one['task'] == 'new' and not place and shared < .5:
        return 0
    theirs = fields(other)
    return 1 + place + shared + sum(theirs.get(field) == value for field, value in fields(one).items())


def agreed(answers):
    """The changes two of the answers make, each field with the value two of them give it; then the others, as guesses."""
    groups = []
    for answer in answers:
        # An answer has one say on each change.
        free = list(groups)
        for change in answer:
            if change['sure'] is not True:
                continue
            group = max(free, key=lambda other: alike(other[0], change), default=None)
            if group is not None and alike(group[0], change):
                group.append(change)
                free = [other for other in free if other is not group]
            else:
                groups.append([change])
    sure, guesses = [], []
    for group in groups:
        said = [fields(change) for change in group]
        both = [{field for field, value in mine.items() if sum(theirs.get(field) == value for theirs in said) > 1} for mine in said]
        # The change that holds most of what two say gives the words: its title, its notes, its reason and its message.
        best = max(range(len(group)), key=lambda index: len(both[index]))
        held = {**{field: change[field] for change, names in zip(reversed(group), reversed(both)) for field in names},
                **{field: group[best][field] for field in both[best]}}
        # Two answers that change a listed task and agree on no field of it leave it as it is.
        if len(group) > 1 and (held or not all(said) or not group[0]['task'].startswith('t')):
            sure.append({**group[best], **EMPTY, **({'item': ''} if 'item' in said[best] else {}), **held, 'set': [field for field in FIELDS if field in held]})
        else:
            guesses.append({**group[0], 'sure': False})
    return sure + guesses + [change for change in answers[0] if change['sure'] is not True]
