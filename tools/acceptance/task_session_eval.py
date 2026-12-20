"""Check a task tracker that follows each group in one conversation per day, as a Hermes session would, against auto
update's one-shot reader (ADR-0395), with a real model.

The session tracker gets the board once as its day starts, then each batch of new messages as one more turn of the same
conversation, and may look things up with two read-only tools: a task's own story, and the group's older messages. It
answers each turn with the reader's own JSON changes, each naming the message that shows it, under the reader's own
rules (tasks.auto_update), so the two differ only in what they see and how. Only synthetic text is sent here; a real
day is read only on the owner's machine, from a file that never enters Git.

Two kinds of input:
- the reader's cases (task_read_eval.CASES): each becomes a short session, its earlier messages already read in the day's
  first turn and its message the next turn, scored as the reader is scored;
- day files (--day, JSON): a board as a day starts, the group's older messages, and the day's messages in order, each
  with the changes a correct tracker makes ("expect"; a message without it changes nothing). Each tracker reads the whole
  day, and the changes it is sure of are made on the board as it goes, as storage makes them.

    python3 -m tools.acceptance.task_session_eval --upstream <private provider file> --model claude-haiku-5-5 \\
        --tracker session --tracker read:6 --cases --day tools/acceptance/task_days/<name>.json

A tracker is `session` or `read:K`, today's reader with K earlier messages (`read:day` for every earlier message of
the day, `read:all` for the group's older messages too). Results go to an ignored directory. Cost is counted at Anthropic's prices from the tokens
the provider reports; the session's cost is also modelled with the prompt cache Hermes uses (five-minute marks at the
end of each request), as the provider's OpenAI-compatible route may report none.
"""
import argparse
import calendar
import copy
import json
import re
import statistics
import time
import urllib.error
import urllib.request
from pathlib import Path
from tools.acceptance.model_rehearsal import read_upstream
from tools.acceptance import task_read_eval as reader
from tools.paths import ROOT
from services.hermes.prompts import DEFAULTS
from services.hermes.task_reads import ANSWER_FORMAT, answer_format

RULES = DEFAULTS['tasks.auto_update']
# What a session adds to the reader's rules: how its conversation goes and what it may look up. Nothing here says how
# to read a message; the rules after it do.
SESSION = (
    "You keep a team's task list current from its group chat through one day, the way a careful teammate who reads every "
    'message as it comes would. This conversation is that day\'s tracking session for one group. Its first message gives the '
    "project's board as the day starts: today's date, the stages, priorities and people, the tasks, each with its notes when "
    'it has any, "other_tasks" by title alone, "workflow" when there is a note on how this team works, and "read_before", '
    'messages you read before this session started. Each later message brings what happened since your last answer: "new", '
    'the group\'s new messages in the order they came, each with an id such as "m12", its time, who sent it, and its words, '
    'or the reaction or edit it is; and "your_last_answer", what of your last answer was made on the board, with the id of '
    'each task you added. Read each new message with everything before it in this conversation, and say what it changes in '
    'the task list by the rules below. In the rules, "the new message" is each new message in turn, and the messages '
    'before it ("chat" or "earlier" there) are everything before it in this conversation; "reply_to" names the message it answers, "on" the message a reaction is '
    'on and "edits" the message an edit changes. When reading a message rightly depends on something this conversation '
    "does not show, look it up: task_story gives one task's notes and the messages and changes in its history, and "
    "chat_history gives the group's older messages, by words or before a time. Look up only what you need. Answer each turn "
    'with ONLY the JSON the rules give, where each change also names "message": the id of the new message that shows it; '
    'at most 5 changes for each message, or for a to-do list one per item.\n\nThe rules:\n')
INSTRUCTIONS = SESSION + RULES
# The reader's question holds the chat before its message, each with its time (ADR-0438), or, before that, a few earlier
# messages; questions built here follow the rules in use.
CHAT = '"chat"' in RULES
# A session's day turns at 04:00, as a Hermes daily session's does; it opens with the last messages before its day.
DAY_START_HOUR = 4
READ_BEFORE = 20
TOOLS = [
    {'type': 'function', 'function': {'name': 'task_story', 'description': "One task's notes, and its history: each change, "
     'when, by whom and why, with the words of the message that made it.', 'parameters': {
         'type': 'object', 'properties': {'task': {'type': 'string', 'description': 'A task id, such as "t3".'}},
         'required': ['task'], 'additionalProperties': False}}},
    {'type': 'function', 'function': {'name': 'chat_history', 'description': "The group's older messages, oldest first: the "
     'ones before a message id or time, or the ones whose words contain all the given words, in any letter case. At most 30.',
     'parameters': {'type': 'object', 'properties': {
         'before': {'type': 'string', 'description': 'A message id or a time (YYYY-MM-DD HH:MM); empty for the newest.'},
         'words': {'type': 'string', 'description': 'Words the messages must contain; empty for any.'},
         'limit': {'type': 'integer', 'minimum': 1, 'maximum': 30}},
         'required': ['before', 'words', 'limit'], 'additionalProperties': False}}},
]
FIELDS = reader.FIELDS
# USD per million tokens (Anthropic's list prices): input, output; a cached read costs 0.1 of input and a five-minute
# cache write 1.25. Haiku 5.5 costs five times as much on a prompt past 100,000 tokens.
PRICES = {'claude-haiku-5-5': (0.10, 0.50), 'claude-sonnet-5-5': (2.00, 10.00), 'claude-opus-5-5': (4.00, 20.00)}
LONG_PROMPT = {'claude-haiku-5-5': (100000, 5.0)}
CACHE_SECONDS = 300
TOOL_ROUNDS = 4
# The session's answer under the reader's own strict schema, each change also naming its message; asked for where the
# reader asks for its own (Anthropic).
SESSION_FORMAT = copy.deepcopy(ANSWER_FORMAT)
SESSION_FORMAT['json_schema']['name'] = 'task_session_changes'
SESSION_FORMAT['json_schema']['schema']['properties']['changes']['items']['properties']['message'] = {'type': 'string'}
SESSION_FORMAT['json_schema']['schema']['properties']['changes']['items']['required'].append('message')
BATCH_GAP = 60
BATCH_MOST = 10


def price(model, prompt, output, read=0, write=0):
    """What one call costs, in USD: `prompt` input tokens sent uncached, `read` read from the cache, `write` written to it."""
    base_in, base_out = PRICES.get(model, PRICES['claude-sonnet-5-5'])
    edge, factor = LONG_PROMPT.get(model, (None, 1))
    if edge is not None and prompt + read + write > edge:
        base_in, base_out = base_in * factor, base_out * factor
    return (prompt * base_in + read * base_in * 0.1 + write * base_in * 1.25 + output * base_out) / 1e6


class Provider:
    """One owner-authorized OpenAI-compatible provider. Each call returns the assistant's message, the usage the provider
    reported and the seconds it took; it never retries."""

    def __init__(self, url, key, effort, timeout):
        self.url, self.key, self.effort, self.timeout = url.rstrip('/'), key, effort, timeout
        self.fallbacks = 0

    def call(self, model, messages, tools=None, answer_now=False):
        """With `answer_now`, the tools stay declared (the conversation holds their calls) but none may be called."""
        body = {'model': model, 'messages': messages}
        if tools:
            body['tools'] = tools
            if answer_now:
                body['tool_choice'] = 'none'
        if schema := answer_format(self.url, SESSION_FORMAT if tools else ANSWER_FORMAT):
            body['response_format'] = schema
        try:
            return self.send(body)
        except CallFailed as error:
            # A provider that refuses the schema or tool_choice beside tools is asked again without them, and counted.
            if error.code != 'http_400' or not ({'tool_choice', 'response_format'} & set(body)):
                raise
            self.fallbacks += 1
            return self.send({key: value for key, value in body.items() if key not in ('tool_choice', 'response_format')})

    def send(self, body):
        if self.effort != 'omit':
            body['reasoning_effort'] = self.effort
        request = urllib.request.Request(self.url + '/chat/completions', data=json.dumps(body, ensure_ascii=False).encode(),
                                         headers={'Authorization': 'Bearer ' + self.key, 'Content-Type': 'application/json',
                                                  'User-Agent': 'nocheh-task-session-eval/1'})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        start = time.monotonic()
        try:
            with opener.open(request, timeout=self.timeout) as response:
                payload = json.loads(response.read())
            message = payload['choices'][0]['message']
        except urllib.error.HTTPError as error:
            raise CallFailed('http_' + str(error.code), time.monotonic() - start) from None
        except (OSError, ValueError, KeyError, IndexError, TypeError) as error:
            raise CallFailed(type(error).__name__, time.monotonic() - start) from None
        return message, payload.get('usage') or {}, time.monotonic() - start


class CallFailed(Exception):
    def __init__(self, code, seconds):
        super().__init__(code)
        self.code, self.seconds = code, round(seconds, 3)


def answer_of(text):
    """The JSON changes a final answer holds, checked as storage checks them; raises ValueError otherwise."""
    if not isinstance(text, str):
        raise ValueError
    start, end = text.find('{'), text.rfind('}')
    value = json.loads(text[start:end + 1]) if 0 <= start < end else None
    if not isinstance(value, dict) or set(value) != {'changes'} or not isinstance(value['changes'], list):
        raise ValueError
    changes = []
    for change in value['changes']:
        if not isinstance(change, dict) or not isinstance(change.get('task'), str) or not isinstance(change.get('sure'), bool) \
                or not isinstance(change.get('set'), list) or any(field not in FIELDS for field in change['set']) \
                or not isinstance(change.get('due', ''), str):
            raise ValueError
        changes.append({'title': '', 'stage': '', 'priority': 0, 'waits_on': [], 'blocked_by': [], 'due': '', 'notes': '', 'item': '',
                        'why': '', 'message': '', **change})
    return changes


class Usage:
    """Every call a tracker made: tokens as reported, seconds, and the request's size, to model the prompt cache by."""

    def __init__(self):
        self.calls = []

    def add(self, model, usage, seconds, sizes, clock, cached):
        details = usage.get('prompt_tokens_details') or {}
        self.calls.append({'model': model, 'prompt': int(usage.get('prompt_tokens') or 0), 'output': int(usage.get('completion_tokens') or 0),
                           'reported_read': int(details.get('cached_tokens') or usage.get('cache_read_input_tokens') or 0),
                           'seconds': round(seconds, 3), 'sizes': sizes, 'clock': clock, 'cached': cached})

    def cost(self):
        """USD as reported (cache reads only when the provider reported them) and as modelled with Hermes's cache marks."""
        reported = modelled = 0.0
        written = []  # (clock, prefix sizes) of earlier requests, each a list of cumulative message sizes
        for call in self.calls:
            prompt, output, read = call['prompt'], call['output'], min(call['reported_read'], call['prompt'])
            reported += price(call['model'], prompt - read, output, read=read)
            if not call['cached']:
                modelled += price(call['model'], prompt, output)
                continue
            sizes = call['sizes']
            total = sizes[-1][0] if sizes else 1
            # The longest start this request shares with one written in the last five minutes is read; the rest is written.
            shared = 0
            for clock, earlier in written:
                if call['clock'] - clock > CACHE_SECONDS:
                    continue
                same = 0
                for mine, theirs in zip(sizes, earlier):
                    if mine != theirs:
                        break
                    same = mine[0]
                shared = max(shared, same)
            share = shared / total if total else 0
            modelled += price(call['model'], 0, output, read=round(prompt * share), write=prompt - round(prompt * share))
            written.append((call['clock'], sizes))
        return round(reported, 6), round(modelled, 6)

    def summary(self):
        reported, modelled = self.cost()
        return {'calls': len(self.calls), 'prompt_tokens': sum(call['prompt'] for call in self.calls),
                'output_tokens': sum(call['output'] for call in self.calls), 'largest_prompt': max([call['prompt'] for call in self.calls] or [0]),
                'seconds': round(sum(call['seconds'] for call in self.calls), 3), 'usd_reported': reported, 'usd_modelled': modelled}


def prefix_sizes(messages):
    """Each message's end in characters of a stable rendering, with a digest of everything up to it, so two requests'
    shared start can be found."""
    import hashlib
    sizes, total, running = [], 0, hashlib.sha256()
    for message in messages:
        text = json.dumps(message, ensure_ascii=False, sort_keys=True)
        total += len(text)
        running.update(text.encode())
        sizes.append((total, running.copy().hexdigest()[:16]))
    return sizes


class Session:
    """One group's tracking conversation for one day."""

    def __init__(self, provider, model, usage, tools):
        self.provider, self.model, self.usage, self.tools = provider, model, usage, tools
        self.messages = [{'role': 'system', 'content': INSTRUCTIONS}]
        self.looked_up = []

    def start(self, board_view, read_before, answered=True):
        """The day's first turn: the board and what was read before. With `answered`, it is closed with an empty answer,
        as the board already holds what those messages changed."""
        self.messages.append({'role': 'user', 'content': json.dumps({**board_view, 'read_before': read_before}, ensure_ascii=False)})
        if answered:
            self.messages.append({'role': 'assistant', 'content': '{"changes":[]}'})

    def turn(self, new, last_answer, lookup, clock):
        """One turn: the new messages, and what was made of the last answer. Tools are answered by `lookup(name, args)`.
        Returns the changes, or raises CallFailed or ValueError (a broken answer)."""
        body = {'new': new, **({'your_last_answer': last_answer} if last_answer else {})}
        self.messages.append({'role': 'user', 'content': json.dumps(body, ensure_ascii=False)})
        # After TOOL_ROUNDS rounds of lookups the session must answer; a lookup asked for even then is refused once.
        for round_ in range(TOOL_ROUNDS + 2):
            sizes = prefix_sizes(self.messages)
            try:
                message, usage, seconds = self.provider.call(self.model, self.messages, self.tools, answer_now=round_ >= TOOL_ROUNDS)
            except CallFailed as error:
                self.usage.add(self.model, {}, error.seconds, sizes, clock, True)
                raise
            self.usage.add(self.model, usage, seconds, sizes, clock, True)
            clock += seconds
            calls = message.get('tool_calls') or []
            kept = {'role': 'assistant', 'content': message.get('content') or (None if calls else '')}
            if calls:
                kept['tool_calls'] = [{'id': call['id'], 'type': 'function', 'function': {'name': call['function']['name'],
                                       'arguments': call['function'].get('arguments') or '{}'}} for call in calls]
            self.messages.append(kept)
            if not calls:
                return answer_of(message.get('content'))
            for call in calls:
                name = call['function']['name']
                try:
                    args = json.loads(call['function'].get('arguments') or '{}')
                    result = {'error': 'no_more_lookups', 'say': 'Answer now with the JSON, from what you have.'} if round_ >= TOOL_ROUNDS else \
                        lookup(name, args) if name in ('task_story', 'chat_history') and isinstance(args, dict) else {'error': 'unknown_tool'}
                except ValueError:
                    result = {'error': 'invalid_arguments'}
                self.looked_up.append(name)
                self.messages.append({'role': 'tool', 'tool_call_id': call['id'], 'content': json.dumps(result, ensure_ascii=False)})
        raise ValueError('no_answer')

    def size(self):
        return sum(len(json.dumps(message, ensure_ascii=False)) for message in self.messages)


# -- The reader's own cases, as short sessions ------------------------------------------------------------------------

def case_session(body):
    """A case's question as a session: the board and the earlier messages in the first turn, the message as the next.
    Returns (board view, read before, new messages)."""
    view = {key: value for key, value in body.items() if key not in ('earlier', 'chat', 'replies_to', 'about', 'message', 'suggested')}
    if body.get('suggested'):
        view['suggested'] = body['suggested']
    read_before, number = [], 0
    def keep(entry):
        nonlocal number
        number += 1
        read_before.append({'id': 'e' + str(number), **entry})
        return 'e' + str(number)
    for entry in body.get('earlier', []):
        keep(entry)
    older = []
    if body.get('chat'):
        # As a day's session holds it: the day's chat and the last messages before the day; older ones by lookup.
        day = day_of(body['message']['at'])
        before = [entry for entry in body['chat'] if day_of(entry['at']) < day]
        older = before[:-READ_BEFORE] if len(before) > READ_BEFORE else []
        for entry in body['chat'][len(older):]:
            keep(entry)
    message = {'id': 'm1', **body['message']}
    if body.get('replies_to'):
        message['reply_to'] = [keep(entry) for entry in body['replies_to']][-1]
    if body.get('about'):
        message['on'] = [keep(entry) for entry in body['about']][-1]
    return view, read_before, [message], older


def day_of(at):
    """The day a message's time belongs to, for a session whose day turns at DAY_START_HOUR."""
    moment = calendar.timegm(time.strptime(at[:16], '%Y-%m-%d %H:%M')) - DAY_START_HOUR * 3600
    return time.strftime('%Y-%m-%d', time.gmtime(moment))


def chat_lookup(older, task_story):
    """The session's tools over what it does not hold: `older` messages, oldest first, each with "at" (and "id" when it
    has one), and `task_story(task id)`."""
    def lookup(name, args):
        if name == 'task_story':
            return task_story(str(args.get('task', '')))
        found = list(older)
        before, words, limit = str(args.get('before') or ''), str(args.get('words') or '').casefold().split(), args.get('limit')
        if before:
            ids = [entry.get('id') for entry in found]
            found = found[:ids.index(before)] if before in ids else [entry for entry in found if entry['at'] < before]
        if words:
            found = [entry for entry in found if all(word in json.dumps(entry, ensure_ascii=False).casefold() for word in words)]
        return {'messages': found[-max(1, min(limit if isinstance(limit, int) else 20, 30)):]}
    return lookup


def run_case(provider, model, name, body, expected):
    usage, session = Usage(), None
    session = Session(provider, model, usage, TOOLS)
    view, read_before, new, older = case_session(body)
    session.start(view, read_before)
    def story(task_id):
        task = next((task for task in body['tasks'] if task['id'] == task_id), None)
        return {'error': 'task_not_found'} if task is None else {'notes': task.get('notes', ''), 'history': task.get('history', [])}
    lookup = chat_lookup(older, story)
    try:
        changes = session.turn(new, None, lookup, 0.0)
        result = {'changes': changes}
    except CallFailed as error:
        result = {'error': error.code}
    except ValueError:
        result = {'error': 'contract_rejected'}
    return {'case': name, **reader.score(expected, result, body), 'changes': result.get('changes', []), 'looked_up': session.looked_up,
            **usage.summary()}


# -- A day of a group, read by each tracker ---------------------------------------------------------------------------

def brief(message, limit=300):
    """A message as a question shows it: when (with the chat, ADR-0438), who sent it, and its words, reaction or list."""
    kept = {key: message[key] for key in (('at',) if CHAT else ()) + ('from', 'person') if message.get(key)}
    if message.get('checklist') and CHAT:
        kept['checklist'] = {'title': message['checklist'].get('title', ''), 'items': [
            {'text': item['text'], 'done': bool(item.get('done'))} for item in message['checklist'].get('items', [])]}
    if message.get('text'):
        kept['text'] = reader_cut(message['text'], limit)
    if message.get('reaction'):
        kept['reaction'] = message['reaction']
    if message.get('edits'):
        kept['edited'] = True
    return kept


def reader_cut(text, limit):
    text = ' '.join(str(text).split())
    return text if len(text) <= limit else text[:limit - 1] + '…'


class Board:
    """A project's tasks through a day, changed as storage changes them from a tracker's sure changes."""

    def __init__(self, day):
        self.day = day
        self.tasks = {task['id']: {'state': 'open', 'notes': '', 'priority': 0, 'waits_on': [], 'blocked_by': [], 'due': '', 'history': [],
                                   **copy.deepcopy(task)} for task in day['tasks']}
        self.lists = {}  # list message id -> {item text folded: task id}
        self.stages = {stage['id']: stage for stage in day['stages']}
        self.people = {person['id'] for person in day['people']}

    def fold(self, text):
        return ' '.join(str(text).casefold().split())

    def view(self, space=None):
        """The board as a question shows it: stages, priorities, people, today, its tasks in full and the note."""
        tasks = []
        for task in self.tasks.values():
            tasks.append({key: task[key] for key in ('id', 'title', 'stage', 'priority', 'waits_on', 'blocked_by')}
                         | ({'due': task['due']} if task['due'] else {}) | ({'notes': task['notes']} if task['notes'] else {})
                         | ({'here': True} if task.get('here') else {'place': task['place']} if task.get('place') else {}))
        day = self.day
        return {'project': day['project'], 'group': day['group'], **({'topic': day['topic']} if day.get('topic') else {}),
                **({'workflow': day['workflow']} if day.get('workflow') else {}), 'stages': day['stages'], 'priorities': day['priorities'],
                'people': day['people'], 'today': day['today'], 'tasks': tasks}

    def checklist(self, message):
        """A list message as a tracker reads it: each item with the task it stands for, or an id to add its task by."""
        known = self.lists.setdefault(message.get('list_of') or message['id'], {})
        items, fresh = [], {}
        for spot, entry in enumerate(message['checklist']['items']):
            task = known.get(self.fold(entry['text'])) or next((task['id'] for task in self.tasks.values() if self.fold(task['title']) == self.fold(entry['text'])), None)
            shown = {key: entry[key] for key in ('text', 'done', 'now', 'done_by') if key in entry}
            if task:
                shown['task'] = task
            else:
                fresh['n' + str(len(fresh) + 1)] = entry['text']
                shown['new'] = 'n' + str(len(fresh))
            items.append(shown)
        return {**{key: value for key, value in message['checklist'].items() if key != 'items'}, 'items': items}, fresh

    def snapshot(self):
        """Each task's fields as they stand, and the messages that changed it, to score a message by what it left."""
        return {task_id: {**{key: copy.deepcopy(task[key]) for key in ('title', 'stage', 'priority', 'waits_on', 'blocked_by', 'due')},
                          'by': [entry.get('message_id') for entry in task['history']]} for task_id, task in self.tasks.items()}

    def story(self, task):
        found = self.tasks.get(task)
        if not found:
            return {'error': 'task_not_found'}
        return {'id': task, 'title': found['title'], 'stage': found['stage'], 'waits_on': found['waits_on'], 'notes': found['notes'],
                'history': found['history'][-20:]}

    def apply(self, changes, message, fresh=None):
        """The sure changes, as storage makes them (TaskReadRepository.apply): up to 5 from a message, or one per list item,
        at most 2 new tasks outside a list. Returns what was made and what was left out, as a session's next turn says."""
        made, left = [], []
        added = 0
        fresh = fresh or {}
        for change in changes[:30 if fresh else 5]:
            task_id = change['task']
            if not change['sure']:
                left.append({'task': task_id, 'why': change.get('why', ''), 'left_out': 'not_sure'})
                continue
            item = fresh.get(task_id) or (fresh.get(change.get('item')) if change.get('item') else None)
            if task_id in fresh:
                task_id = 'new'
            if task_id != 'new' and task_id not in self.tasks:
                continue
            fields = {}
            names = list(change['set'])
            if task_id == 'new':
                # A new task has nothing to keep: each field the change filled describes it (ADR-0435); a list item's
                # task keeps the item's words as its title.
                names += [field for field in FIELDS if field not in names and (field != 'title' or not item)
                          and (change.get(field).strip() if isinstance(change.get(field), str) else change.get(field))]
            for field in names:
                value = change.get(field)
                if field == 'stage' and value not in self.stages or field == 'priority' and value not in range(5) \
                        or field == 'waits_on' and any(person not in self.people for person in value) \
                        or field == 'blocked_by' and any(other not in self.tasks for other in value) \
                        or field == 'due' and not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value or ''):
                    fields = None
                    break
                fields[field] = value
            if fields is None:
                continue
            if task_id == 'new':
                title = item or fields.get('title')
                if not title or not item and added >= 2:
                    left.append({'task': 'new', 'title': title or '', 'left_out': 'too_many_new_tasks'})
                    continue
                added += not item
                task_id = 't' + str(1 + max([int(key[1:]) for key in self.tasks if key[1:].isdigit()] or [0]))
                self.tasks[task_id] = {'id': task_id, 'title': title, 'stage': fields.get('stage') or next(iter(self.stages)), 'priority': 0, 'waits_on': [],
                                       'blocked_by': [], 'due': '', 'notes': '', 'history': [], 'here': True, 'state': 'open'}
                if item:
                    self.lists.setdefault(message.get('list_of') or message['id'], {})[self.fold(item)] = task_id
                created = True
            else:
                created = False
                if change.get('item') and change['item'] in fresh:
                    self.lists.setdefault(message.get('list_of') or message['id'], {})[self.fold(fresh[change['item']])] = task_id
            task = self.tasks[task_id]
            fields = {**fields, 'title': task['title']} if created else {field: value for field, value in fields.items() if task.get(field) != value}
            task.update(fields)
            if created or fields:
                task['history'].append({'at': message['at'], 'by': message.get('from', ''), 'set': fields, 'why': change.get('why', ''),
                                        'message_id': message['id'], 'message': brief(message, 200)})
                made.append({'message': message['id'], 'task': task_id, 'title': task['title'], **({'created': True} if created else {}), 'set': sorted(fields)})
        return made, left


def batches(messages, gap=BATCH_GAP, most=BATCH_MOST):
    """The day's messages as a session's turns: those that came within `gap` seconds of the one before, up to `most`."""
    turns, last = [], None
    for message in messages:
        moment = clock_of(message['at'])
        if turns and last is not None and moment - last <= gap and len(turns[-1]) < most:
            turns[-1].append(message)
        else:
            turns.append([message])
        last = moment
    return turns


def clock_of(at):
    return time.mktime(time.strptime(at, '%Y-%m-%d %H:%M'))


def shown(message, board):
    """A day message as a session turn shows it, and the fresh list items it holds."""
    kept = {'id': message['id'], 'at': message['at'], **{key: message[key] for key in ('from', 'person', 'text', 'reaction', 'on', 'reply_to', 'edits')
                                                          if message.get(key)}}
    fresh = {}
    if message.get('checklist'):
        kept['checklist'], fresh = board.checklist(message)
    return kept, fresh


def history_lookup(day, board, before_ids):
    older = [{key: message[key] for key in ('id', 'at', 'from', 'text', 'reaction', 'on', 'reply_to') if message.get(key)}
             for message in list(day.get('history', [])) + [message for message in day['messages'] if message['id'] in before_ids]]
    return chat_lookup(older, board.story)


def run_day_session(provider, model, day, carry, gap=BATCH_GAP):
    usage, board = Usage(), Board(day)
    session = Session(provider, model, usage, TOOLS)
    session.start(board.view(), [{key: message[key] for key in ('id', 'at', 'from', 'text', 'reaction', 'on', 'reply_to') if message.get(key)}
                                 for message in day.get('history', [])[-carry:]] if carry else [])
    per_message, last_answer, seen, largest = {}, None, set(), 0
    turns = batches(day['messages'], gap)
    for turn in turns:
        new, fresh = [], {}
        for message in turn:
            kept, items = shown(message, board)
            new.append(kept)
            fresh[message['id']] = items
        clock = clock_of(turn[-1]['at'])
        try:
            changes = session.turn(new, last_answer, history_lookup(day, board, seen), clock)
            error = None
        except CallFailed as failed:
            changes, error = [], failed.code
        except ValueError:
            changes, error = [], 'contract_rejected'
        made, left = [], []
        for message in turn:
            own = [change for change in changes if change.get('message') == message['id'] or len(turn) == 1 and not change.get('message')]
            got = board.apply(own, message, fresh[message['id']])
            made += got[0]
            left += got[1]
            per_message[message['id']] = {'changes': own, 'fresh': fresh[message['id']], 'after': board.snapshot(), 'left_out': len(got[1]),
                                          **({'error': error} if error else {})}
            seen.add(message['id'])
        last_answer = {'made': made, 'left_out': left}
        largest = max(largest, session.size())
    return per_message, board, usage, {'turns': len(turns), 'largest_session_chars': largest, 'lookups': len(session.looked_up),
                                       'transcript': session.messages[1:]}


def run_day_read(provider, model, day, earlier_count):
    """Today's reader over the day: one question per message, with its `earlier_count` earlier messages (None: all of the
    day; 'all': the group's older messages too, as a week of chat holds them)."""
    usage, board, per_message = Usage(), Board(day), {}
    messages = day['messages']
    by_id = {message['id']: message for message in list(day.get('history', [])) + messages}
    for index, message in enumerate(messages):
        before = list(day.get('history', [])) + messages[:index] if earlier_count == 'all' else messages[:index] \
            if earlier_count is None else messages[max(0, index - earlier_count):index]
        fresh = {}
        body = {**board.view(), ('chat' if CHAT else 'earlier'): [brief(entry) for entry in before]}
        if message.get('reply_to') and message['reply_to'] in by_id:
            body['replies_to'] = [brief(by_id[message['reply_to']], 600)]
        if message.get('on') and message['on'] in by_id:
            body['about'] = [brief(by_id[message['on']], 600)]
        if message.get('checklist'):
            listed, fresh = board.checklist(message)
            body['message'] = {**{key: message[key] for key in (('at',) if CHAT else ()) + ('from', 'person') if message.get(key)}, 'checklist': listed}
        else:
            body['message'] = brief(message, 4000)
        result = ask_read(provider, model, body, usage, clock_of(message['at']))
        changes = result.get('changes', [])
        left = board.apply(changes, message, fresh)[1]
        per_message[message['id']] = {'changes': changes, 'fresh': fresh, 'after': board.snapshot(), 'left_out': len(left),
                                      **({'error': result['error']} if 'error' in result else {})}
    return per_message, board, usage, {'turns': len(messages)}


def ask_read(provider, model, body, usage, clock):
    messages = [{'role': 'system', 'content': RULES}, {'role': 'user', 'content': json.dumps(body, ensure_ascii=False)}]
    sizes = prefix_sizes(messages)
    try:
        message, reported, seconds = provider.call(model, messages)
    except CallFailed as error:
        usage.add(model, {}, error.seconds, sizes, clock, False)
        return {'error': error.code}
    usage.add(model, reported, seconds, sizes, clock, False)
    try:
        return {'changes': answer_of(message.get('content'))}
    except (ValueError, TypeError):
        return {'error': 'contract_rejected'}


def score_day(day, per_message, board):
    """Each message by what it left on the board. A wanted field is met when the task holds an allowed value once the
    message is read, whether this message set it or it held already; a want with no field is met when the tracker named
    the task for this message, sure, changing it or not. A wanted "new" is met by a task added at this message. Wrong
    is a change this message made to a task it expects nothing of, a task it added that nobody wanted, and a task left
    in a state its want says never. A wanted task "item:<words>" is the to-do list item with those words; "@label" is the
    task the tracker added where that label was wanted, and a want of a task it never added is missed."""
    bound, rows = {}, []
    fold = board.fold
    for message in day['messages']:
        result = per_message.get(message['id'], {})
        after, fresh = result.get('after') or {}, result.get('fresh') or {}
        by_words = {fold(words): name for name, words in fresh.items()}
        added = [task_id for task_id, task in after.items() if task['by'] and task['by'][0] == message['id']
                 and task_id not in {key for key in (day_task['id'] for day_task in day['tasks'])}]
        changed = {task_id for task_id, task in after.items() if message['id'] in task['by']} - set(added)
        named = {change['task'] for change in result.get('changes', []) if change.get('sure')}
        missed = wrong = 0
        wanted_ids, used_new = set(), set()
        for wanted in message.get('expect', []):
            task = wanted['task']
            if task.startswith('@'):
                task = bound.get(task, task)
            words = task[5:] if task.startswith('item:') else None
            if task == 'new' or words is not None:
                # A task added at this message for it: the one titled with the item's words, or any not yet counted.
                choices = [task_id for task_id in added if task_id not in used_new and (words is None or fold(after[task_id]['title']) == fold(words))]
                task = choices[0] if choices else None
                if task:
                    used_new.add(task)
                    if wanted.get('label'):
                        bound[wanted['label']] = task
            if task:
                wanted_ids.add(task)
            state = after.get(task) if task else None
            ok = state is not None
            for field, allowed in (wanted.get('fields') or {}).items():
                value = state.get(field) if state else None
                if field in ('waits_on', 'blocked_by'):
                    ok = ok and sorted(value or []) == sorted(allowed)
                elif isinstance(allowed, list):
                    ok = ok and value in allowed
                else:
                    ok = ok and value == allowed
            if not wanted.get('fields') and wanted['task'] != 'new' and words is None:
                ok = ok and (task in named or task in changed)
            broken = state is not None and any((tuple(sorted(state.get(field) or [])) if isinstance(state.get(field), list) else state.get(field))
                                               in {tuple(sorted(item)) if isinstance(item, list) else item for item in values}
                                               for field, values in (wanted.get('never') or {}).items())
            if broken:
                wrong += 1
                ok = False
            if not ok and not wanted.get('optional'):
                missed += 1
        wrong += len(changed - wanted_ids) + len([task_id for task_id in added if task_id not in used_new])
        if 'error' in result:
            row = {'pass': False, 'wrong': wrong, 'missed': missed, 'unsure': 0, 'error': result['error']}
        else:
            row = {'pass': not missed and not wrong, 'wrong': wrong, 'missed': missed, 'unsure': result.get('left_out', 0)}
        if message.get('score', True):
            rows.append({'message': message['id'], **row, 'changes': result.get('changes', [])})
    return rows


def summarize(rows, usage_summary, extra=None):
    count = max(1, len(rows))
    return {'messages': len(rows), 'usd_per_message': round(usage_summary.get('usd_modelled', 0) / count, 6),
            'seconds_per_message': round(usage_summary.get('seconds', 0) / count, 3), 'passed': sum(row['pass'] for row in rows), 'wrong_changes': sum(row['wrong'] for row in rows),
            'missed_changes': sum(row['missed'] for row in rows), 'left_out': sum(row['unsure'] for row in rows),
            'errors': sum('error' in row for row in rows), **usage_summary, **(extra or {}),
            'failed': sorted({row.get('case') or row.get('message') for row in rows if not row['pass']})}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--upstream', required=True, type=Path, help='Owner-authorized private provider file; never printed.')
    parser.add_argument('--model', action='append', required=True)
    parser.add_argument('--tracker', action='append', default=None,
                        help='session[:G] (a turn waits for G quiet seconds, 60 by default), or read:K (K earlier messages; read:day; read:all).')
    parser.add_argument('--cases', action='store_true', help="Run the reader's cases as short sessions.")
    parser.add_argument('--day', action='append', type=Path, default=[], help='A day file; repeat for each.')
    parser.add_argument('--carry', type=int, default=20, help="Older messages a day's session starts with.")
    parser.add_argument('--reasoning-effort', default='low')
    parser.add_argument('--repeat', type=int, default=1)
    parser.add_argument('--timeout', type=int, default=180)
    parser.add_argument('--output', type=Path, default=ROOT / 'data/acceptance/results/task-session-eval')
    args = parser.parse_args()
    trackers = args.tracker or ['session']
    if not args.cases and not args.day:
        parser.error('nothing to run: give --cases and/or --day')
    for tracker in trackers:
        if not re.fullmatch(r'session(:\d{1,4})?|read:(day|all|\d{1,3})', tracker):
            parser.error('unknown tracker ' + tracker)
    try:
        spec = json.loads(read_upstream(args.upstream).read_text())['chat']
    except (OSError, ValueError) as error:
        parser.error(str(error) if isinstance(error, ValueError) else 'upstream_file_unreadable')
    provider = Provider(spec['url'], spec['key'], args.reasoning_effort, args.timeout)
    args.output.mkdir(parents=True, exist_ok=True, mode=0o700)
    results = {'synthetic_only': not any(day.is_relative_to(ROOT / 'data') for day in args.day), 'reasoning_effort': args.reasoning_effort, 'runs': []}
    days = [(path.stem, json.loads(path.read_text())) for path in args.day]
    for model in args.model:
        if args.cases and any(tracker.startswith('session') for tracker in trackers):
            usage_rows = []
            rows = []
            for round_ in range(args.repeat):
                for name, body, expected in reader.CASES:
                    if body.get('_mode') == 'scan':
                        continue
                    row = run_case(provider, model, name, body, expected)
                    rows.append({**row, 'round': round_})
                    usage_rows.append(row)
                    print(json.dumps({'model': model, 'tracker': 'session', 'case': name, 'round': round_, 'pass': row['pass'], 'wrong': row['wrong'],
                                      'missed': row['missed'], 'looked_up': row['looked_up'], **({'error': row['error']} if 'error' in row else {})}), flush=True)
            totals = {'calls': sum(row['calls'] for row in usage_rows), 'usd_reported': round(sum(row['usd_reported'] for row in usage_rows), 6),
                      'usd_modelled': round(sum(row['usd_modelled'] for row in usage_rows), 6),
                      'median_seconds': statistics.median([row['seconds'] for row in usage_rows]) if usage_rows else None,
                      'lookups': sum(len(row['looked_up']) for row in usage_rows)}
            run = {'model': model, 'tracker': 'session', 'input': 'cases', 'rows': rows, 'summary': summarize(rows, totals)}
            results['runs'].append(run)
            print(json.dumps({key: value for key, value in run.items() if key != 'rows'}), flush=True)
        for name, day in days:
            for tracker in trackers:
                for round_ in range(args.repeat):
                    if tracker.startswith('session'):
                        gap = int(tracker.split(':')[1]) if ':' in tracker else BATCH_GAP
                        per_message, board, usage, extra = run_day_session(provider, model, day, args.carry, gap)
                    else:
                        count = tracker.split(':')[1]
                        per_message, board, usage, extra = run_day_read(provider, model, day, None if count == 'day' else count if count == 'all' else int(count))
                    rows = score_day(day, per_message, board)
                    run = {'model': model, 'tracker': tracker, 'input': name, 'round': round_, 'rows': rows,
                           'board': {task_id: {key: task[key] for key in ('title', 'stage', 'waits_on', 'due', 'notes')} for task_id, task in board.tasks.items()},
                           'summary': summarize(rows, usage.summary(), extra)}
                    results['runs'].append(run)
                    print(json.dumps({key: value for key, value in run.items() if key not in ('rows', 'board')}
                                     | {'summary': {key: value for key, value in run['summary'].items() if key != 'transcript'}}, ensure_ascii=False), flush=True)
    results['schema_fallbacks'] = provider.fallbacks
    path = args.output / f'task-session-eval-{time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())}.json'
    path.write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'saved': str(path.relative_to(ROOT)) if path.is_relative_to(ROOT) else str(path)}))


if __name__ == '__main__':
    main()
