"""Auto update's question about one message (ADR-0395), through the native subscription client, with no tools."""
import json
import re
from collections import Counter
from .second_opinion import EMPTY, again, common, opening, settle, together
from .subscription import _call_subscription, embedded, held_to
from .task_words import TITLE_FORMAT, WORDS_FORMAT, Talk, spare
from .prompts import text

# The answer as a schema, for providers that hold a model to one. Every field is always present and plain, and `set`
# names the fields a change sets, so no field needs to be null. `words` are copied out of the messages (ADR-0530).
ANSWER_FORMAT = {"type": "json_schema", "json_schema": {"name": "task_changes", "strict": True, "schema": {
    "type": "object", "properties": {"changes": {"type": "array", "items": {
        "type": "object", "properties": {
            "task": {"type": "string"}, "set": {"type": "array", "items": {"type": "string"}},
            "words": {"type": "array", "items": {"type": "string"}}, "stage": {"type": "string"}, "priority": {"type": "integer"},
            "waits_on": {"type": "array", "items": {"type": "string"}},
            "blocked_by": {"type": "array", "items": {"type": "string"}}, "due": {"type": "string"},
            "item": {"type": "string"}, "sure": {"type": "boolean"}, "why": {"type": "string"}},
        "required": ["task", "set", "words", "stage", "priority", "waits_on", "blocked_by", "due", "item", "sure", "why"],
        "additionalProperties": False}}},
    "required": ["changes"], "additionalProperties": False}}}
# The answer to a look at open tasks (ADR-0498): for each of them first what the messages tell of its work, then the change that
# follows from it, which sets its stage and who it waits on and nothing else.
LOOK_FORMAT = {"type": "json_schema", "json_schema": {"name": "task_looks", "strict": True, "schema": {
    "type": "object", "properties": {"changes": {"type": "array", "items": {
        "type": "object", "properties": {
            "task": {"type": "string"}, "told": {"type": "string"}, "set": {"type": "array", "items": {"type": "string"}},
            "stage": {"type": "string"}, "waits_on": {"type": "array", "items": {"type": "string"}},
            "item": {"type": "string"}, "sure": {"type": "boolean"}, "why": {"type": "string"}},
        "required": ["task", "told", "set", "stage", "waits_on", "item", "sure", "why"],
        "additionalProperties": False}}},
    "required": ["changes"], "additionalProperties": False}}}
# A read's question holds the chat before its message (ADR-0438): at most this many characters, as JSON with its words
# unescaped, which keeps the request well under the provider gateway's size limit.
LIMIT = 200000
# A workflow note (ADR-0413), learned from a group's own messages: its sentences, each with how it stands beside what the owner
# wrote on how the project works (ADR-0459). What adds to that is kept, and, apart from it, what the team changed since.
STANDS = ('adds', 'repeats', 'differs', 'changed', 'over')
NOTE_FORMAT = {"type": "json_schema", "json_schema": {"name": "task_workflow", "strict": True, "schema": {
    "type": "object", "properties": {"note": {"type": "array", "items": {
        "type": "object", "properties": {"says": {"type": "string"}, "stands": {"type": "string", "enum": list(STANDS)}},
        "required": ["says", "stands"], "additionalProperties": False}}},
    "required": ["note"], "additionalProperties": False}}}
NOTE_LIMIT = 2000
# The instruction each kind of question is asked by. The one for a title is made of what the answers to another copied.
INSTRUCTIONS = {'read': 'tasks.auto_update', 'workflow': 'tasks.workflow', 'scan': 'tasks.scan', 'look': 'tasks.look', 'code': 'tasks.code', 'words': 'tasks.words',
                'title': 'tasks.title'}
# How many seconds one answer may take. A window of a history scan holds up to 40 messages, and nobody waits for it (ADR-0488), nor
# for a look at the tasks it leaves open. A title is made of a few sentences.
SECONDS = {'read': 90, 'workflow': 90, 'scan': 150, 'look': 150, 'code': 90, 'words': 60, 'title': 30}
# How much a model thinks before it answers: 'low', but for the short questions whose answer is what the team reads.
EFFORTS = {'words': 'medium', 'title': 'medium'}


def answer_of(content, name):
    """The {name: ...} a model answered. One held to no schema may put it in a Markdown code fence or a sentence."""
    try:
        return json.loads(content)
    except ValueError:
        return embedded(content, name)


def read_tasks(credentials, model, body):
    """Ask what one group message changes in its project's tasks. Nocheh checks the answer and writes the changes;
    this only asks, and counts each call under its own usage part. An answer that changes something is asked for again: a
    change is sure when two answers make it (ADR-0467). With "mode": "workflow" it asks instead for a short note on how
    the group works, from its own messages (ADR-0413); Nocheh keeps the note and gives it to each read.
    With "mode": "scan" it asks what a window of a group's past messages, together, shows of the task list (ADR-0414), for
    five answers at the same time, and a change is sure when most of them make it (ADR-0476). With "mode": "look" it asks in
    the same way what became of some open tasks, by the talk around and after their last news (ADR-0498). With "mode": "code"
    it asks what a push or a change to a pull request does (ADR-0458), in the same answer as a read.
    What a task says is copied out of the messages, and a call of its own makes the title of those words (ADR-0530), so only
    that one is told the language the owner wants titles in. With "mode": "words" a task from before that is given both, as the
    one change of the answer, when most of five answers find the same work in its chat; it holds no title when none will do."""
    from .request_boundary import install
    from .compatibility_patch import install as native_gate
    import httpx
    if not getattr(httpx.Client._send_single_request, '_nocheh_boundary', False):
        install();native_gate()
    question, mode = body.get('question'), body.get('mode', 'read')
    # Every question is measured in characters, as Nocheh measures it.
    if mode not in INSTRUCTIONS or mode == 'title' or not isinstance(question, dict) or \
            len(json.dumps(question, ensure_ascii=False)) > LIMIT:
        raise ValueError('invalid_task_read_input')
    used = []

    def ask(kind, data):
        found, usage = answered(credentials, model, kind, [{'role': 'system', 'content': text(body.get('prompts'), INSTRUCTIONS[kind])},
                                                           {'role': 'user', 'content': json.dumps(data, ensure_ascii=False)}])
        used.append(usage)
        return found
    from .archive_tools import ARCHIVE_CREDENTIAL
    binding = ARCHIVE_CREDENTIAL.set(body.get('archive_credential'))
    try:
        if mode == 'workflow':
            return ask(mode, question)
        changes, answers = what_changes(question, mode, ask)
        spent = Counter()
        for usage in used:
            spent.update(usage)
        # The tokens it took go back with the answer, for a trial read to report (ADR-0438).
        return {'changes': changes, 'usage': dict(spent), **({'heard': heard(answers)} if mode == 'look' else {})}
    finally:
        ARCHIVE_CREDENTIAL.reset(binding)


def what_changes(question, mode, ask):
    """What one question changes, each new task with its title, and what every answer to it says. `ask(kind, data)` is one call by the
    instruction of that kind, and gives what its answer holds. The evaluation with a real model asks by these same steps."""
    answers, look, talk = [], mode == 'look', Talk(question)
    shown = {name: value for name, value in question.items() if name != 'title_language'}

    def answer():
        changes = ask(mode, shown)
        answers.append(changes)
        # An answer to a look names each task it was asked about, so one that stands right is there with nothing to set, which is no
        # say on it.
        return [change for change in changes if change['set']] if look else [talk.copied(change) for change in changes]

    def words():
        change = talk.copied(whole({'task': 'new', 'set': ['words'], 'words': ask(mode, shown), 'sure': True}))
        return [change] if change['words'] else []
    if mode == 'words':
        changes = common(together(words))
    else:
        changes = settle(answer, at_once=mode in ('scan', 'look'), stages=[stage['id'] for stage in question.get('stages') or []], opens=opening(question))
    if not look:
        # Where no title will do, new work goes by the team's own words, and a task from before keeps the title it has.
        changes = talk.titled(changes, lambda kind, data: again(lambda: ask(kind, data)), None if mode == 'words' else spare)
    return changes, answers


def form_of(kind):
    """The schema that an answer of this kind is held to, the name of what it holds, and what takes that out of it."""
    return {'look': (LOOK_FORMAT, 'changes', changes_of), 'workflow': (NOTE_FORMAT, 'note', note_of), 'words': (WORDS_FORMAT, 'words', words_of),
            'title': (TITLE_FORMAT, 'title', title_of)}.get(kind, (ANSWER_FORMAT, 'changes', changes_of))


def answered(credentials, model, kind, messages):
    """One call: what its answer holds, and the numbers of its usage."""
    from .usage import record, response_usage
    base_url, (schema, name, take) = getattr(credentials, 'base_url', ''), form_of(kind)
    response, failed, usage = None, True, None
    try:
        response = held_to(schema, lambda form: _call_subscription(credentials, model, messages, form, SECONDS[kind], EFFORTS.get(kind, 'low')))
        usage = response_usage(response, model, base_url)
        found = take(answer_of(response.choices[0].message.content, name))
        failed = False
        return found, {name: value for name, value in usage.items() if isinstance(value, (int, float))}
    finally:
        # Nocheh's usage tracker: the provider's reported tokens, priced by Hermes. It never fails the read.
        record('task_updates', usage or (response_usage(response, model, base_url) if response is not None else {'calls': 1}), model, failed,
               reason=None if not failed else 'bad_answer' if response is not None else 'provider_error')


def note_of(result):
    """A note as Nocheh keeps it: the sentences that add to what the owner wrote, and those that say what the team changed since."""
    sentences = result.get('note') if isinstance(result, dict) and set(result) == {'note'} else None
    if not isinstance(sentences, list) or not all(isinstance(one, dict) and set(one) == {'says', 'stands'} and isinstance(one['says'], str)
                                                  and one['stands'] in STANDS for one in sentences):
        raise ValueError('task_workflow_contract_rejected')
    note = {part: ' '.join(one['says'].strip() for one in sentences if one['stands'] == stands).strip() for part, stands in (('note', 'adds'), ('changed', 'changed'))}
    if any(len(words) > NOTE_LIMIT for words in note.values()):
        raise ValueError('task_workflow_contract_rejected')
    return note


def changes_of(result):
    """The changes an answer holds, each with all its fields. Nocheh checks each in full; here only what comparing two answers needs."""
    if not isinstance(result, dict) or set(result) != {'changes'} or not isinstance(result['changes'], list) or not all(
            isinstance(change, dict) and isinstance(change.get('task'), str) and isinstance(change.get('set'), list) for change in result['changes']):
        raise ValueError('task_read_contract_rejected')
    return [whole(change) for change in result['changes']]


def words_of(result):
    """The words copied for a task that had none."""
    words = result.get('words') if isinstance(result, dict) and set(result) == {'words'} else None
    if not isinstance(words, list) or not all(isinstance(copy, str) for copy in words):
        raise ValueError('task_words_contract_rejected')
    return words


def title_of(result):
    """A title, with the steps it was made by. A model held to no schema may leave those out, which says nothing against it."""
    title = result.get('title') if isinstance(result, dict) and set(result) == {'title'} else None
    title = {'language': '', 'unnamed': [], 'line': '', **({'text': title} if isinstance(title, str) else title if isinstance(title, dict) else {})}
    if not all(isinstance(title.get(part), str) for part in ('language', 'line', 'text')) or not isinstance(title['unnamed'], list) or not all(isinstance(word, str) for word in title['unnamed']):
        raise ValueError('task_title_contract_rejected')
    return {part: title[part] for part in ('language', 'unnamed', 'line', 'text')}


def heard(answers):
    """What each answer to a look says of each task, without its words, for Nocheh's log (ADR-0500): the stage it sets, whether it
    changes who the task waits on, whether it is sure, the message it goes by, and the messages it names as what was told."""
    return [{change['task']: {**({'stage': change['stage']} if 'stage' in change['set'] else {}), **({'waits': True} if 'waits_on' in change['set'] else {}),
                              'sure': change['sure'] is True, 'item': change['item'], 'told': re.findall(r'\bm[1-9]\d{0,2}\b', str(change.get('told') or ''))}
             for change in answer} for answer in answers]


def whole(change):
    """A change with each field it leaves out, or gives as null, empty, as the answer's schema has it: a model held to no schema
    writes only what it has to say (ADR-0487). A name in "set" that no field stands behind goes."""
    given = {name: value for name, value in change.items() if value is not None}
    words = given.get('words', [])
    return {**EMPTY, 'item': '', 'sure': False, 'why': '', **given, 'words': [copy for copy in ([words] if isinstance(words, str) else words) if isinstance(copy, str)],
            'set': [field for field in EMPTY if field in change['set'] and field in given]}
