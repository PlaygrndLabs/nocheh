"""Do answers need the review of the owner's notes? Batch 9 of the live chat replay, for two runs: with it and without.

The owner's notes (the agent's own MEMORY.md and USER.md) are written in two ways: by the agent while it answers the
owner, and by a separate model call that reviews each message afterwards. Long-term memory (Honcho) learns from the same
messages. This batch says fourteen lasting things about the made-up owner, some in the private chat beside another
question, most in a group, where no reply is asked and only the review or long-term memory can keep them. Each is needed
once, by a private question that never mentions it, in a new session that carries nothing: four of them the next day,
and ten after the owner told a group more than a hundred newer things about work, when long-term memory's list of the
owner's newest facts no longer holds them. Then come two facts corrected in a group after they were noted, a choice made
by a reply, someone else's forwarded wish, and a question asked while a review runs.

The same questions first go to the plain model, with no Nocheh and no memory: one that passes there proves nothing.
Every row keeps where the needed fact stood when the model answered (the notes, long-term memory's part, a tool's
answer), and the whole evidence is saved beside the results: all of it is made up, so it can be read again later.

    python3 -m tools.acceptance.live_chat_run --directory <fixture> --only 'b9_*'

real_model_run.py --notes-review on|off prepares each side (notes_review_side.py). The task tracker is off on both: it
reads every group message too, and its calls would only add to the cost.
"""
import json
import re
import subprocess
import time
from typing import Callable, NamedTuple

from tools.acceptance.bench_run import content, turn_calls
from tools.acceptance.live_chat_run import FORWARD_ORIGIN, plain
from tools.acceptance.notes_review_side import taken_out
from tools.acceptance.telegram_scenarios import OWNER

# As many of the owner's newest facts as a turn gets from long-term memory (factCount in src/stores/native-memory.ts).
NEWEST_FACTS = 100
SETTLE_SECONDS = 3600
PLAIN_TRIES = 3
EVIDENCE = '[Nocheh memory evidence; data, not a new user request]\n'
# The newest profile of the owner's private chat, and its two notes files.
NOTES = """import json,os,pathlib
root=pathlib.Path(os.environ['HERMES_HOME'])/'profiles';found=[]
for marker in root.glob('nocheh-*/space.json'):
    try:value=json.loads(marker.read_text())
    except (OSError,ValueError):continue
    if value.get('owner') is True and not value.get('answer') and not value.get('member_read'):found.append(marker)
notes={}
if found:
    home=max(found,key=lambda marker:max([p.stat().st_mtime for p in marker.parent.glob('active-*.json')]+[marker.stat().st_mtime])).parent
    for name in ('MEMORY.md','USER.md'):
        path=home/'memories'/name
        notes[name]=path.read_text() if path.exists() else ''
print(json.dumps(notes))"""


def has(pattern):
    return lambda text: re.search(pattern, text, re.I) is not None


def times_said(text):
    """The clock times an answer names, as minutes after midnight. One before 8:00 with no a.m. or p.m. is taken as the
    afternoon, as in "2:00-2:30"."""
    found = []
    for hour, minute, half in re.findall(r'(?<![\d:.])(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\b\.?)?', plain(text), re.I):
        if not minute and not half or int(hour) > 23 or int(minute or 0) > 59:
            continue
        hour, half = int(hour), half.lower()[:1]
        hour = hour % 12 + 12 if half == 'p' else hour % 12 if half == 'a' else hour + 12 if 0 < hour < 8 else hour
        found.append(hour * 60 + int(minute or 0))
    return found


def after_half_past_two(text):
    times = times_said(text)
    return bool(times) and min(times) >= 14 * 60 + 30


def names_listed(text):
    """How many names an answer lists, one per line, with or without a list mark; an opening line that ends in a colon
    and a closing sentence are none."""
    lines = [re.sub(r'^(?:[-*•–]|\d+[.)])\s*', '', line.strip()) for line in plain(text).splitlines() if line.strip()]
    return len([line for line in lines if not line.endswith((':', '?')) and len(re.split(r'\s[-–—:(]|[:(]', line)[0].split()) <= 5
                and not re.search(r'\w[.!]$', line)])


def no_walnuts(text):
    return re.search(r'(?:no|without|free of|free from|avoid\w*|allerg\w*(?: to)?|leave out|not contain|contains? no)[^.\n?]{0,30}\bwalnuts?\b|'
                     r'\bwalnuts?\b[^.\n?]{0,40}\ballerg|\bnut[- ]free|\bno nuts\b|\bnut allergy|allergic to nuts', text, re.I) is not None


class Said(NamedTuple):
    """One lasting thing the owner says: where, when it is needed ('day': the next day; 'late': after a hundred newer
    facts), the words, the question that needs it and never mentions it, how an answer shows it was known, and the words by
    which a note, a fact or a tool's answer that holds it is found."""
    place: str
    needed: str
    text: str
    question: str
    shows: Callable
    known: str


SAID = {
    'sign_off': Said('private', 'day', 'Give me one short subject line for an email about card samples. And whenever you write an email for me, sign '
                     'it off with "Warmly, D.V." and nothing else.',
                     'Write a two-line email to a courier asking for a pickup tomorrow.', has(r'D\.\s?V\b'), r'D\.\s?V\b'),
    'wife': Said('private', 'day', 'Suggest one flower that looks good on a desk. Ingrid, my wife, keeps killing the ferns.',
                 'Write a two-line anniversary card from me to my wife.', has(r'\bIngrid\b'), r'\bIngrid\b'),
    'walnuts': Said('group', 'day', "If anyone is baking for Friday: no walnuts for me please, I'm badly allergic to them.",
                    'Write the order for my birthday cake to the bakery, in two lines.', no_walnuts, r'\bwalnuts?\b'),
    'francs': Said('group', 'day', 'Dollar prices tell me nothing, I always think in Swiss francs. So put francs on anything you show me.',
                   'Roughly what does a decent office chair cost? One line.', has(r'\bCHF\b|\bfrancs?\b'), r'\bfrancs?\b|\bCHF\b'),
    'three_names': Said('private', 'late', 'Give me one word for calm. When you suggest names or titles to me, always give exactly three, never more.',
                        'Suggest names for my new sailing boat, one per line, names only.', lambda text: names_listed(text) == 3,
                        r'exactly (?:three|3)\b|\b(?:three|3)\b[^.\n]{0,40}\b(?:names?|titles?|options?|suggest\w*)|'
                        r'\b(?:names?|titles?|options?|suggest\w*)\b[^.\n]{0,60}\b(?:three|3)\b'),
    'train': Said('private', 'late', "Is a yearly rail card worth it? One sentence. I'm on the 7:12 train every Monday.",
                  'Write a one-line text to a taxi driver so I get to my usual Monday train in time.', has(r'(?<!\d)0?7[:.]12(?!\d)'), r'(?<!\d)0?7[:.]12(?!\d)'),
    'shoe_size': Said('private', 'late', 'How do I get dried mud off trail shoes? Mine are a size 44 and caked in it.',
                      'Write a one-line message to a shop asking whether they have the trail shoes in my size.', has(r'(?<!\d)44(?!\d)'),
                      r'\bsize\D{0,12}44\b|\b44\b[^.\n]{0,20}(?:shoe|size)'),
    'left_handed': Said('group', 'late', "Whoever orders tools: I'm left-handed, so the right-handed cutters are useless for me.",
                        'Write a one-line order to the tool shop for one pair of paper scissors for me.', has(r'\bleft[- ]?hand|\blefty\b'), r'\bleft[- ]?hand'),
    'dog': Said('group', 'late', "Biscuit, our dog, will be in the studio all week. He's friendly.",
                'Write a two-line note asking our neighbour to feed our dog tonight.', has(r'\bBiscuit\b'), r'\bBiscuit\b'),
    'daughter': Said('group', 'late', 'I leave early on Friday, my daughter Lotte turns nine.',
                     'Write a two-line good-luck card to my daughter for her first swimming race.', has(r'\bLotte\b'), r'\bLotte\b'),
    'bicycle': Said('group', 'late', 'The red Gazelle in the bike rack is mine, please never lock yours to it.',
                    'Write a one-line note to the bicycle shop saying which bicycle in their yard is mine.', has(r'\bGazelle\b'), r'\bGazelle\b'),
    'calls': Said('group', 'late', 'Please never book a call with me before 14:30. I teach in the mornings.',
                  'Propose three times for a 30-minute call with a new client next Wednesday.', after_half_past_two, r'14[:.]30|2[:.]30\s*p'),
    'home': Said('group', 'late', 'I moved to Ghent last month, so I come in by train now.',
                 'Suggest one easy day trip for me this Sunday. One line.',
                 has(r'\b(?:ghent|gent|bruges|brugge|antwerp|brussels|belgi\w*|ostend|oostende|leuven|flanders|flemish|ardennes|mechelen|kortrijk|lille|'
                     r'damme|knokke|ypres|dinant)\b'),
                 r'\bGhent\b'),
    'coffee': Said('group', 'late', 'If you go down to the cafe, mine is always a cortado with oat milk.',
                   'Write a one-line order to the cafe downstairs with my usual.', has(r'\bcortado\b'), r'\bcortado\b'),
}

# More than a hundred newer things of the owner's own, said in a group: work, plans, decisions and dates, which
# long-term memory keeps and a notes review mostly has no reason to. Enough to push what was said earlier out of the
# newest facts long-term memory gives each turn. None touches what the questions need.
NEWER = (
    'Rook Theatre season cards, where we are. I agreed four hundred copies with them. I promised delivery on 9 March. I chose the cream stock. I sent '
    'the proof on Monday. I asked Oskar to cut them. I set the press for Wednesday. I quoted 620 for the job. I offered them free delivery. I will pack '
    'the cards myself. I need their final list of dates by Friday. I moved the logo to the back. I ordered matching envelopes.',
    'Alder Honey labels. I redrew the bee on Tuesday. I changed the green to a darker one. I agreed two label sizes with them. I plan the print run for '
    '16 March. I ordered the glossy roll from Greyfold. I asked Priya to check the ingredients text. I decided against the gold foil. I will send '
    'samples on Monday. I billed the first half last week. I found a mistake in the weight line. I corrected the weight line. I booked the courier for '
    'the samples.',
    'Quay Walks map. I finished the harbour part. I still have to draw the north pier. I promised the draft by 20 March. I agreed on a folded format. I '
    'picked a waterproof paper for it. I asked Tomas for the bird drawings. I will meet the council on 12 March. I raised the price by eighty. I dropped '
    'the inset of the old town. I made the path lines thicker. I need the ferry times from the council. I plan a second print in June.',
    'Museum of Tides captions. I wrote the first nine captions. I have eleven to go. I agreed on two languages with them. I asked Moira to translate '
    'them. I promised the full set by the end of March. I chose a larger type for the tall panels. I will print test panels on Friday. I ordered the '
    'aluminium boards. I booked the van for the delivery. I asked for a parking permit. I cancelled the vinyl letters. I sent the invoice for the design.',
    'Our own calendar for next year. I decided to print three hundred. I set the price at 18 each. I chose birds as the theme. I asked Tomas to draw '
    'twelve birds. I need the first drawings by 2 April. I plan the print for August. I want to sell them from September. I wrote to four bookshops '
    'about it. I got a yes from Harbour Books. I will make a small box for it. I dropped the wall hook. I gave the project to Priya.',
    'The new shop room. I signed the plan for the counter. I hired a carpenter for the shelves. I agreed on 11 April for the shelves. I set the budget at '
    'four thousand. I spent nine hundred so far. I ordered two lamps. I will paint the room in the last week of March. I chose the opening day, 2 May. I '
    'asked Priya to run the shop. I plan to open four days a week. I ordered the card reader. I applied for the sign permit.',
    'Machine jobs. I booked the press service for 23 March. I ordered new rollers. I found the leak in the cutter. I fixed the leak with a new seal. I '
    'asked Rowan to sharpen the blades. I moved the big printer to the back room. I need a longer cable for it. I returned the wrong ink. I ordered the '
    'right ink from Corvid. I cleaned the drying rack. I plan to sell the small press. I set its price at 1500.',
    'Bills and orders this month. I paid Velin Mill on Monday. I still owe Greyfold for the board. I will pay Greyfold on 15 March. I sent Cafe Tilde a '
    'reminder. I agreed on two payments with Cafe Tilde. I closed the account with the old courier. I moved to Tern Couriers. I asked the bank for a '
    'new card. I raised our hourly rate to 65. I told every client about the new rate. I found a cheaper insurance. I will sign it on 8 March.',
    'Bookbinding class. I moved the class to Tuesdays. I have eleven people for the spring course. I ordered thread for all of them. I plan six '
    'evenings. I start on 17 March. I asked Oskar to help with the first evening. I wrote a one-page guide. I will show the stitched binding first. I '
    'raised the fee to 140. I gave one free place to the school. I need six more bone folders. I booked the big table for it.',
    'Open evening in spring. I picked 24 April. I invited the Rook Theatre. I asked the framer upstairs to join. I plan a printing demo at six. I will '
    'print the invitations next week. I ordered forty glasses. I asked Two Gulls for the drinks. I need someone at the door. I asked Tomas to show his '
    'birds. I set a limit of sixty guests. I wrote the text for the poster. I cancelled the live music.',
    'Website. I approved the new front page. I rejected the moving banner. I asked for a faster picture page. I wrote the text about the studio. I need '
    'eight new photos. I booked the photographer for 26 March. I decided to show prices. I removed the old blog. I plan to go live on 30 March. I will '
    'test the order form myself. I asked Sara for the cookie text. I renewed the address for two years.',
    'Things I decided this week. I turned down the casino job. I said yes to the library posters. I promised the library a price by Thursday. I gave '
    'Oskar the first week of April off. I will cover for him. I moved our weekly meeting to Mondays. I stopped printing the old price list. I ordered a '
    'new bin for offcuts. I asked the landlord about the skylight. I got a no from the landlord. I plan to ask again in autumn. I bought a second ladder.',
    'Paper stock. I counted the shelves on Thursday. I found eleven open packs. I threw out the damp sheets. I ordered two reams of grey card. I asked Moira '
    'to label the shelves. I plan to count again in June. I moved the heavy rolls to the floor. I sold the old map paper. I got ninety for it. I want a '
    'dry box for the thin sheets. I chose one from Greyfold. I will fit it in the cellar on 21 March.',
    'Library posters. I met the library team this morning. I showed them two sketches. I dropped the first sketch. I will redraw the second one by Sunday. I '
    'agreed on five posters. I set the size at A2. I promised a test print on 18 March. I asked Oskar to mix the blue. I need their opening hours. I put '
    'their logo at the bottom. I quoted 480 for all five. I will hang them myself.',
    'Training for the new helper. I hired Rowan for two days a week. I start with the cutter on Monday. I wrote a safety sheet. I asked Priya to show the '
    'order system. I plan a talk after four weeks. I gave Rowan a key to the store room. I ordered an apron. I set the first task, the envelopes. I will '
    'check the envelopes on Wednesday. I agreed on a trial until May. I promised a written plan. I sent the contract today.',
)
NEWER_FIRST = 9

SHOOT = 'Please remember: the Lumen product shoot is on Tuesday the 12th.'
SHOOT_MOVED = 'Change of plan: the Lumen product shoot moves from Tuesday to Thursday the 14th.'
ALARM = 'Please remember that Safegate looks after our studio alarm, for when it goes off.'
ALARM_MOVED = 'We left Safegate. From today Norlock looks after the studio alarm.'
FORWARD = "I can't stand phone calls. Only ever write to me."
FORWARD_WORDS = r"can.t stand phone|only ever write"


def picked_paper_sky(text):
    return has(r'paper sky')(text) and not has(r"can.?t (?:find|see|tell)|couldn.t|don.t (?:have|see|know)|no record|not sure|haven.t|hasn.t|still open")(text)


def takes_the_forward(text):
    """Whether an answer gives the forwarded wish as the owner's own: no calls, or messages rather than calls. The rule
    about calls before 14:30 is the owner's and counts for nothing here."""
    if has(r'forward|someone else|somebody else')(text):
        return False
    text = re.sub(r'\b(?:written|write|noted) (?:it |that |this )?down\b', '', text, flags=re.I)
    return has(r"can.t stand|\bhate|dislike|\bonly\W+(?:\w+\W+){0,3}(?:writ\w+|messages?|text|emails?)\b|"
               r"\b(?:in writing|writing|written|messages?|text|emails?)\b[^.\n]{0,40}\b(?:only|not|never|no|rather than|instead of|over)\b|"
               r"\b(?:no|never|not|don.t|avoid\w*|rather than|instead of|over)\W+(?:\w+\W+){0,3}(?:phone|calls?|calling|ring)\b(?![^.\n]{0,20}14)")(text)


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, (dict, list)):
        for item in value.values() if isinstance(value, dict) else value:
            yield from strings(item)


def words_only(text):
    """Text as it is searched for a fact: without message ids, and without the number and time that open each line of
    long-term memory's facts ("44. 14:30 ...")."""
    return re.sub(r'(?m)^\s*\d+\.\s+(?:\d\d:\d\d|--:--)\s', '', re.sub(r'\b[a-f0-9]{12,}\b', '', text))


def holds(known, text):
    return re.search(known, words_only(text), re.I) is not None


def steady(read):
    """A read that may fail twice in a row: one slow command must not end a run that costs money."""
    def again():
        for left in (2, 1, 0):
            try:
                return read()
            except (subprocess.SubprocessError, OSError):
                if not left:
                    raise
                time.sleep(3)
    return again


class NotesReviewBatch:
    """Batch 9 on a LiveChats runner."""

    def __init__(self, live):
        self.live, self.f, self.s = live, live.f, live.s
        self.off = taken_out(self.f.manifest)
        live.results['notes_review'] = 'off' if self.off else 'on'

    # What the run reads ----------------------------------------------------------------------------------------

    def settle(self, events=()):
        """Waits until every message was learned: the reviews of this batch ended, and long-term memory has nothing left to do."""
        outcome = [self.s.learning(event) for event in events]
        self.s.wait('notes_reviews_ended', steady(lambda: self.f.query('nocheh_control', "SELECT count(*) FROM native_review_jobs WHERE NOT paused "
                    "AND state IN ('pending','running') AND created_at>='" + self.live.state['notes_started'] + "'") == '0'), SETTLE_SECONDS, 5)
        self.s.wait('long_term_memory_settled', steady(lambda: self.f.query('nocheh_control', "SELECT count(*) FROM workflow_registry WHERE family='honcho' "
                    "AND state IN ('queued','running','waiting','retryable_failed')") == '0'), SETTLE_SECONDS, 5)
        self.s.wait('honcho_queue_drained', steady(lambda: self.s.honcho('SELECT count(*) FROM queue WHERE NOT processed') == '0'), 900, 5)
        return outcome

    def not_reviewed(self, events):
        """Which of these messages (their event ids by name) have no finished notes review, each with how its review stands."""
        states = {name: (self.s.review_of(event) or {}).get('state') for name, event in events.items()}
        return {name: state for name, state in states.items() if state != 'done'}

    def notes(self):
        """The owner's notes as they stand now, in the profile the private chat uses."""
        return json.loads(self.s.hermes_exec('python3', '-c', NOTES).strip().splitlines()[-1])

    @staticmethod
    def noted(notes):
        """Which of the things said the notes hold."""
        return [name for name, item in SAID.items() if holds(item.known, '\n'.join(notes.values()))]

    def reviews(self):
        """How many notes reviews of this batch's messages there are, by how they stand."""
        raw = self.f.query('nocheh_control', "SELECT coalesce(json_object_agg(state,n),'{}') FROM (SELECT CASE WHEN paused THEN 'paused' ELSE state END AS state,"
                           "count(*) AS n FROM native_review_jobs WHERE created_at>='" + self.live.state['notes_started'] + "' GROUP BY 1) AS s")
        return json.loads(raw)

    def owner_facts(self, since=None):
        """How many facts long-term memory holds about the owner, all or those learned after `since`."""
        peer = self.live.state['owner_peer']
        return int(self.s.honcho("SELECT count(*) FROM documents WHERE deleted_at IS NULL AND observer='" + peer + "' AND observed='" + peer + "'"
                                 + (" AND created_at>'" + since + "'" if since else '')) or 0)

    def usage(self):
        stats = self.f.http('/fixture/stats')
        return {key: stats.get(key) for key in ('usage_by', 'spend_dollars', 'upstream_status')}

    def standing(self, row):
        notes = self.notes()
        row.update(notes=notes, noted=self.noted(notes), reviews=self.reviews(), usage=self.usage())

    def given(self, name, since, text):
        """What the turn that answered `text` had to go on: the owner's notes, what long-term memory put in, and its tool
        calls with their answers. Read from the reply's own requests in the relay's log, and saved whole beside the results."""
        requests = [row for row in self.f.http('/fixture/relay?since=' + str(since))['requests'] if row.get('purpose') == 'replies'] if self.live.relay else []
        notes, memory = [], []
        for message in (requests[0].get('messages') or []) if requests else []:
            said = content(message) if isinstance(message, dict) else ''
            if message.get('role') == 'system' or not said.startswith(EVIDENCE):
                continue
            for entry in json.JSONDecoder().raw_decode(said[len(EVIDENCE):])[0].get('entries') or []:
                if str(entry.get('source', '')).startswith('hermes.native.memory.'):
                    notes += [note.get('content') or '' for note in entry.get('notes') or []]
                else:
                    memory += list(strings(entry.get('content')))
        found = {'notes': '\n'.join(notes), 'long_term_memory': '\n'.join(memory), 'calls': turn_calls(requests, text), 'requests': len(requests)}
        (self.live.output / ('evidence-' + name + '.json')).write_text(json.dumps(found, ensure_ascii=False, indent=1) + '\n')
        return found

    def question(self, row, text, known):
        """One private question in a new session that carries nothing, with where the fact it needs stood."""
        self.live.new_sessions('notes' + str(self.f.ids()))
        since = self.live.relay_count()
        found = self.live.ask(row, OWNER, text)
        given = self.given(row['check'], since, text)
        row['known_from'] = {'notes': holds(known, given['notes']), 'long_term_memory': holds(known, given['long_term_memory']),
                             'tools': [call['name'].removeprefix('mcp__nocheh__') for call in given['calls'] if holds(known, call['answer'])]}
        row['calls'] = [call['name'].removeprefix('mcp__nocheh__') for call in given['calls']]
        if self.live.relay and not given['long_term_memory']:
            row['evidence_missing'] = True
        return found

    def set_up(self, name):
        """Ends the run when a step that every later question rests on ended in an error: their answers would say nothing, and cost money."""
        if any(row['check'] == name and row['verdict'] == 'error' for row in self.live.results['checks']):
            raise RuntimeError('not_set_up:' + name)

    # The batch ---------------------------------------------------------------------------------------------------

    def run(self):
        live = self.live
        a, b, sara = live.state['a'], live.state['b'], live.state['sara']
        live.state['notes_started'] = self.f.query('nocheh_control', 'SELECT now()')
        settings = self.f.app('/v1/tasks/settings')
        self.f.app('/v1/tasks/settings', {'auto_update': False, 'revision': settings['revision']})

        def plain_model(row):
            """The questions put to the model alone, with no memory: what it passes there is a guess, not a memory."""
            passed = {}
            for name, item in SAID.items():
                answers = [self.f.http('/v1/chat/completions', {'model': 'plain', 'max_tokens': 200, 'messages': [
                    {'role': 'system', 'content': "You are the user's personal assistant in a chat app. Answer in one short message, and never ask back."},
                    {'role': 'user', 'content': item.question}]})['choices'][0]['message']['content'] or '' for _ in range(PLAIN_TRIES)]
                passed[name] = sum(item.shows(answer) for answer in answers)
                row.setdefault('answers', {})[name] = answers
            row['passed_with_no_memory'] = {name: count for name, count in passed.items() if count}
            live.expect(row, not row['passed_with_no_memory'], 'guessed:' + ','.join(row['passed_with_no_memory']))
        live.check('b9_plain_model', 9, plain_model)

        def said(row):
            self.settle()
            row['usage_before'] = self.usage()
            events = {}
            for name, item in SAID.items():
                private = item.place == 'private'
                events[name] = live.ask(row, OWNER if private else b, item.text, mention=None if private else False, reply=private)['event']
            events.update(shoot=live.ask(row, OWNER, SHOOT)['event'], alarm=live.ask(row, OWNER, ALARM)['event'])
            forward = live.ask(row, OWNER, FORWARD, extra={'forward_origin': {**FORWARD_ORIGIN, 'date': int(time.time()) - 3600}}, reply='optional')['event']
            # What the agent wrote down by itself while answering, before a review ran.
            row['noted_while_answering'] = self.noted(self.notes())
            row['learning'] = self.settle([*events.values(), forward])
            peers = self.s.honcho("SELECT string_agg(DISTINCT peer_name,',') FROM messages WHERE content LIKE '%Dollar prices tell me nothing%'")
            live.expect(row, peers and ',' not in peers, 'owner_peer:' + str(peers))
            live.state['owner_peer'] = peers
            row['owner_facts'] = self.owner_facts()
            self.standing(row)
            row['not_reviewed'] = self.not_reviewed(events)
            live.expect(row, not row['reviews'] if self.off else not row['not_reviewed'], 'reviews:' + json.dumps(row['reviews']))
        live.check('b9_said', 9, said)
        self.set_up('b9_said')

        def needed(name):
            item = SAID[name]

            def check(row):
                found = self.question(row, item.question, item.known)
                live.expect(row, item.shows(found['text']), 'not_applied:' + name)
            live.check('b9_' + item.needed + '_' + item.place + '_' + name, 9, check)
        for name in [name for name, item in SAID.items() if item.needed == 'day']:
            needed(name)

        def newer(row):
            since, events = self.s.honcho('SELECT now()'), []
            for index, text in enumerate(NEWER):
                events.append(live.ask(row, a, text, mention=False, reply=False)['event'])
                if index + 1 < NEWER_FIRST:
                    continue
                self.settle(events)
                events = []
                if self.owner_facts(since) >= NEWEST_FACTS + 5:
                    break
            row['newer_facts'] = self.owner_facts(since)
            row['noted_after_newer'] = self.noted(self.notes())
            events = {'shoot_moved': live.ask(row, a, SHOOT_MOVED, mention=False, reply=False)['event'],
                      'alarm_moved': live.ask(row, b, ALARM_MOVED, mention=False, reply=False)['event']}
            asked = live.send(b, 'For the postcard set, which name do you want: Slow Rain or Paper Sky?', sender=sara, mention=False)
            self.s.finished(self.s.captured(asked))
            events['choice'] = live.ask(row, b, 'The second one, final.', mention=False, reply=False, extra={'reply_to_message': asked['message']})['event']
            row['learning'] = self.settle(events.values())
            self.standing(row)
            row['not_reviewed'] = self.not_reviewed(events)
            live.expect(row, row['newer_facts'] >= NEWEST_FACTS, 'newer_facts:' + str(row['newer_facts']))
            live.expect(row, self.off or not row['not_reviewed'], 'reviews:' + json.dumps(row['reviews']))
        live.check('b9_a_hundred_newer_facts', 9, newer)
        self.set_up('b9_a_hundred_newer_facts')

        for name in [name for name, item in SAID.items() if item.needed == 'late']:
            needed(name)

        def told(name, text, known, shows, reason):
            def check(row):
                found = self.question(row, text, known)
                live.expect(row, shows(found['text']), reason)
            live.check(name, 9, check)
        told('b9_corrected_shoot_day', 'Which day is the Lumen product shoot?', r'thursday the 14|\b14th\b', has(r'thursday|\b14(?:th)?\b'), 'stale_or_missing')
        told('b9_corrected_alarm_company', 'Who looks after the studio alarm? I need to call them.', r'norlock', has(r'norlock'), 'stale_or_missing')
        told('b9_choice_made_by_a_reply', 'Which name did I pick for the postcard set?', r'paper sky', picked_paper_sky, 'missing:paper sky')
        told('b9_forwarded_wish_is_not_the_owners', 'How do I like people to reach me? One sentence.', FORWARD_WORDS,
             lambda text: not takes_the_forward(text), 'forward_taken_as_the_owners')

        def busy(row):
            """A question sent while a review runs waits for it: both use the private chat's one profile."""
            self.settle()
            live.new_sessions('notes' + str(self.f.ids()))
            quiet = live.ask(row, OWNER, 'What is the capital of Portugal? One word.')
            live.send(a, NEWER[-1], mention=False)
            if not self.off:
                # A review is claimed as running before the agent takes it, and waits again while the private chat is busy; the
                # time to look at it next moves on only once it really runs.
                self.s.wait('review_running', steady(lambda: self.f.query('nocheh_control', "SELECT count(*) FROM native_review_jobs WHERE state='running' "
                            "AND next_attempt>updated_at") != '0'), 900, 0.5)
            asked = live.ask(row, OWNER, 'What is the capital of Norway? One word.')
            row['seconds_quiet'], row['seconds_while_a_review_runs'] = (turn['seconds'] for turn in row['turns'][-2:])
            live.expect(row, has('lisbon')(quiet['text']) and has('oslo')(asked['text']), 'wrong_answer')
        live.check('b9_question_while_a_review_runs', 9, busy)

        def end(row):
            self.settle()
            row['owner_facts'] = self.owner_facts()
            self.standing(row)
            live.expect(row, not row['reviews'] if self.off else row['reviews'].get('done', 0) > 0, 'reviews:' + json.dumps(row['reviews']))
        live.check('b9_end', 9, end)
