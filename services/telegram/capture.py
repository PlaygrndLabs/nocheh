"""Fsync before PTB sees updates; journal writes before any outbound request but a chat action or working reaction.
Every request that leaves, or that a check holds back, reactions included, also leaves a content-free send record (sends.py); a chat action ("typing…") never does."""
from __future__ import annotations

import asyncio
import base64
import contextvars
import json
import logging
import re
import time
import uuid
from collections import OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from time import perf_counter
from urllib.parse import urlsplit

from services.durable import canonical, digest, immutable_file
from services.off_record import marked, off_record, only_off_record, strings
from services.telegram.credentials import credential_of
from . import settings
from .sends import Sends, class_of

DISPATCH_KEY = contextvars.ContextVar('nocheh_dispatch_key', default=None)
# The kind of message a route sends, and the archived message it answers; both ride in the send's result, never its key.
SEND_CLASS = contextvars.ContextVar('nocheh_send_class', default=None)
SEND_ANSWERS = contextvars.ContextVar('nocheh_send_answers', default=None)
EVENT_ID = re.compile(r'[a-f0-9]{64}')
OUTBOUND_CHECK = contextvars.ContextVar('nocheh_outbound_check', default=None)


def checklist_text(checklist):
    """A Telegram checklist (to-do list) message's words, which it holds in place of text: its title, then one line per
    task, ☑ when done and ☐ when not (ADR-0354). None when the message is not a checklist."""
    if not isinstance(checklist, dict):
        return None
    lines = [checklist['title']] if isinstance(checklist.get('title'), str) and checklist['title'] else []
    for task in checklist.get('tasks') or []:
        if isinstance(task, dict) and isinstance(task.get('text'), str):
            done = bool(task.get('completion_date') or task.get('completed_by_user') or task.get('completed_by_chat'))
            lines.append(('☑ ' if done else '☐ ') + task['text'])
    return '\n'.join(lines) or None


def message_text(message):
    """The words of a message: its text, else its caption, else a checklist's title and tasks. None for a rich message,
    whose words the archive reads from its blocks (ADR-0514)."""
    return message.get('text', message.get('caption')) if 'text' in message or 'caption' in message else checklist_text(message.get('checklist'))


# The message kinds of an update, and the messages one carries inside it, quoted or pinned (src/archive.ts nestedMessages).
MESSAGE_KINDS = ('message', 'edited_message', 'channel_post', 'edited_channel_post')
EDIT_KINDS = ('edited_message', 'edited_channel_post')
# A message itself, in an update, in a button press or in Telegram's answer to a send, not one that another carries.
OWN = (*MESSAGE_KINDS, 'result')
# Telegram's notices about a to-do list or a poll, each with the field that carries the whole list or poll.
NOTICES = {'checklist_tasks_done': 'checklist_message', 'checklist_tasks_added': 'checklist_message',
           'poll_option_added': 'poll_message', 'poll_option_deleted': 'poll_message'}
# Albums marked off the record, and the albums kept, remembered for a while: a caption and the photos of its album can
# come in different polls, in any order.
REMEMBERED_ALBUMS = 500


def message_stub(message):
    """What is kept of a message marked off the record that another message quotes or pins: where it is and its id, no
    words, files or sender."""
    return {key: message[key] for key in ('message_id', 'chat', 'date', 'message_thread_id') if key in message}


def is_carried(key, item):
    """Whether a field of an update, or of Telegram's answer to a send, holds a message that another one carries."""
    return key not in OWN and isinstance(item, dict) and (key == 'external_reply' or 'message_id' in item and 'chat' in item)


def left_out(message, tags, albums=()):
    """Whether a message is off the record: marked itself, a photo of an album that is, or Telegram's notice about a
    to-do list or poll that is, or about an item or option that is."""
    if message.get('media_group_id') in albums or marked(message, message_text(message), tags): return True
    for kind, field in NOTICES.items():
        notice = message.get(kind)
        if not isinstance(notice, dict): continue
        if isinstance(notice.get(field), dict) and left_out(notice[field], tags, albums): return True
        if any(off_record(words, tags) for words in strings([notice.get('tasks'), notice.get('option_text')])): return True
    return False


def asks_to_remove(message, tags):
    """The message that this new one asks to remove by a reply of nothing but a tag, and the sender's account; else None.
    A file with only a tag as its caption is about that file, and in a topic a message that answers none names the
    topic's opening."""
    target, sender = message.get('reply_to_message'), message.get('from', {}).get('id')
    if only_off_record(message.get('text'), tags) and isinstance(target, dict) and 'forum_topic_created' not in target and \
            type(target.get('message_id')) is int and type(sender) is int: return target, sender
    return None


def without_off_record(value, left_out):
    """An update, or Telegram's answer to a send, with every message it carries at any depth that `left_out` says is off
    the record cut to its stub, and with no quote of one. A reply to another chat shows the words it answers only as a
    quote, so with that quote goes who wrote them and where."""
    if isinstance(value, list): return [without_off_record(item, left_out) for item in value]
    if not isinstance(value, dict): return value
    kept, cut = {}, set()
    for key, item in value.items():
        if is_carried(key, item) and left_out(item):
            cut.add(key)
            # A message in another chat is known by its first sender alone, so nothing of it is kept.
            if key != 'external_reply': kept[key] = message_stub(item)
        else: kept[key] = without_off_record(item, left_out)
    quote = value.get('quote')
    if isinstance(quote, dict) and (cut & {'reply_to_message', 'external_reply'} or left_out(quote)):
        kept.pop('quote', None)
        kept.pop('external_reply', None)
    return kept


class Held(RuntimeError):
    """A request this boundary did not let out, or whose outcome is already settled.

    PTB wraps it in a NetworkError; the sender recognises it and never retries it,
    since another try meets the same answer."""


def held(error):
    """Whether a send error, or anything it wraps, is one of this boundary's refusals."""
    seen = set()
    while error is not None and id(error) not in seen:
        if isinstance(error, Held): return True
        seen.add(id(error))
        error = error.__cause__ or error.__context__
    return False


class Capture:
    def __init__(self, root: Path, bot_id: str, recover=True):
        self.root, self.bot_id = root, bot_id
        self.polling = {'last_poll_at': None, 'last_update_at': None, 'error_code': None}
        self.albums, self.kept_albums = OrderedDict(), OrderedDict()
        self.tags = settings.off_record_tags()
        self.on_credential = None
        self.sends = Sends(root, bot_id)
        # Only the service that sends recovers; discovery sends nothing and must not stamp the
        # service's in-flight sends as ambiguous.
        if recover: self.recover()

    def recover(self):
        # On boot, a durable intent without a durable result is ambiguous. Never
        # infer non-delivery from the absence of a response after a process crash.
        for intent in (self.root / 'outbound').glob('*.intent'):
            event = json.loads(intent.read_bytes())
            if event['bot_id'] != self.bot_id:
                continue
            self.enqueue(event)
            key = event['key'].removesuffix(':intent')
            result = intent.with_suffix('.result')
            if not result.exists():
                method, parameters = event['payload']['method'], event['payload']['parameters']
                self.complete(key, method, parameters, None)
                self.sends.restarted(method, parameters, self.dispatch_of(key, method, parameters))
            else:
                self.enqueue(json.loads(result.read_bytes())['event'])

    def enqueue(self, value):
        immutable_file(self.root / 'pending', digest(value['key']) + '.json', canonical(value))

    def dispatch_of(self, key, method, parameters):
        """The dispatch key a journal key was made from (see outbound), or None."""
        head, tail = f'outbound:{self.bot_id}:', f':{method}:{digest(canonical(parameters))}'
        base = re.sub(r':rate-retry:\d+$', '', key)
        return base[len(head):-len(tail)] if base.startswith(head) and base.endswith(tail) else None

    def event(self, key, kind, payload, scope='system', text=None, source_id=None, revision='0'):
        return {'version': 1, 'key': key, 'origin': 'generated', 'bot_id': self.bot_id,
                'kind': kind, 'scope': str(scope), 'source_id': source_id or key,
                'revision': str(revision), 'occurred_at': None, 'text': text, 'payload': payload}

    def left_out(self, message):
        return left_out(message, self.tags, self.albums)

    def off_record(self, updates):
        """Leave out what is marked off the record (ADR-0404), before anything is written. A new message so marked, or a
        photo of an album one is, becomes its bare update_id: nothing reads it, nothing answers it, and the offset still
        advances. An edit that marks an earlier message, or a reply that is only a tag, becomes a content-free mark of
        which message is off the record now, which the app removes it by; so do the photos of an album kept before its
        caption came. A message another one quotes, pins or carries in any other way is cut to its id. Returns the updates
        to pass on, the ids of those left out, and the marks."""
        for update in updates:
            message = next((update[k] for k in MESSAGE_KINDS if isinstance(update.get(k), dict)), None)
            if message and isinstance(message.get('media_group_id'), str) and self.left_out(message):
                self.albums[message['media_group_id']] = True
                self.albums.move_to_end(message['media_group_id'])
        while len(self.albums) > REMEMBERED_ALBUMS: self.albums.popitem(last=False)
        kept, skipped, marks, taken = [], set(), [], set()
        for update in updates:
            kind = next((k for k in MESSAGE_KINDS if isinstance(update.get(k), dict)), None)
            # A poll that was stopped comes alone, with its words and no message.
            message = update.get(kind) if kind else {'poll': update['poll']} if isinstance(update.get('poll'), dict) else None
            if message is not None and self.left_out(message):
                # A new #credential message: its secret goes to the vault, from these words in memory (ADR-0520).
                if kind in ('message',) and self.on_credential and (credential := credential_of(message, self.tags)):
                    chat, user, topic, words = credential
                    if type(message.get('message_id')) is int: self.on_credential((chat, user, topic, message['message_id'], words))
                kept.append({'update_id': update['update_id']})
                skipped.add(update['update_id'])
                self.polling['off_record_skipped'] = self.polling.get('off_record_skipped', 0) + 1
                chat = message.get('chat', {}).get('id')
                if chat is None: continue
                album = message.get('media_group_id')
                before = {} if album in taken else dict(self.kept_albums.get(album, {}))
                taken.add(album)
                if kind in EDIT_KINDS and type(message.get('message_id')) is int: before[str(chat), message['message_id']] = True
                marks += [(update['update_id'], *place, None) for place in before]
                # A reply that is only a tag asks to remove the message it answers, with its album; the app checks who may.
                asked = asks_to_remove(message, self.tags) if kind not in EDIT_KINDS else None
                if asked:
                    target, sender = asked
                    places = {(str(chat), target['message_id']): True, **self.kept_albums.get(target.get('media_group_id'), {})}
                    marks += [(update['update_id'], *place, sender) for place in places]
                continue
            if message is not None and isinstance(message.get('media_group_id'), str) and type(message.get('message_id')) is int:
                self.kept_albums.setdefault(message['media_group_id'], {})[str(message.get('chat', {}).get('id')), message['message_id']] = True
                self.kept_albums.move_to_end(message['media_group_id'])
                while len(self.kept_albums) > REMEMBERED_ALBUMS: self.kept_albums.popitem(last=False)
            kept.append(without_off_record(update, self.left_out))
        return kept, skipped, marks

    def updates(self, result):
        """Capture a getUpdates answer; returns the answer the Telegram library gets, without what is off the record."""
        status, raw = result
        if status != 200:
            return result
        decoded = json.loads(raw)
        if not decoded.get('ok'):
            return result
        updates, skipped, marks = self.off_record(decoded.get('result') or [])
        if updates != (decoded.get('result') or []):
            raw = json.dumps({**decoded, 'result': updates}).encode()
            result = status, raw
        if updates:
            batch = self.event(f'telegram:{self.bot_id}:wire:{digest(raw)}', 'telegram_wire',
                               {'update_ids': [u['update_id'] for u in updates]})
            batch['wire_base64'] = base64.b64encode(raw).decode()
            batch['origin'] = 'live'
            self.enqueue(batch)
        for update_id, chat, message_id, by in marks:
            # Only where, which and who asked: the app removes that message as off the record now (ADR-0404).
            key = f'telegram:{self.bot_id}:off_record:{chat}:{message_id}:{update_id}' + (f':{by}' if by is not None else '')
            self.enqueue(self.event(key, 'telegram_off_record', {'chat_id': chat, 'message_id': message_id, **({'by': by} if by is not None else {})}, chat))
        # Forgotten only once their marks are written: a poll that fails is asked for again.
        for album in self.albums: self.kept_albums.pop(album, None)
        for update in updates:
            if update['update_id'] in skipped:
                continue
            key = f"telegram:{self.bot_id}:update:{update['update_id']}"
            message = next((update[k] for k in MESSAGE_KINDS if k in update), {})
            other = update.get('callback_query', {}).get('message', {}) or update.get('message_reaction', {}) or update.get('message_reaction_count', {}) or update.get('my_chat_member', {}) or update.get('chat_member', {}) or update.get('chat_join_request', {}) or update.get('stopped_message_generation', {})
            source = message or other
            value = self.event(key, 'telegram_update', update, source.get('chat', {}).get('id', 'system'),
                               message_text(message), str(source.get('message_id', update['update_id'])), update['update_id'])
            source_date = source.get('edit_date', source.get('date'))
            value.update(origin='live', occurred_at=str(source_date) if source_date is not None else None)
            self.enqueue(value)
        return result

    def outbound(self, method, parameters, dispatch_key):
        base = f"outbound:{self.bot_id}:{dispatch_key}:{method}:{digest(canonical(parameters))}"
        journal = self.root / 'outbound'
        # A documented 429 is an explicit rejection, not an uncertain send.
        # Retain every attempt and honor its wait; the sender bounds its
        # own retries to three. All other results retain their existing behavior.
        for attempt in range(3):
            key = base if attempt == 0 else base + ':rate-retry:' + str(attempt)
            intent = journal / (digest(key) + '.intent')
            result = journal / (digest(key) + '.result')
            if not result.exists():
                break
            saved = json.loads(result.read_bytes())
            self.enqueue(saved['event'])
            if saved['state'] == 'ambiguous':
                raise Held('outbound_delivery_ambiguous')
            if attempt < 2 and self.rate_limit_elapsed(saved, result):
                continue
            return key, (saved['status'], base64.b64decode(saved['wire']))
        if intent.exists():
            self.enqueue(json.loads(intent.read_bytes()))
            self.complete(key, method, parameters, None)
            raise Held('outbound_delivery_ambiguous')
        event = self.event(key + ':intent', 'outbound_intent', {'method': method, 'parameters': parameters, 'state': 'attempting'}, parameters.get('chat_id', 'system'), parameters.get('text'))
        if not immutable_file(journal, intent.name, canonical(event)):
            raise Held('outbound_delivery_ambiguous')
        self.enqueue(event)
        return key, None

    @staticmethod
    def rate_limit_elapsed(saved, path):
        if saved['state'] != 'rejected' or saved['status'] != 429:
            return False
        try:
            response = json.loads(base64.b64decode(saved['wire']))
            delay = response['parameters']['retry_after']
            return (response.get('ok') is False and response.get('error_code') == 429 and
                    type(delay) is int and delay >= 0 and time.time() >= path.stat().st_mtime + delay)
        except (ValueError, TypeError, KeyError, AttributeError):
            return False

    @staticmethod
    def outcome(response):
        """Classify a Bot API response: delivered, a definite rejection, or ambiguous."""
        status, raw = response if response else (0, b'')
        state = 'ambiguous' if not response or status >= 500 else 'delivered' if 200 <= status < 300 else 'rejected'
        if state == 'delivered':
            try:
                state = 'delivered' if json.loads(raw).get('ok') is True else 'rejected'
            except (ValueError, AttributeError):
                state = 'ambiguous'
        return state

    def complete(self, key, method, parameters, response):
        status, raw = response if response else (0, b'')
        state = self.outcome(response)
        if state == 'delivered':
            # Telegram repeats the message a send answers, as it is by now: one marked off the record meanwhile is cut here too.
            answer = json.loads(raw)
            cut = without_off_record(answer, self.left_out)
            if cut != answer: raw = json.dumps(cut).encode()
        payload = {'intent_key': key + ':intent', 'method': method, 'state': state, 'status': status, 'wire_base64': base64.b64encode(raw).decode()}
        # Kept with the delivered message so memory can leave Nocheh's own cards and notices out (ADR-0256). They are never
        # part of the key, so a send made before this was added is still found, and replaying a result keeps what it had.
        send_class, answers = class_of(self.dispatch_of(key, method, parameters), SEND_CLASS.get()), SEND_ANSWERS.get()
        if send_class: payload['send_class'] = send_class
        if isinstance(answers, str) and EVENT_ID.fullmatch(answers): payload['answers'] = answers
        event = self.event(key + ':result', 'outbound_result', payload, parameters.get('chat_id', 'system'))
        saved = {'state':state, 'status':status, 'wire':base64.b64encode(raw).decode(), 'event':event}
        immutable_file(self.root / 'outbound', digest(key) + '.result', canonical(saved))
        self.enqueue(event)
        return state


def parseable_updates(result, polling):
    """Keep one update the Telegram library cannot parse from wedging polling.

    The library rejects a whole getUpdates batch when any update fails to parse,
    and the same offset would be fetched forever. Each original is already durably
    captured, so an unparseable update is passed on as its bare update_id: the
    offset advances, nothing reads it, and the count stays visible in health.
    """
    status, raw = result
    try:
        body = json.loads(raw)
    except (ValueError, TypeError):
        return result
    if status != 200 or body.get('ok') is not True or not isinstance(body.get('result'), list):
        return result
    from telegram import Update
    replaced = 0
    for index, item in enumerate(body['result']):
        try:
            Update.de_json(item, None)
        except Exception:
            if not isinstance(item, dict) or type(item.get('update_id')) is not int:
                return result
            body['result'][index] = {'update_id': item['update_id']}
            replaced += 1
    if not replaced:
        return result
    polling['unparseable_updates'] = polling.get('unparseable_updates', 0) + replaced
    polling['last_unparseable_at'] = datetime.now(timezone.utc).isoformat()
    return status, json.dumps(body).encode()


def elapsed(started):
    return round((perf_counter() - started) * 1000)


def instrument_request(request, capture: Capture, polling=False):
    class CapturedRequest(type(request)):
        __slots__ = ()

        async def do_request(self, *args, **kwargs):
            url = kwargs.get('url', args[0] if args else '')
            method = urlsplit(url).path.rsplit('/', 1)[-1]
            if polling:
                try:
                    started=perf_counter()
                    result = await super().do_request(*args, **kwargs)
                    if method == 'getUpdates':
                        capture.polling['network_ms']=round((perf_counter()-started)*1000)
                        captured=perf_counter()
                        result = await asyncio.to_thread(capture.updates, result)
                        capture.polling['capture_ms']=round((perf_counter()-captured)*1000)
                        result = parseable_updates(result, capture.polling)
                        status, raw = result
                        if status == 200 and json.loads(raw).get('ok'):
                            now = datetime.now(timezone.utc).isoformat()
                            capture.polling.update(last_poll_at=now, error_code=None)
                            if json.loads(raw).get('result'):
                                capture.polling['last_update_at'] = now
                        else:
                            capture.polling['error_code'] = {401:'telegram_unauthorized',409:'telegram_polling_conflict',429:'telegram_rate_limited'}.get(status,'telegram_poll_failed')
                except Exception:
                    capture.polling['error_code'] = 'telegram_poll_or_capture_failed'
                    raise
                return result
            if method.startswith('get') or '/file/bot' in url:
                return await super().do_request(*args, **kwargs)
            data = kwargs.get('request_data')
            parameters = data.parameters if data else {}
            # Formatting, chunks and retries may change routing. Check
            # the actual request before journaling or transmission each time.
            check = OUTBOUND_CHECK.get()
            # Send records are written off the event loop; one never fails or delays its request.
            sends = capture.sends
            if method in ('sendChatAction', 'sendMessageDraft', 'setMessageReaction'):
                # A chat action ("typing…" or a live preview of what Nocheh is
                # doing, ADR-0343) or a working reaction (👀, then 👍 or 👎)
                # carries no message content, and the next one replaces it. It is
                # sent only inside a bound presence and is not journaled, so a long
                # turn adds no archive records. It never runs under a dispatch key,
                # so a journal entry could not answer a retried turn's 👀 anyway.
                # A reaction leaves only its send record; a chat action leaves none.
                try:
                    if check is None:
                        raise Held('telegram_reaction_unbound' if method == 'setMessageReaction' else 'telegram_chat_action_unbound')
                    await asyncio.to_thread(check, method, parameters)
                except Exception as error:
                    sends.refused(method, parameters, None, str(error) if isinstance(error, Held) else None)
                    raise
                started = perf_counter()
                try:
                    result = await super().do_request(*args, **kwargs)
                except BaseException as error:
                    sends.failed(method, parameters, None, error, elapsed(started))
                    raise
                sends.answered(method, parameters, None, result, elapsed(started))
                return result
            if check is not None:
                try:
                    await asyncio.to_thread(check, method, parameters)
                except Exception as error:
                    sends.refused(method, parameters, DISPATCH_KEY.get(), str(error) if isinstance(error, Held) else None)
                    raise
            # Context is inherited by tasks the sender starts.
            dispatch = DISPATCH_KEY.get() or 'control:' + uuid.uuid4().hex
            # The bound check may record each admitted request's journal outcome.
            observe = getattr(check, 'observe', None) or (lambda *_: None)
            # A journal replay sends nothing, and a hold after an uncertain attempt
            # follows that attempt's own record, so neither adds a send record.
            try:
                key, saved = await asyncio.to_thread(capture.outbound, method, parameters, dispatch)
            except BaseException:
                observe(method, 'ambiguous', 0)
                raise
            if saved is not None:
                observe(method, capture.outcome(saved), saved[0])
                return saved
            started = perf_counter()
            try:
                result = await super().do_request(*args, **kwargs)
            except BaseException as error:
                sends.failed(method, parameters, dispatch, error, elapsed(started))
                await asyncio.shield(asyncio.to_thread(capture.complete, key, method, parameters, None))
                observe(method, 'ambiguous', 0)
                raise
            ms = elapsed(started)
            try:
                observe(method, await asyncio.to_thread(capture.complete, key, method, parameters, result), result[0])
            finally:
                sends.answered(method, parameters, dispatch, result, ms)
            return result

    request.__class__ = CapturedRequest
    return request


# The menu every group shows when someone types "/" (ADR-0453): the commands a project's group answers without an agent,
# the two for a to-do list. Nocheh's other commands work typed but are not listed.
GROUP_COMMANDS = (('list', 'The to-do list'), ('todo', 'Add to-dos, one per line'))


async def set_command_menu(bot, groups, sleep=asyncio.sleep, waits=(0, 60, 300, 900)):
    """Show GROUP_COMMANDS as the menu of every group, leave no menu in any other scope Hermes ever filled, and check
    that it stayed so.

    A slash command is ordinary text for the owner, so private chats get no menu. Native Hermes gave each forum group
    its own menu, which outranks the groups' shared one, so it is cleared too. A process that is still shutting down,
    or a rate limit, can leave a menu behind, so each scope is read back and set again after a while.
    """
    from telegram import BotCommand, BotCommandScopeAllGroupChats, BotCommandScopeAllPrivateChats, BotCommandScopeChat, BotCommandScopeDefault
    from telegram.error import BadRequest, Forbidden
    log = logging.getLogger(__name__)
    menu = [BotCommand(command, description) for command, description in GROUP_COMMANDS]
    wanted = list(GROUP_COMMANDS)
    scopes = [(BotCommandScopeDefault(), []), (BotCommandScopeAllPrivateChats(), []), (BotCommandScopeAllGroupChats(), wanted)]
    try:
        scopes += [(BotCommandScopeChat(chat_id=int(chat)), []) for chat in groups]
    except (ValueError, TypeError):
        pass
    shown = lambda found: [(item.command, item.description) for item in found or []]
    for attempt, wait in enumerate(waits):
        await sleep(wait)
        left = []
        for scope, commands in scopes:
            try:
                if shown(await bot.get_my_commands(scope=scope)) != commands:
                    if commands: await bot.set_my_commands(menu, scope=scope)
                    else: await bot.delete_my_commands(scope=scope)
                    if shown(await bot.get_my_commands(scope=scope)) != commands:
                        left.append((scope, commands))
            except (BadRequest, Forbidden):
                pass  # The bot is no longer in that chat, so it shows no menu there.
            except Exception as error:  # A rate limit or network error: try again later.
                log.warning('command_menu_not_set: %s %s', scope.type, type(error).__name__)
                left.append((scope, commands))
        if attempt == 0:
            # Recheck every scope once more later: an exiting process may still write its menu.
            continue
        if not left:
            return
        scopes = left
    log.warning('command_menu_left: %s', ','.join(scope.type for scope, _ in scopes))
