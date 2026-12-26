"""A change to the task list counts when most answers to the same question make it (ADR-0467)."""
import re
import time
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context

# How many answers a history scan asks for, all at the same time (ADR-0476), also in its looks at open tasks (ADR-0498), and how
# many of them are enough for new work: a window holds much at once, and an answer that finds some of it passes over some more
# (ADR-0479).
AT_ONCE, FOUND = 5, 2
# One that failed within SOON seconds, as when the provider is busy, is asked for once more after PAUSE seconds. Both leave a
# whole call its time within the read's own.
SOON, PAUSE = 20, 5
# What a change can set. Its "words" are the parts of the messages that tell the work, each {'in': message, 'says': words} (ADR-0530):
# two answers seldom take the very same ones, so they agree once both give some.
FIELDS = ('words', 'stage', 'priority', 'waits_on', 'blocked_by', 'due')
EMPTY = {'words': [], 'stage': '', 'priority': 0, 'waits_on': [], 'blocked_by': [], 'due': ''}


def settle(ask, at_once=False, stages=(), opens=lambda change: False):
    """Each call of `ask` gives one answer, a list of changes. The first stands when it sees nothing to change, as most do. One that
    sees something, though it may only guess (ADR-0504), is asked for again, and a third time when the two are not sure of the
    same: what two answers make is sure, and the rest is a guess, which changes nothing. A third is also asked for before a change
    that `opens` finished work again, and none of the three may doubt that one (ADR-0505). With `at_once`, for a question whose
    answer nearly always changes something, AT_ONCE answers are asked for at the same time, and what most of them make is sure
    (ADR-0476), as is new work that FOUND of them add. `stages` are the ids of the project's stages, from the first to the last."""
    if at_once:
        return agreed(together(ask), FOUND, stages)
    first = ask()
    if not seen(first):
        return first
    second = ask()
    if makes(first) == makes(second) and not any(change.get('sure') is True and opens(change) for change in first):
        return first
    return agreed([first, second, ask()], opens=opens)


def opening(question):
    """Tells of a change whether it opens work again that the list in `question` has as finished."""
    ends = {stage['id'] for stage in question.get('stages') or [] if stage['kind'] in ('done', 'cancelled')}
    finished = {task['id'] for task in question.get('tasks') or [] if task.get('stage') in ends} | {
        task['id'] for task in question.get('other_tasks') or [] if task.get('closed')}
    return lambda change: change['task'] in finished and 'stage' in change['set'] and change['stage'] not in ends


def doubted(task, answers, opens):
    """Whether one of the answers sees no need to open the finished `task` again. One that adds new work, which none of the others does,
    sees the same need and puts it in its own way."""
    says = [[change for change in answer if change.get('sure') is True] for answer in answers]
    return not all(any(change['task'] == task and opens(change) for change in mine)
                   or any(change['task'] == 'new' and not any(alike(change, other) for place, theirs in enumerate(says) if place != own for other in theirs) for change in mine)
                   for own, mine in enumerate(says))


def together(ask):
    """AT_ONCE answers, asked for at the same time. One that fails has no say; the question fails when most of them do."""
    with ThreadPoolExecutor(AT_ONCE) as pool:
        # Each is asked in the caller's own context, which holds the pass of its run.
        asked = [pool.submit(copy_context().run, again, ask) for _ in range(AT_ONCE)]
    failed = [one.exception() for one in asked if one.exception()]
    if len(failed) > AT_ONCE // 2:
        raise failed[0]
    return [one.result() for one in asked if not one.exception()]


def again(ask):
    """One answer, asked for a second time when the first try failed soon."""
    began = time.monotonic()
    try:
        return ask()
    except Exception:
        if time.monotonic() - began > SOON:
            raise
    time.sleep(PAUSE)
    return ask()


def listed(change):
    """The item of a to-do list a change names, or ''. A message a scan names is none."""
    item = change.get('item') or ''
    return item if re.fullmatch(r'n\d+', item) else ''


def message(change):
    """The place in its window of the message a scan's change names, and 0 for any other change."""
    named = re.fullmatch(r'm(\d+)', change.get('item') or '')
    return int(named[1]) if named else 0


def work(change):
    """What a change is about: its task. An item of a to-do list with no task yet goes by its own id."""
    return change['task'] == 'new' and listed(change) or change['task']


def fields(change):
    """What a change sets, to compare, with the item it says a listed task stands for. In new work each field it filled
    counts, whether "set" names it or not (ADR-0435)."""
    own = change['task'].startswith('t')
    named = [field for field in FIELDS if field in change['set'] or not own and change.get(field)]
    return {**{field: True if field == 'words' else sorted(change.get(field), key=str) if isinstance(change.get(field), list) else change.get(field) for field in named},
            **({'item': listed(change)} if own and listed(change) else {})}


def seen(answer):
    """The changes in an answer, sure or not, without those that only say a listed task is talked about."""
    return [change for change in answer if fields(change) or not change['task'].startswith('t')]


def makes(answer):
    """What an answer changes, to compare: those it is sure of."""
    return sorted(((work(change), sorted((field, repr(value)) for field, value in fields(change).items())) for change in seen(answer) if change.get('sure') is True), key=repr)


def vocabulary(change):
    """The words of three letters or more in what a change copied."""
    return set(re.findall(r'\w{3,}', ' '.join(said['says'] for said in change.get('words') or []).casefold()))


def shared(one, other):
    """How much of the words that two changes copied they have in common, as a part of the shorter ones."""
    a, b = vocabulary(one), vocabulary(other)
    return len(a & b) / min(len(a), len(b)) if a and b else 0


def overlap(one, other):
    """How much of all the words that two changes copied they have in common."""
    a, b = vocabulary(one), vocabulary(other)
    return len(a & b) / len(a | b) if a and b else 0


def alike(one, other):
    """How much two changes have in common: nothing when they are about other work. New work has no id, so it is the same when
    both name the same message, or their words are half the same."""
    if work(one) != work(other):
        return 0
    same, place = shared(one, other), (one.get('item') or '') == (other.get('item') or '')
    if one['task'] == 'new' and not place and same < .5:
        return 0
    theirs = fields(other)
    return 1 + place + same + sum(theirs.get(field) == value for field, value in fields(one).items())


def common(answers):
    """What most of the answers copied for one piece of work, each of them a list of one change or of none: of those that have half their
    words the same, the change that is most like the others. An empty list when most answers copied something else, or nothing."""
    changes = [change for answer in answers for change in answer]

    def near(change):
        return [other for other in changes if shared(change, other) >= .5]

    def likeness(change):
        return len(near(change)), sum(overlap(change, other) for other in near(change))
    best = max(changes, key=likeness, default=None)
    return [best] if best and len(near(best)) > len(answers) // 2 else []


def joined(changes, groups):
    """Puts each change of one answer with those of `groups` that it is most alike, the closest first, so one more step of a task, or
    one more ask of a message, takes no other's place; and gives back the ones that are like none."""
    rest, free = dict(enumerate(changes)), dict(enumerate(groups))
    pairs = [(alike(group[0], change), index, place) for index, change in rest.items() for place, group in free.items()]
    for near, index, place in sorted(pairs, key=lambda pair: -pair[0]):
        if near and index in rest and place in free:
            free.pop(place).append(rest.pop(index))
    return list(rest.values())


def agreed(answers, found=None, stages=(), opens=lambda change: False):
    """The changes most of the answers make, each field with the value most of them give it; then the others, as guesses. New work
    stands already when `found` answers add it, with two exceptions (ADR-0479). An answer that changes nothing at all says no to
    it. And where a change that stands names one of its messages, most answers took that message for other work, listed or new.
    With `stages`, new work whose answers give it different ones is as far as more than half of them say it is at the least. What
    `opens` finished work again stands only when no answer doubts it."""
    most, groups = len(answers) // 2 + 1, []
    for answer in answers:
        # An answer has one say on each change.
        groups += [[change] for change in joined([change for change in answer if change.get('sure') is True], groups)]
    few = bool(found) and all(makes(answer) for answer in answers)
    told = {change.get('item') for group in groups if len(group) >= most for change in group} - {None, ''}
    sure, guesses = [], []
    for group in groups:
        said, own = [fields(change) for change in group], group[0]['task'].startswith('t')
        enough = len(group) >= most or few and not own and len(group) >= found and told.isdisjoint(change.get('item') for change in group)
        enough = enough and not (any(map(opens, group)) and doubted(group[0]['task'], answers, opens))
        # What a listed task is changed to is what most answers say. Once enough of them make new work, the ones that do settle its fields.
        needed = most if own else len(group) // 2 + 1
        both = [{field for field, value in mine.items() if sum(theirs.get(field) == value for theirs in said) >= needed} for mine in said]
        # The change that holds most of what they agree on, and of those the one whose words are most like the others', gives the words,
        # the reason and the message.
        best = max(range(len(group)), key=lambda index: (len(both[index]), sum(overlap(group[index], other) for other in group)))
        held = {**{field: change[field] for change, names in zip(reversed(group), reversed(both)) for field in names},
                **{field: group[best][field] for field in both[best]}}
        if stages and not own and 'stage' not in held:
            # One without a stage is at the first, where storage puts new work that has none.
            far = sorted(stages.index(change['stage']) if change['stage'] in stages else 0 for change in group)[(len(group) - 1) // 2]
            held |= {'stage': stages[far]} if far else {}
        # Answers that change a listed task and agree on no field of it leave it as it is.
        if enough and (held or not all(said) or not own):
            sure.append({**group[best], **EMPTY, **({'item': ''} if 'item' in said[best] else {}), **held, 'set': [field for field in FIELDS if field in held]})
        else:
            guesses.append({**group[0], 'sure': False})
    # What the first answer guesses stays a guess, unless it is what another answer is sure of. Its own sure changes are the first groups.
    own = sum(change.get('sure') is True for change in answers[0])
    left = joined([change for change in answers[0] if change.get('sure') is not True], [group[:1] for group in groups[own:]])
    # As the messages came: storage makes the changes in this order, and a task ends as the last one leaves it.
    return sorted(sure, key=message) + guesses + left
