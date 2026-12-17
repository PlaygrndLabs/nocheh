"""Messages marked off the record (ADR-0404): Nocheh never keeps, reads or answers them.

A message is off the record when its words hold #OTR as a hashtag of its own, in any case, or the same keys typed on a
Persian keyboard (#خفق). A longer hashtag (#OTRs) or a word joined to it (x#OTR) does not count. Words are read after
NFKC, so a full-width ＃ or letter counts too.

A reply that is nothing but the tag also asks for the message it answers to be removed; the app decides whether its sender
may (ADR-0404).
"""
from __future__ import annotations

import re
import unicodedata

OFF_RECORD = re.compile(r'(?<![\w#])#(?:otr|خفق)(?!\w)', re.IGNORECASE)


def off_record(text):
    """Whether these words mark their message off the record."""
    return isinstance(text, str) and OFF_RECORD.search(unicodedata.normalize('NFKC', text)) is not None


def only_off_record(text):
    """Whether these words are the tag and nothing else: no letter or digit beside it."""
    if not off_record(text): return False
    return re.search(r'\w', OFF_RECORD.sub('', unicodedata.normalize('NFKC', text))) is None
