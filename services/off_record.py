"""Messages marked off the record (ADR-0404): Nocheh never keeps, reads or answers them.

A message is off the record when its words hold one of the owner's tags as a hashtag of its own, in any case. A longer
hashtag (#OTRs for the tag OTR) or a word joined to it (x#OTR) does not count. Words are read after NFKC, so a full-width
＃ or letter counts too, and so does a Persian letter typed on an Arabic keyboard.

The tags are one list the owner edits in Settings › Privacy & data, NOCHEH_OFF_RECORD_TAGS (ADR-0455).

A reply that is nothing but a tag also asks for the message it answers to be removed; the app decides whether its sender
may (ADR-0404).
"""
from __future__ import annotations

import re
import unicodedata
from functools import lru_cache

DEFAULT_TAGS = ('OTR', 'OFR', 'credential')
# A hashtag as Telegram makes one: letters, digits, underscores and the Persian half-space, and at least one letter.
# Without that last rule a tag such as 1 would take every message that says "PR #1".
TAG = re.compile(r'(?=.*[^\W\d_])\w(?:[\w\u200c]*\w)?')
MOST_TAGS, LONGEST_TAG = 20, 32
PERSIAN = str.maketrans('يىك', 'ییک')
# An address in the text: the end of https://example.com/#credential is no hashtag, and Telegram shows none there.
ADDRESS = re.compile(r'(?:https?://|(?<![\w.-])(?:[\w-]+\.)+[^\W\d_]{2,}/)\S*', re.IGNORECASE)
# What holds a message's words beside its text and caption: a rich message, a poll, a to-do list, live or exported, and
# in an export the items or the option that a notice about a list or poll tells of.
WORDED = ('rich_message', 'poll', 'checklist', 'todo_list', 'items', 'option')


def folded(text):
    return unicodedata.normalize('NFKC', text).translate(PERSIAN)


def tag_key(name):
    """What two tags that are one share: #OTR and #otr, and a Persian word typed on either keyboard."""
    return folded(name).lower()


def tag_list(value):
    """The tags of a comma-separated setting, with or without their #, each once whatever its case. Empty is no tag.
    ValueError when one is no hashtag, or there are too many."""
    tags = {}
    for part in value.split(','):
        name = unicodedata.normalize('NFKC', part).strip().removeprefix('#')
        if not name: continue
        if len(name) > LONGEST_TAG or not TAG.fullmatch(name): raise ValueError('invalid_off_record_tags')
        tags.setdefault(tag_key(name), name)
    if len(tags) > MOST_TAGS: raise ValueError('invalid_off_record_tags')
    return tuple(tags.values())


@lru_cache(maxsize=8)
def pattern(tags):
    names = '|'.join(re.escape(folded(tag)) for tag in tags)
    # Nothing matches an empty list: (?!) never does.
    return re.compile(rf'(?<![\w#])#(?:{names})(?!\u200c*\w)' if names else r'(?!)', re.IGNORECASE)


def readings(text):
    """The text as typed and after NFKC. Both are searched: NFKC makes letters of a sign beside a hashtag (#OTR™)."""
    return text.translate(PERSIAN), folded(text)


def off_record(text, tags=DEFAULT_TAGS):
    """Whether these words mark their message off the record."""
    if not isinstance(text, str) or '#' not in text and '＃' not in text and '﹟' not in text: return False
    found = pattern(tuple(tags))
    return any(found.search(reading) for reading in readings(ADDRESS.sub(' ', text)))


def only_off_record(text, tags=DEFAULT_TAGS):
    """Whether these words are tags and nothing else: no letter or digit beside them."""
    if not off_record(text, tags): return False
    found = pattern(tuple(tags))
    return any(found.search(reading) and re.search(r'\w', found.sub('', reading)) is None for reading in readings(text))


def strings(value):
    if isinstance(value, str): yield value
    elif isinstance(value, dict): value = list(value.values())
    if isinstance(value, list):
        for item in value: yield from strings(item)


def marked(message, text, tags=DEFAULT_TAGS):
    """Whether a message is off the record: by its text or caption, or by any words its rich message, poll or to-do list
    holds."""
    return off_record(text, tags) or any(off_record(part, tags) for field in WORDED for part in strings(message.get(field)))
