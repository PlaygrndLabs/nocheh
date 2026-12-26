"""#credential (ADR-0520): a secret sent with the tag goes to Nocheh's vault, and the message is never kept.

The message is off the record as before (ADR-0404): nothing writes it, reads it or answers it. Before it is dropped, this
reads its words in memory: the secret values in them, and the words that name them. The app saves the values for the chat
and gives the reply, which names each by its placeholder; that reply is all a model ever reads of it. The message stays in
Telegram: a bot cannot delete it everywhere, and the owner keeps it."""
from __future__ import annotations

import json
import re
import urllib.request

from services.finder.patterns import spans
from services.off_record import off_record, only_off_record, pattern, tag_key
from services.telegram.settings import archive_url, secret

TAG = 'credential'
MOST, LABEL = 5, 60
CHATS = ('private', 'group', 'supergroup')
# "name: value" or "name = value", as the reply that asks again says to write it.
NAMED = re.compile(r'^(?P<label>[^:=\n]{1,60}?)\s*[:=]\s*(?P<value>\S.*)$', re.DOTALL)
EDGES = ' \t\n:=-—,;.'


def credential_of(message, tags):
    """A new message sent with #credential, as (chat, user, topic, words); None for anything else. A reply of nothing
    but the tag asks to remove what it answers, as before, and saves nothing."""
    if tag_key(TAG) not in {tag_key(tag) for tag in tags}: return None
    words = message.get('text') if isinstance(message.get('text'), str) else message.get('caption')
    chat, sender = message.get('chat') or {}, message.get('from') or {}
    if not isinstance(words, str) or not off_record(words, (TAG,)) or only_off_record(words, (TAG,)): return None
    if chat.get('type') not in CHATS or type(chat.get('id')) is not int or type(sender.get('id')) is not int or sender.get('is_bot'): return None
    topic = message.get('message_thread_id') if message.get('is_topic_message') and type(message.get('message_thread_id')) is int else None
    return str(chat['id']), str(sender['id']), topic, words


def found(words):
    """The secret values in the words of a #credential message and the words that name them: what the fixed rules find,
    else what follows "name:" or "name =", else the one word there is. No value when none of these tells it."""
    text = pattern((TAG,)).sub(' ', words).strip()
    places = sorted(spans(text))
    merged = []
    for start, end in places:
        if merged and start <= merged[-1][1]: merged[-1][1] = max(merged[-1][1], end)
        else: merged.append([start, end])
    if merged:
        values = [text[start:end] for start, end in merged][:MOST]
        rest = text
        for start, end in reversed(merged): rest = rest[:start] + ' ' + rest[end:]
        return values, label(rest)
    named = NAMED.match(text)
    if named and named.group('value').strip(): return [named.group('value').strip()], label(named.group('label'))
    if text and not re.search(r'\s', text): return [text], None
    return [], None


def label(words):
    words = re.sub(r'\s+', ' ', words).strip(EDGES)
    return words[:LABEL].strip() or None


def save(chat, user, values, name):
    """The app's reply for this message, after it saved the values (POST /internal/secrets/save); None for no reply."""
    body = json.dumps({'chat_id': chat, 'user_id': user, 'values': values, 'label': name}).encode()
    request = urllib.request.Request(archive_url() + '/internal/secrets/save', data=body,
                                     headers={'Authorization': 'Bearer ' + secret('SERVICE_TOKEN'), 'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=15) as response: reply = json.loads(response.read(16384)).get('reply')
    return reply if isinstance(reply, str) and reply.strip() else None
