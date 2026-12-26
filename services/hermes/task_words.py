"""What a task says, in the words of the people it comes from (ADR-0530). The reader only copies words out of messages: each copy is
looked up in the question it was asked, and one that stands nowhere there is left out. Another call, which sees those words and nothing
else, makes the title of them, and one that says what nobody said is asked for again. Where the words only point at something, as "it"
does, the talk before them is searched once more for what names it."""
import re
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from difflib import SequenceMatcher
from os.path import commonprefix
from .subscription import letters

# A title is made in steps, each of which the next one builds on: the language of the words, what they only point at, one line of them in
# that language, and the title.
TITLE_FORMAT = {"type": "json_schema", "json_schema": {"name": "task_title", "strict": True, "schema": {
    "type": "object", "properties": {"title": {
        "type": "object", "properties": {"language": {"type": "string"}, "unnamed": {"type": "array", "items": {"type": "string"}},
                                         "line": {"type": "string"}, "text": {"type": "string"}},
        "required": ["language", "unnamed", "line", "text"], "additionalProperties": False}},
    "required": ["title"], "additionalProperties": False}}}
# Words that are looked for in a task's chat: all of those of a task from before they were kept, or the ones that name what others leave
# unnamed.
WORDS_FORMAT = {"type": "json_schema", "json_schema": {"name": "task_words", "strict": True, "schema": {
    "type": "object", "properties": {"words": {"type": "array", "items": {"type": "string"}}},
    "required": ["words"], "additionalProperties": False}}}
# How many titles are asked for at the same time, and how often one is before the team's own words, cut to SPARE characters, stand in
# its place.
AT_ONCE, TRIES, SPARE = 5, 3, 100
# What the copied words leave unnamed is looked for in this many messages before them, and in those between.
BEFORE = 20
# At most this many copies are taken for one task. One with fewer than FEWEST letters says nothing, one with fewer than ENOUGH is only
# found as whole words, and one that stands nowhere as it is may still do so with a slip in it, or in parts, of ENOUGH letters each.
COPIES, FEWEST, ENOUGH = 8, 3, 10
# New work whose copies stand nowhere goes by its whole message when that is no longer than this.
WHOLE = 300
PARTS = re.compile(r'…|\.{3}|\n|(?<=[.!?؟])\s+')
# What a question puts around the words that an edit brought (withEdit in src/stores/edited-words.ts).
MARKS = re.compile(r'\{\+|\+\}')


def plain(text):
    """The letters and digits of a text, in one form whatever their case, keyboard, spaces and signs, and where in it each stands."""
    kept = [(char, place) for letter, place in zip(*letters(text)) for char in letter.casefold() if char.isalnum()]
    return ''.join(char for char, _ in kept), [place for _, place in kept]


def texts(entry):
    """The words in one entry of a question: a message's, a to-do list's title and items, or what news of the code says."""
    listed, code = entry.get('checklist') or {}, entry.get('pull_request') or entry.get('push') or {}
    return [words for words in (entry.get('text'), listed.get('title'), *(item.get('text') for item in listed.get('items') or []),
                                code.get('title'), *(code.get('messages') or []), code.get('branch')) if isinstance(words, str) and words.strip()]


def exactly(wanted, shown, starts):
    """Where in `shown` the letters `wanted` stand, whole words before parts of some; `starts` is where its words start, and its end."""
    spots = [spot.start() for spot in re.finditer(f'(?={re.escape(wanted)})', shown)]
    whole = [start for start in spots if start in starts and start + len(wanted) in starts]
    return next(((start, start + len(wanted)) for start in whole or spots if whole or len(wanted) >= ENOUGH), None)


def nearly(wanted, shown, _):
    """The same for a copy in which a slip was mended or made: where a part of it stands with nearly all of the rest around it."""
    room = len(wanted) // 10
    for place in range(0, len(wanted) - ENOUGH + 1, ENOUGH):
        spot = shown.find(wanted[place:place + ENOUGH])
        first = max(0, spot - place - room)
        same = SequenceMatcher(None, wanted, shown[first:spot - place + len(wanted) + room], False).get_matching_blocks()[:-1] if spot >= 0 else []
        if sum(block.size for block in same) >= len(wanted) - room:
            return first + same[0].b, first + same[-1].b + same[-1].size
    return None


def wholly(text, first, last):
    """The words of a text from its letter at `first` to the one at `last`, each of them whole."""
    while first and text[first - 1].isalnum():
        first -= 1
    while last + 1 < len(text) and text[last + 1].isalnum():
        last += 1
    return text[first:last + 1]


def spare(words):
    """The team's own words in place of a title."""
    text = ' '.join(words[0].split())
    return text if len(text) <= SPARE else text[:SPARE].rsplit(' ', 1)[0].rstrip(' ,;:-') + '…'


class Talk:
    """The messages in one question, by their paths in it, such as "chat.3" or "chat.3.replies_to"."""

    def __init__(self, question):
        self.question, self.read = question, {}
        # What the question is about comes first, then the talk it is read by, the newest message first.
        self.entries = {name: question[name] for name in ('message', 'news') if question.get(name)}
        for name in ('about', 'replies_to', 'messages', 'chat', 'before'):
            self.entries |= {f'{name}.{place}': entry for place, entry in reversed(list(enumerate(question.get(name) or [])))}
        self.messages = list(self.entries)
        # Of a message that one of these answers, or is put on, the question tells how it starts.
        self.entries |= {f'{path}.{name}': entry[name] for path, entry in self.entries.items() for name in ('replies_to', 'about') if isinstance(entry.get(name), dict)}
        self.entries |= {f'pull_requests.{place}': {'pull_request': pull} for place, pull in enumerate(question.get('pull_requests') or [])}
        self.named = {entry['id']: path for path, entry in self.entries.items() if entry.get('id')}
        self.items = {item['new']: {'in': 'message', 'says': item['text']} for item in
                      ((question.get('message') or {}).get('checklist') or {}).get('items') or [] if item.get('new')}
        self.tasks = {task['id']: task for name in ('other_tasks', 'tasks', 'suggested') for task in question.get(name) or []}

    def find(self, copy, near='', fewest=FEWEST, among=None):
        """The path of the message a copy stands in, and its words as that message has them, or None. The message at `near` is looked at
        first, and with `among` only the ones it names."""
        wanted = plain(copy)[0]
        for spot in (exactly, nearly) if len(wanted) >= fewest else ():
            for path in sorted(self.entries if among is None else among, key=lambda path: path != near):
                for text, shown, places, starts in self.shown(path):
                    found = spot(wanted, shown, starts)
                    if found:
                        return {'in': path, 'says': MARKS.sub('', wholly(text, places[found[0]], places[found[1] - 1]))}
        return None

    def shown(self, path):
        """The words of an entry, as `exactly` and `nearly` look through them."""
        if path not in self.read:
            self.read[path] = [(text, letters, places, {0, len(letters), *(spot for spot in range(1, len(places)) if places[spot] - places[spot - 1] > 1)})
                               for text in texts(self.entries[path]) for letters, places in [plain(text)]]
        return self.read[path]

    def quoted(self, copies, near='', among=None):
        """These copies as their messages have them. One that stands nowhere whole, as when it leaves words out at "…" or runs two messages
        together, is looked up in parts."""
        found = []
        for copy in copies:
            whole = self.find(copy, near, FEWEST, among)
            found += [whole] if whole else [one for part in PARTS.split(copy) if (one := self.find(part, near, ENOUGH, among))]
        return apart(found)[:COPIES]

    def repeats(self, change):
        """Whether a change of a listed task does no more than copy what the task says already."""
        task = self.tasks.get(change['task'], {})
        held = [plain(text)[0] for text in (task.get('title', ''), *(one['says'] for one in task.get('said') or []))]
        return change['set'] == ['words'] and any(wanted in text for copy in change['words'] if (wanted := plain(copy)[0]) for text in held)

    def copied(self, change):
        """A change with its words found. An item of a to-do list is itself what its task says, also when the change calls it new work in the
        item's words. New work with no words found goes by its whole message when that is short, and else is a guess, as nothing shows what
        it is. A listed task is then given none, unless the answer says that its work changes and copies only what it said before: then its
        message is what changes it."""
        if change['task'] == 'new' and change['item'] not in self.items:
            same = {plain(copy)[0] for copy in change['words']}
            change = {**change, 'task': next((name for name, item in self.items.items() if plain(item['says'])[0] in same), 'new')}
        own, near = change['task'].startswith('t'), self.named.get(change['item'], 'message')
        item = self.items.get(change['task']) or not own and self.items.get(change['item'])
        words = [item] if item else self.quoted(change['words'], near) if 'words' in change['set'] or not own else []
        if not words and (change['task'] == 'new' or self.repeats(change)):
            whole = [{'in': path, 'says': MARKS.sub('', text)} for path in (near, 'about.0', 'news') for text in texts(self.entries.get(path) or {})[:1]]
            words = [one for one in whole[:1] if len(one['says']) <= WHOLE]
        return {**change, 'words': words, 'set': [*(['words'] if words else []), *(field for field in change['set'] if field != 'words')],
                'sure': change['sure'] is True and bool(words or change['task'] != 'new')}

    def talk(self, change):
        """The paths of the talk that the words of a change stand in, oldest first: their messages, the ones between them, and BEFORE more,
        all of the same topics."""
        own = {one['in'] for one in change['words']}
        topics, spoken = {self.entries[path].get('topic') for path in own}, {}
        for path in sorted(reversed(self.messages), key=lambda path: self.entries[path].get('at', '~')):
            entry = self.entries[path]
            if path in own or texts(entry) and entry.get('topic') in topics:
                # The question may show a message twice, as when the new one answers a message of the chat.
                same = entry.get('at'), entry.get('from'), *texts(entry)
                spoken[same] = path if path in own else spoken.get(same, path)
        paths = list(spoken.values())
        places = [place for place, path in enumerate(paths) if path in own]
        return paths[max(0, places[0] - BEFORE):places[-1] + 1] if places else []

    def look_back(self, change, unnamed, ask):
        """A change whose words also name what they leave unnamed, such as what "it" stands for, as far as the talk before them says it."""
        own, paths, shown = {one['in'] for one in change['words']}, self.talk(change), []
        for path in paths:
            entry = self.entries[path]
            answers = entry.get('replies_to') or path == 'message' and self.entries.get('replies_to.0') or {}
            shown.append({'id': f'm{len(shown) + 1}', **some(entry, 'at', 'topic', 'from', 'text', 'checklist', 'push', 'pull_request'),
                          **({'replies_to': some(answers, 'from', 'text')} if answers.get('text') else {}), **({'tied': True} if path in own else {})})
        said = [words for one in self.told(change) for words in one['words']]
        copies = ask('words', {'task': {'words': said, 'unnamed': unnamed}, 'messages': shown}) if shown else []
        within = [spot for path in reversed(paths) for spot in (path, f'{path}.replies_to') if spot in self.entries]
        return {**change, 'words': apart([*self.quoted(copies, among=within), *change['words']])}

    def told(self, change):
        """What the title of a change's task is made from, oldest first: the words the task had, and the ones it is given, by their messages."""
        listed, given = change['task'].startswith('t'), {}
        said = [(one.get('at', ''), {'words': [one['says']]}) for one in self.tasks.get(change['task'], {}).get('said') or []]
        for one in change['words']:
            given.setdefault(one['in'], []).append(one['says'])
        for path, words in given.items():
            whole = plain(' '.join(texts(self.entries[path])))[0]
            said.append((self.entries[path].get('at', '~'), {'words': sorted(words, key=lambda says: whole.find(plain(says)[0])), **({'new': True} if listed else {})}))
        return [one for _, one in sorted(said, key=lambda one: one[0])]

    def title(self, change, ask, instead=spare):
        """A change and the title of its task, made from its words, or None when it keeps the one it has. `ask(kind, data)` gives an answer to
        a title's question, and to the one for the words that name what these leave unnamed, which new work is then given too.
        `instead`, when given, says what new work goes by when no title will do."""
        held, language = self.tasks.get(change['task'], {}), self.question.get('title_language')
        # Work that an earlier read only guessed at is called by its own words until it is added.
        listed = held if change['task'].startswith('t') else None
        words = [one['says'] for one in [*(held.get('said') or [] if held and not listed else []), *change['words']]]
        if not words or held and not change['sure']:
            return change, None
        # An item of a to-do list is a title already, and a guess is only kept to be looked at.
        item = any(words[0] == item.get('text') for one in change['words'][:1] for item in (self.entries[one['in']].get('checklist') or {}).get('items') or [])
        if item and len(words) == 1 and not language:
            return change, words[0]
        # What new work goes by without one.
        other = instead(words) if instead and not listed else None
        if not change['sure']:
            return change, other
        # What new words of a listed task only point at is most often the task itself, and an item stands for itself.
        look, wrong, doubtful = bool(change['words']) and not listed and not item, [], []

        def made():
            body = {'said': self.told(change), **({'title': listed['title']} if listed else {}), **({'title_language': language} if language else {})}
            return ask('title', {**body, **({'not_said': wrong} if wrong else {})}), ' '.join(strings([body['said'], body.get('title', '')]))
        for _ in range(TRIES):
            answer, source = made()
            if look and answer['unnamed']:
                look, before = False, change['words']
                change = self.look_back(change, answer['unnamed'], ask)
                answer, source = (answer, source) if change['words'] == before else made()
            text, line = (' '.join(answer[part].split()) for part in ('text', 'line'))
            if listed and text == listed['title']:
                return change, None
            translated = bool(language) and (answer['language'].casefold() != language.casefold() or foreign(text, source))
            strange, loose = unsaid(text, source, translated), unsaid(line, source, foreign(line, source)) if translated else []
            # One that was to be translated and is its line as it stands is none.
            if text and not strange and (not translated or plain(text) != plain(line) or foreign(text, source)):
                if not loose:
                    return change, text
                doubtful.append((len(loose), text))
            wrong = list(dict.fromkeys([*wrong, *strange, *loose]))
        # The words of a language come in many forms, so what the line of a translation says more is only reason to ask again.
        return change, min(doubtful, key=lambda one: one[0])[1] if doubtful else other

    def titled(self, changes, ask, instead=spare):
        """The changes with a title for each new task, and for each listed one whose new words change it."""
        def one(change):
            change, title = self.title(change, ask, instead)
            return {**change, 'title': title or '', 'set': [*(['title'] if title else []), *change['set']]}
        with ThreadPoolExecutor(AT_ONCE) as pool:
            # Each is asked in the caller's own context, which holds the pass of its run.
            return [asked.result() for asked in [pool.submit(copy_context().run, one, change) for change in changes]]


def apart(found):
    """These words without the ones that stand in others of the same message, which say nothing more."""
    return [one for place, one in enumerate(found) if not any(one['in'] == other['in'] and one['says'] in other['says'] and (
        one['says'] != other['says'] or spot < place) for spot, other in enumerate(found))]


def some(entry, *names):
    """These fields of an entry, as far as it has them."""
    return {name: entry[name] for name in names if entry.get(name)}


def strings(value):
    """Each text in a value."""
    return [value] if isinstance(value, str) else [text for one in (value.values() if isinstance(value, dict) else value if isinstance(value, list) else ()) for text in strings(one)]


def numbers(text):
    """The numbers in a text, in whatever digits, without what parts their thousands."""
    return {int(run) for run in re.findall(r'\d+', re.sub(r'(?<=\d)[,٬](?=\d{3}(?!\d))', '', text))}


def words_in(text):
    """The words of a text that have three letters or more."""
    return [word for word in re.split(r'[^\w\u200c]+|_', text) if len(plain(word)[0]) > 2 and not word[0].isdigit()]


def kin(word, other):
    """Whether two words are one: forms of it, such as "fails" and "failed", or one of them with a slip in it."""
    shorter = min(len(word), len(other))
    return len(commonprefix((word, other))) >= max(min(shorter, 4), shorter - 2) or SequenceMatcher(None, word, other).ratio() >= .8


def foreign(title, source):
    """Whether a title is in other letters than most of what it was made from, as only a translation is, whatever its answer calls it."""
    latin = [2 * sum(char.isascii() for char in found) > len(found) for text in (title, source) for found in [[char for char in text if char.isalpha()]]]
    return latin[0] != latin[1]


def unsaid(title, source, translated):
    """What a title says that nothing it was made from does: a number, a link, an address, or the name of a file or a branch. Unless it is
    a translation, also its first word, such as a verb put before what was said, and each longer one or one with capitals inside."""
    shown, known = plain(source)[0], numbers(source)
    wrong = [token for token in (part.strip('.,;:!?()[]{}"\'“”‘’«»…') for part in title.split())
             if not numbers(token) <= known or re.search(r'\w[/_@#.:\\]+\w|^[@#/]\w', token) and plain(token)[0] not in shown]
    said = {plain(word)[0] for word in words_in(source)}
    told = [word for place, word in enumerate(words_in(title)) if not place or len(word) > 4 or word[1:] != word[1:].lower()]
    strange = [word for word in told if not any(kin(plain(word)[0], other) for other in said)]
    # A translation shares few of its words with what was said, or none of its letters.
    latin = [all(char.isascii() for char in text if char.isalpha()) for text in (title, source)]
    return wrong if translated and (2 * len(strange) > len(told) or latin == [True, False]) else [*wrong, *strange]
