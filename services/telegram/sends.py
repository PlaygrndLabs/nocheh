"""Send records: one content-free file per Bot API request that left, or that Nocheh held back; "typing…" never leaves one.

Each record says what kind of send it was, to which chat, when, and whether Telegram took it, as codes only:
never text, buttons, callback data, URLs, the token or Telegram's own wording. Storage drains spool/sends
into its chat_sends table for the owner's "Sent to apps" view. A record never decides a send, and writing
one never fails, blocks or slows it.
"""
from __future__ import annotations

import asyncio
import functools
import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from services.durable import canonical, digest, immutable_file

# The dispatch key a request ran under names the kind of send it was.
KINDS = (('telegram:', 'reply'), ('action:', 'approved_send'), ('approval:', 'approval_card'), ('approval-settle:', 'card_update'),
         ('approval-answer:', 'button_answer'), ('refusal:', 'refusal'), ('notice:', 'notice'), ('notice-edit:', 'notice_update'), ('leave:', 'leave'),
         ('topic:', 'topic_name'), ('status:', 'status_message'), ('status-edit:', 'status_message'),
         ('group-notice:', 'group_notice'))
# What kind of message Nocheh sent, kept with each delivered message (ADR-0256): replies and reports are learned, while
# cards, card updates, refusals, notices, reminders and member_read (the owner's answer about a member's private chat,
# step 4b) are not. src/send-classes.ts holds the same list.
SEND_CLASSES = ('reply', 'follow_up', 'private_answer', 'job_report', 'scheduled_run', 'approved_post',
                'card', 'card_update', 'refusal', 'notice', 'reminder', 'member_read')
# A send whose route named no class gets one from the dispatch key it ran under. A leave sends no message, but its key
# still names a class that is never learned, so nothing it ever returns could be learned as Nocheh's words.
DEFAULT_CLASSES = (('telegram:', 'reply'), ('action:', 'approved_post'), ('approval:', 'card'), ('approval-settle:', 'card_update'),
                   ('approval-answer:', 'card_update'), ('refusal:', 'refusal'), ('notice:', 'notice'), ('notice-edit:', 'card_update'),
                   ('control:', 'card'), ('leave:', 'notice'), ('topic:', 'notice'), ('status:', 'notice'), ('status-edit:', 'notice'),
                   ('group-notice:', 'notice'))
# Telegram's description decides a refusal's code, first hit wins; its HTTP status is the fallback.
REJECTIONS = ((('bot was blocked',), 'bot_blocked'), (('user is deactivated',), 'user_deactivated'),
              (('bot was kicked', 'bot is not a member'), 'bot_removed'), (('chat not found',), 'chat_not_found'),
              (('thread not found', 'topic_closed', 'topic closed'), 'topic_not_found'),
              (('message to edit not found', 'message to react not found', 'message_id_invalid', 'message to be replied not found'), 'message_not_found'),
              (('message is not modified',), 'message_not_modified'), (("can't parse entities", "can't find end", 'parse'), 'formatting_rejected'),
              (('query is too old', 'query id is invalid'), 'button_answer_expired'),
              (('reaction_invalid', 'reactions are disabled', 'reaction_empty'), 'reaction_not_allowed'),
              (('not enough rights', 'have no rights', 'need administrator rights', 'chat_write_forbidden'), 'no_permission'),
              (('message is too long',), 'message_too_long'),
              (('button_data_invalid', 'button_url_invalid', 'wrong http url', 'web app'), 'button_rejected'))
STATUSES = {429: 'rate_limited', 401: 'unauthorized', 403: 'forbidden', 409: 'conflict'}
# Telegram's answers to a leave that mean Nocheh is not in the chat any more, so there is nothing left to leave. The leave
# route counts such a leave as done, with any 403, and its record says so.
GONE = ('chat not found', 'not a member', 'user_not_participant', 'channel_private', 'peer_id_invalid', 'was kicked', 'deactivated', 'was deleted')
# Telegram's answers to a topic rename that mean the bot may not manage the group's topics.
# Telegram's answers to an edit that mean the message is not there to edit any more, so a new one is sent.
STATUS_GONE = ('message to edit not found', "message can't be edited", 'message_id_invalid', 'message to delete not found')
NO_TOPIC_RIGHTS = ('not enough rights', 'have no rights', 'need administrator rights', 'chat_admin_required')
HELD = frozenset({'audience_changed', 'cancelled', 'authority_revoked', 'reaction_unbound'})
METHOD = re.compile(r'[A-Za-z][A-Za-z0-9_.]{0,63}')
BIGINT = 2 ** 63


def kind_of(method, dispatch):
    if method == 'setMessageReaction': return 'reaction'
    if dispatch is None or dispatch.startswith('control:'): return 'setup'
    return next((kind for prefix, kind in KINDS if dispatch.startswith(prefix)), 'other')


def class_of(dispatch, declared=None):
    """A send's class: the one its route declared when it is known, else its dispatch key's default, else None."""
    if isinstance(declared, str) and declared in SEND_CLASSES: return declared
    if not isinstance(dispatch, str): return None
    return next((name for prefix, name in DEFAULT_CLASSES if dispatch.startswith(prefix)), None)


def route_class(value, allowed, default):
    """The class a caller asked for when its route sends that kind; otherwise the route's own. A label never costs a send."""
    return value if isinstance(value, str) and value in allowed else default


def _number(value):
    """A positive id that fits Postgres bigint, or None."""
    if isinstance(value, str) and value.isascii() and value.isdigit(): value = int(value)
    return value if type(value) is int and 0 < value < BIGINT else None


def _text(value):
    """A positive id as the record's text (version 2 holds the app's ids as text), or None."""
    number = _number(value)
    return None if number is None else str(number)


def _chat(value):
    """The chat as Telegram names it: a whole number, which is negative for a group or channel, or None."""
    if type(value) is int and not isinstance(value, bool): value = str(value)
    if not isinstance(value, str) or not value.isascii() or not 0 < len(value) <= 20: return None
    digits = value[1:] if value.startswith('-') else value
    return value if digits.isdigit() and not digits.startswith('0') else None


def outcome(status, raw):
    """(state, error_code, message_id) of a Bot API answer, judged as the journal judges it."""
    try:
        body = json.loads(raw)
    except (ValueError, TypeError):
        body = None
    if status >= 500 or 200 <= status < 300 and not isinstance(body, dict):
        return 'uncertain', 'server_error', None
    body = body if isinstance(body, dict) else {}
    if 200 <= status < 300 and body.get('ok') is True:
        result = body.get('result')
        first = result[0] if isinstance(result, list) and result else result
        return 'sent', None, _number(first.get('message_id')) if isinstance(first, dict) else None
    return 'failed', rejection_code(status, body.get('description'), body.get('error_code')), None


def already_left(status, raw):
    """Whether Telegram answered a leave saying Nocheh is not in that chat any more: any 403, or a 400 that names the chat
    as gone, as the leave route reads it."""
    if status == 403: return True
    try:
        description = json.loads(raw).get('description')
    except (ValueError, TypeError, AttributeError):
        return False
    return status == 400 and isinstance(description, str) and any(needle in description.lower() for needle in GONE)


def rejection_code(status, description=None, reported=None):
    text = description.lower() if isinstance(description, str) else ''
    for needles, code in REJECTIONS:
        if any(needle in text for needle in needles): return code
    # A 2xx refusal carries its real status in the body.
    if not 400 <= status < 500 and type(reported) is int: status = reported
    return STATUSES.get(status, 'rejected')


def exception_code(error):
    """A request that raised instead of answering may still have arrived."""
    from telegram.error import TimedOut
    return 'timed_out' if isinstance(error, (TimedOut, TimeoutError)) else 'network_error'


def not_sent_code(held):
    """The code of a send Nocheh's own check held back, from the Held code it raised."""
    code = held.removeprefix('telegram_delivery_').removeprefix('telegram_') if isinstance(held, str) else ''
    return code if code in HELD else 'refused'


def replied_to(parameters):
    """The message a send replies to in its own chat, from its reply parameters, or None."""
    value = parameters.get('reply_parameters')
    if isinstance(value, str):
        try: value = json.loads(value)
        except ValueError: return None
    if not isinstance(value, dict): return _text(parameters.get('reply_to_message_id'))
    chat = value.get('chat_id')
    return _text(value.get('message_id')) if chat is None or _chat(chat) == _chat(parameters.get('chat_id')) else None


def detail_of(method, parameters):
    """A reaction's emoji, or "clear" when it is removed; nothing for any other send."""
    if method != 'setMessageReaction': return None
    reaction = parameters.get('reaction')
    if not reaction: return 'clear'
    first = reaction[0] if isinstance(reaction, list) else None
    emoji = first.get('emoji') if isinstance(first, dict) else None
    return emoji if isinstance(emoji, str) and 0 < len(emoji) <= 16 else None


def quiet(function):
    @functools.wraps(function)
    def wrapper(*args, **kwargs):
        try: return function(*args, **kwargs)
        except Exception: return None
    return wrapper


class Sends:
    """Records a front door's sends under <spool>/sends; every call returns the record written, or None."""

    def __init__(self, root, account, channel='telegram'):
        self.directory, self.channel = Path(root) / 'sends', channel
        self.account = str(account) if account and len(str(account)) <= 64 else None
        self.pending = set()

    @quiet
    def answered(self, method, parameters, dispatch, response, ms=None):
        state, code, message = outcome(*response)
        # A leave that found Nocheh gone did what it was for: a harmless code, not the refusal's own. Another refusal keeps its code.
        if state == 'failed' and kind_of(method, dispatch) == 'leave' and already_left(*response): code = 'already_left'
        return self.note(method, parameters, dispatch, state, response[0], code, message, ms)

    @quiet
    def failed(self, method, parameters, dispatch, error, ms=None):
        return self.note(method, parameters, dispatch, 'uncertain', 0, exception_code(error), ms=ms)

    @quiet
    def refused(self, method, parameters, dispatch, held):
        return self.note(method, parameters, dispatch, 'not_sent', 0, not_sent_code(held))

    @quiet
    def flooded(self, chat, topic, dispatch):
        """A reply the sender's local flood window held back; in General (topic 1) it would carry no topic."""
        topic = _number(topic)
        return self.note('sendMessage', {'chat_id': chat, 'message_thread_id': None if topic == 1 else topic}, dispatch, 'not_sent', 0, 'rate_limited')

    @quiet
    def restarted(self, method, parameters, dispatch):
        """A request a restart cut off before Telegram answered. Recovery runs before the event loop, so it is written at once."""
        record = self.build(method, parameters, dispatch, 'uncertain', 0, 'restart')
        if record: self.write(record)
        return record

    @quiet
    def note(self, method, parameters, dispatch, state, status=0, code=None, message=None, ms=None):
        """Build a record and write it off the event loop."""
        record = self.build(method, parameters, dispatch, state, status, code, message, ms)
        if record: self._submit(record)
        return record

    def build(self, method, parameters, dispatch, state, status=0, code=None, message=None, ms=None):
        """The record, or None when there is nothing to record."""
        # "typing…" fires every few seconds and is never recorded, not even when it fails (owner, 2026-11-12); nor is the
        # live preview that shows instead of it in a private chat (ADR-0343).
        if not isinstance(method, str) or not METHOD.fullmatch(method) or method in ('sendChatAction', 'sendMessageDraft'): return None
        kind, chat = kind_of(method, dispatch), _chat(parameters.get('chat_id'))
        # Version 2: the app's chat, thread and message ids as text (ADR-0252).
        return {'version': 2, 'key': f'send:{self.channel}:{self.account or ""}:{uuid.uuid4().hex}', 'channel': self.channel,
                'account': self.account, 'at': datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
                'kind': kind, 'method': method, 'chat': chat, 'thread': _text(parameters.get('message_thread_id')),
                # An edit or a reaction names the message it changes; a delivered send gets its new id from Telegram; a reply
                # refused because the message it answers is gone names that message (ADR-0319).
                'message_id': _text(parameters.get('message_id')) or _text(message)
                or (replied_to(parameters) if state == 'failed' and code == 'message_not_found' else None),
                'detail': detail_of(method, parameters),
                'state': state, 'status': status if type(status) is int and 0 <= status < 1000 else 0,
                'error_code': None if state == 'sent' else code,
                'reference': dispatch if kind not in ('setup', 'reaction') and isinstance(dispatch, str) and len(dispatch) <= 300 else None,
                'ms': min(86400000, max(0, ms)) if type(ms) is int else None}

    def _submit(self, record):
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return self.write(record)
        task = loop.create_task(asyncio.to_thread(self.write, record))
        self.pending.add(task)
        task.add_done_callback(self.pending.discard)

    def write(self, record):
        try: immutable_file(self.directory, digest(record['key']) + '.json', canonical(record))
        except Exception: pass  # A lost record must never cost the send.

    async def settle(self):
        """Wait for the records already handed off, such as before shutdown."""
        while self.pending: await asyncio.wait(list(self.pending))
