"""Auto update's question about one message (ADR-0395), through the native subscription client, with no tools."""
import json
import re
from collections import Counter
from .second_opinion import EMPTY, opening, settle
from .subscription import _call_subscription, embedded, held_to
from .prompts import text

# The answer as a schema, for providers that hold a model to one. Every field is always present and plain, and `set`
# names the fields a change sets, so no field needs to be null.
ANSWER_FORMAT = {"type": "json_schema", "json_schema": {"name": "task_changes", "strict": True, "schema": {
    "type": "object", "properties": {"changes": {"type": "array", "items": {
        "type": "object", "properties": {
            "task": {"type": "string"}, "set": {"type": "array", "items": {"type": "string"}},
            "title": {"type": "string"}, "stage": {"type": "string"}, "priority": {"type": "integer"},
            "waits_on": {"type": "array", "items": {"type": "string"}},
            "blocked_by": {"type": "array", "items": {"type": "string"}}, "due": {"type": "string"},
            "notes": {"type": "string"}, "item": {"type": "string"}, "sure": {"type": "boolean"}, "why": {"type": "string"}},
        "required": ["task", "set", "title", "stage", "priority", "waits_on", "blocked_by", "due", "notes", "item", "sure", "why"],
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
# The instruction each kind of question is asked by.
INSTRUCTIONS = {'read': 'tasks.auto_update', 'workflow': 'tasks.workflow', 'scan': 'tasks.scan', 'look': 'tasks.look', 'code': 'tasks.code'}
# How many seconds one answer may take. A window of a history scan holds up to 40 messages, and nobody waits for it (ADR-0488), nor
# for a look at the tasks it leaves open.
SECONDS = {'read': 90, 'workflow': 90, 'scan': 150, 'look': 150, 'code': 90}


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
    it asks what a push or a change to a pull request does (ADR-0458), in the same answer as a read."""
    from .request_boundary import install
    from .compatibility_patch import install as native_gate
    import httpx
    if not getattr(httpx.Client._send_single_request, '_nocheh_boundary', False):
        install();native_gate()
    question, mode = body.get('question'), body.get('mode', 'read')
    # Every question is measured in characters, as Nocheh measures it.
    if mode not in INSTRUCTIONS or not isinstance(question, dict) or \
            len(json.dumps(question, ensure_ascii=False)) > LIMIT:
        raise ValueError('invalid_task_read_input')
    messages = [{'role': 'system', 'content': text(body.get('prompts'), INSTRUCTIONS[mode])},
                {'role': 'user', 'content': json.dumps(question, ensure_ascii=False)}]
    from .archive_tools import ARCHIVE_CREDENTIAL
    binding = ARCHIVE_CREDENTIAL.set(body.get('archive_credential'))
    try:
        if mode == 'workflow':
            return answered(credentials, model, messages, SECONDS[mode], NOTE_FORMAT, 'note', note_of)[0]
        used, given, look = [], [], mode == 'look'

        def ask():
            changes, usage = answered(credentials, model, messages, SECONDS[mode], LOOK_FORMAT if look else ANSWER_FORMAT, 'changes', changes_of)
            used.append(usage)
            given.append(changes)
            # An answer to a look names each task it was asked about, so one that stands right is there with nothing to set, which is no
            # say on it.
            return [change for change in changes if change['set']] if look else changes
        changes = settle(ask, at_once=mode in ('scan', 'look'), stages=[stage['id'] for stage in question.get('stages') or []], opens=opening(question))
        spent = Counter()
        for usage in used:
            spent.update(usage)
        # The tokens it took go back with the answer, for a trial read to report (ADR-0438).
        return {'changes': changes, 'usage': dict(spent), **({'heard': heard(given)} if look else {})}
    finally:
        ARCHIVE_CREDENTIAL.reset(binding)


def answered(credentials, model, messages, seconds, schema, name, take):
    """One call: what `take` finds in its answer, a {name: ...}, and the numbers of its usage."""
    from .usage import record, response_usage
    base_url = getattr(credentials, 'base_url', '')
    response, failed, usage = None, True, None
    try:
        response = held_to(schema, lambda form: _call_subscription(credentials, model, messages, form, seconds))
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
    return {**EMPTY, 'item': '', 'sure': False, 'why': '', **given, 'set': [field for field in EMPTY if field in change['set'] and field in given]}
