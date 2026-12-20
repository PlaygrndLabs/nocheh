"""The day-long tracking session (task_session_eval) as a variant of the reader replay: it answers each replayed
question as one more turn of its group's conversation for that day.

The replay hands each stored message's production question, oldest message first, with its topic's chat before it
("chat", each {"at", "from", "person", "text" or "checklist", "edited"}). A group's first question of a day opens its
session: the board as the question shows it, and the last messages before the day as read before. Each later question
adds, as new messages of one turn, the day's messages the session has not seen yet and then the message itself; only
the changes the session names for that message are returned, as the other variants return theirs. Older messages are
looked up in the question's own chat. Nothing is applied: the board each turn sees is the one the question shows.

    configure(upstream_chat_spec, model, effort='low')   # once, before the first question
    answer(question) -> {"changes": [...], "usage": {...}}
"""
import json
import time
from tools.acceptance import task_session_eval as session_eval

READ_BEFORE = session_eval.READ_BEFORE
_state = {'provider': None, 'model': None, 'sessions': {}}


def configure(spec, model, effort='low', timeout=180):
    """`spec` is the private provider file's chat entry: {"url", "key"}. It is kept in memory only."""
    _state['provider'] = session_eval.Provider(spec['url'], spec['key'], effort, timeout)
    _state['model'] = model
    _state['sessions'] = {}


def _day(at):
    return session_eval.day_of(at)


def _key(entry):
    return json.dumps([entry.get('at'), entry.get('from'), entry.get('text') or entry.get('checklist')], ensure_ascii=False, sort_keys=True)


def _brief(entry, number):
    return {'id': 'm' + str(number), **{key: entry[key] for key in ('at', 'from', 'person', 'text', 'checklist', 'edited', 'reaction') if entry.get(key)}}


def answer(question):
    if _state['provider'] is None:
        raise RuntimeError('task_session_variant_not_configured')
    message, chat = question['message'], list(question.get('chat') or [])
    day = _day(message['at'])
    place = (question.get('group'), question.get('topic'), day)
    held = _state['sessions'].get(place)
    usage = session_eval.Usage()
    if held is None:
        board = {key: value for key, value in question.items() if key not in ('chat', 'earlier', 'replies_to', 'about', 'message')}
        before = [entry for entry in chat if _day(entry['at']) < day]
        session = session_eval.Session(_state['provider'], _state['model'], usage, session_eval.TOOLS)
        held = {'session': session, 'seen': {}, 'count': 0, 'older': before}
        read_before = []
        for entry in before[-READ_BEFORE:]:
            held['count'] += 1
            held['seen'][_key(entry)] = 'm' + str(held['count'])
            read_before.append(_brief(entry, held['count']))
        session.start(board, read_before)
        _state['sessions'][place] = held
    session = held['session']
    session.usage = usage
    new = []
    for entry in chat:
        if _day(entry['at']) == day and _key(entry) not in held['seen']:
            held['count'] += 1
            held['seen'][_key(entry)] = 'm' + str(held['count'])
            new.append(_brief(entry, held['count']))
    held['count'] += 1
    own = 'm' + str(held['count'])
    held['seen'][_key(message)] = own
    shown = _brief(message, held['count'])
    if question.get('replies_to'):
        shown['replies_to'] = question['replies_to']
    if question.get('about'):
        shown['about'] = question['about']
    new.append(shown)

    def story(task_id):
        task = next((task for task in question.get('tasks', []) if task.get('id') == task_id), None)
        return {'error': 'task_not_found'} if task is None else {**task, 'history': task.get('history', [])}
    lookup = session_eval.chat_lookup(held['older'], story)

    try:
        changes = session.turn(new, None, lookup, time.time())
    except session_eval.CallFailed as error:
        return {'error': error.code, 'changes': [], 'usage': usage.summary()}
    except ValueError:
        return {'error': 'contract_rejected', 'changes': [], 'usage': usage.summary()}
    mine = [{key: value for key, value in change.items() if key != 'message'} for change in changes
            if change.get('message') == own or len(new) == 1 and not change.get('message')]
    return {'changes': mine, 'usage': {**usage.summary(), 'session_chars': session.size(), 'turn_messages': len(new)}}
