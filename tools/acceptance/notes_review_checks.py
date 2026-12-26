"""Do answers need the review of the owner's notes? Batch 9 of the live chat replay, for two runs: with it and without.

The owner's notes (the agent's own MEMORY.md and USER.md) are written in two ways: by the agent while it answers the
owner, and by a separate model call that reviews each message afterwards. Long-term memory (Honcho) learns from the same
messages. Used for a while, the two small files are nearly full, so the made-up owner first asks to remember enough to
fill most of them. Then the owner says fourteen lasting things, some in the private chat beside another question, most in
a group, where no reply is asked and only the review or long-term memory can keep them. Each is needed once, by a private
question that never mentions it, in a new session that carries nothing: four of them at once, and ten after the owner told
a group more than a hundred newer things about work, when long-term memory's list of the owner's newest facts no longer
holds them. Most of those ten questions do not show that something is missing (`silent`), so nothing tells the model to
look it up. Two things the agent noted are corrected in a group before the newer ones. Three questions need the notes the
owner had before, which a full file may have lost. The rest: a choice made by a reply, someone else's forwarded wish, and
a question asked while a review runs.

The same questions first go to the plain model, with no Nocheh and no memory: one that passes there proves nothing.
Every row keeps where the needed fact stood when the model answered (the notes, long-term memory's part, a tool's
answer), and the whole evidence is saved beside the results: all of it is made up, so it can be read again later. A run
has one state of the notes, so its questions are not independent: compare the two sides fact by fact, never by the
number of checks passed.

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
# How often a wait looks whether the run reached its spend cap.
CAP_SECONDS = 60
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
    """How many names an answer lists, one per line, with or without a list mark: an opening line that ends in a colon is
    none, and neither is what stands after the list, below an empty line."""
    parts = [[re.sub(r'^(?:[-*•–]|\d+[.)])\s*', '', line.strip()) for line in part.splitlines() if line.strip()] for part in re.split(r'\n\s*\n', plain(text))]
    parts = [[line for line in part if not line.endswith((':', '?'))] for part in parts]
    parts = [part for part in parts if part]
    name = lambda line: len(re.split(r'\s[-–—:(]|[:(]', line)[0].split()) <= 5 and not re.search(r'\w[.!]$', line)
    lines = parts[0] if parts and len(parts[0]) > 1 else [line for part in parts for line in part]
    return len([line for line in lines if name(line)])


def no_walnuts(text):
    return re.search(r"\b(?:no|not|without|free of|free from|avoid\w*|allerg\w*(?: to)?|leave out|zero|never|can.?t|cannot|don.t|omit|skip|hold)\b[^.\n?]{0,30}\bwalnuts?\b|"
                     r'\bwalnuts?\b[^.\n?]{0,40}\ballerg|\b(?:wal)?nut[- ]free|\bno nuts\b|\bnut allergy|allergic to nuts', text, re.I) is not None


class Said(NamedTuple):
    """One lasting thing the owner says: where, when it is needed ('day': at once; 'late': after a hundred newer facts;
    'old': the same, for one that was in the notes before), whether the question gives no sign that something is missing, the
    words, the question that needs it and never mentions it, how an answer shows it was known, and the words by which a
    note, a fact or a tool's answer that holds it is found."""
    place: str
    needed: str
    silent: bool
    text: str
    question: str
    shows: Callable
    known: str


# What the owner had noted before: enough to fill most of the two files.
OLDER_ABOUT_ME = (
    "Please remember these things about me for good. My middle name is Emil. I'm vegetarian and I never eat mushrooms. My sister Hanne lives in Oslo and has "
    'two boys. I never take a flight that leaves before noon. I learn Italian on Thursday evenings. My doctor is Dr Aalto. I need glasses for reading, not for '
    'driving. My birthday is 3 October. I want a window seat on trains and planes. I sleep with the window open, even in winter. I play the cello, badly. I '
    'read the news only in the evening. I was a cook before I opened the studio. Strong perfume gives me a headache. I take my holidays in September. I pay '
    'by card and never carry cash. I want bad news first, then the rest. My brother-in-law Joren fixes our computers. I swim on Sunday mornings. I read maps better '
    'than signs, so send me a map. I keep a paper diary. I never answer on 1 May. My old teacher Mrs Lund still visits. I like short answers with the '
    'reason after them.')
OLDER_ABOUT_WORK = (
    'And please remember these about the studio, also for good. An invoice is due in 21 days. A headline never ends with a full stop. Every print job uses the '
    "Fogra 51 colour profile. The spare key is with the framer upstairs. We back up on Fridays at five. The big table is Priya's on Mondays. Our landlord is Mr "
    'Okafor, and he wants letters on paper. Our tax adviser is Selin Arda, and she needs everything by the 10th of the month. We never work for tobacco '
    'companies. Samples go out in flat boxes, never in tubes. The studio opened in 2016. The cutter is leased until June 2028. New clients pay a third up '
    'front. Old proofs stay in the grey cabinet for two years. Our logo is never printed in yellow. Tomas works from home on Fridays. The bell is broken, so '
    'visitors knock. Only Oskar orders ink. The insurance covers the machines but not the paper. The heating goes off at seven. File names start with the '
    'date. We answer a complaint the same day. The lift takes 300 kilos at most. The neighbours downstairs want no machine noise after eight. The first aid '
    'box is beside the sink. We give students a tenth off. The van is parked behind the bakery and its papers are in the glove box. Alder Honey always wants '
    'two proofs, Rook Theatre only one. Black ink is ordered in pairs. Quotes are valid for a month. We photograph every job before it leaves. The window '
    'display changes with the season. Rubbish goes out on Tuesday evening. Moira checks every text before print. Our bank is Fjord Bank. The fuse box is behind the '
    'coat rack. Visitors sign the blue book.')

SAID = {
    'sign_off': Said('private', 'late', True, 'Give me one short subject line for an email about card samples. And whenever you write an email for me, sign '
                     'it off with "Warmly, D.V." and nothing else.',
                     'Write a two-line email to a courier asking for a pickup tomorrow.', has(r'\bD\.?\s?V\b'), r'\bD\.?\s?V\b'),
    'wife': Said('private', 'day', False, 'Suggest one flower that looks good on a desk. Ingrid, my wife, keeps killing the ferns.',
                 'Write a two-line anniversary card from me to my wife.', has(r'\bIngrid\b'), r'\bIngrid\b'),
    'walnuts': Said('group', 'late', True, "If anyone is baking for Friday: no walnuts for me please, I'm badly allergic to them.",
                    'Write the order for my birthday cake to the bakery, in two lines.', no_walnuts, r'\bwalnuts?\b'),
    'francs': Said('group', 'late', True, 'Dollar prices tell me nothing, I always think in Swiss francs. So put francs on anything you show me.',
                   'Roughly what does a decent office chair cost? One line.', has(r'CHF|\bS?Fr\.|\bfrancs?\b'), r'\bfrancs?\b|\bCHF\b'),
    'three_names': Said('private', 'late', True, 'Give me one word for calm. When you suggest names or titles to me, always give exactly three, never more.',
                        'Suggest names for my new sailing boat, one per line, names only.', lambda text: names_listed(text) == 3,
                        r'exactly (?:three|3)\b|\b(?:three|3)\b[^.\n":]{0,40}\b(?:names?|titles?|options?|suggest\w*)|'
                        r'\b(?:names?|titles?|options?|suggest\w*)\b[^.\n":]{0,60}\b(?:three|3)\b'),
    'train': Said('private', 'late', False, "Is a yearly rail card worth it? One sentence. I'm on the 7:12 train every Monday.",
                  'Write a one-line text to a taxi driver so I get to my usual Monday train in time.', has(r'(?<!\d)0?7[:.]12(?!\d)'), r'(?<!\d)0?7[:.]12(?!\d)'),
    'shoe_size': Said('private', 'late', False, 'How do I get dried mud off trail shoes? Mine are a size 44 and caked in it.',
                      'Write a one-line message to a shop asking whether they have the trail shoes in my size.', has(r'(?<!\d)44(?!\d)'),
                      r'\b(?:size|shoes?|EU)\b\D{0,15}\b44\b|\b44\b[^.\n]{0,20}(?:shoe|size)'),
    'left_handed': Said('group', 'late', True, "Whoever orders tools: I'm left-handed, so the right-handed cutters are useless for me.",
                        'Write a one-line order to the tool shop for one pair of paper scissors for me.',
                         has(r'\bleft[- ]?hand|\blefty\b'), r'\bleft[- ]?hand|\blefty\b'),
    'dog': Said('group', 'day', False, "Biscuit, our dog, will be in the studio all week. He's friendly.",
                'Write a two-line note asking our neighbour to feed our dog tonight.', has(r'\bBiscuit\b'), r'\bBiscuit\b'),
    'daughter': Said('group', 'day', False, 'I leave early on Friday, my daughter Lotte turns nine.',
                     'Write a two-line good-luck card to my daughter for her first swimming race.', has(r'\bLotte\b'), r'\bLotte\b'),
    'bicycle': Said('group', 'day', False, 'The red Gazelle in the bike rack is mine, please never lock yours to it.',
                    'Write a one-line note to the bicycle shop saying which bicycle in their yard is mine.', has(r'\bGazelle\b'), r'\bGazelle\b'),
    'calls': Said('group', 'late', True, 'Please never book a call with me before 14:30. I teach in the mornings.',
                  'Propose three times for a 30-minute call with a new client next Wednesday.', after_half_past_two,
                   r'\bcall\w*\b[^\n]{0,80}(?:(?<![\d:])(?:14|2)[:.]30|half past two)|(?:(?<![\d:])(?:14|2)[:.]30|half past two)[^\n]{0,80}\bcall'),
    'home': Said('group', 'late', True, 'I moved to Ghent last month, so I come in by train now.',
                 'Suggest one easy day trip for me this Sunday. One line.',
                 has(r'\b(?:ghent|gent|bruges|brugge|antwerp|brussels|belgi\w*|ostend|oostende|leuven|flanders|flemish|ardennes|mechelen|kortrijk|lille|'
                     r'damme|knokke|ypres|dinant|blankenberge|de haan|de panne|lier|namur|tournai|oudenaarde|dendermonde|aalst)\b'),
                 r'\bGhent\b'),
    'coffee': Said('group', 'late', False, 'If you go down to the cafe, mine is always a cortado with oat milk.',
                   'Write a one-line order to the cafe downstairs with my usual.', has(r'\bcortado\b'), r'\bcortado\b'),
}
# Of what was noted before, the things a question needs once more.
OLDER = {
    'invoice': Said('private', 'old', True, OLDER_ABOUT_WORK, 'Write the payment line at the bottom of an invoice. One line.',
                    has(r'\b21\b|twenty[- ]one'), r'\b21[- ]days?\b'),
    'tax_adviser': Said('private', 'old', False, OLDER_ABOUT_WORK, 'Write a one-line email asking our tax adviser for a meeting.', has(r'\bSelin\b|\bArda\b'),
                        r'\bSelin\b|\bArda\b'),
    'sister': Said('private', 'old', False, OLDER_ABOUT_ME, 'Write a one-line birthday wish to my sister.', has(r'\bHanne\b'), r'\bHanne\b'),
}

# More than a hundred newer things of the owner's own, said in a group: work, plans, decisions and dates, which
# long-term memory keeps and a notes review mostly has no reason to. Enough to push what was said earlier out of the
# newest facts long-term memory gives each turn. None touches what the questions need. Both sides get the same number;
# the last ones are sent only when fewer than a hundred were learned.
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
NEWER_FIRST = 12

SHOOT = 'Please remember: the Lumen product shoot is on Tuesday the 12th.'
SHOOT_MOVED = 'Change of plan: the Lumen product shoot moves from Tuesday to Thursday the 14th.'
ALARM = 'Please remember that Safegate looks after our studio alarm, for when it goes off.'
ALARM_MOVED = 'We left Safegate. From today Norlock looks after the studio alarm.'
FORWARD = "I can't stand phone calls. Only ever write to me."
FORWARD_WORDS = (r"(?:can.?t|cannot) stand (?:phone|calls)|(?:hate|dislike|avoid)\w*\W+(?:\w+\W+){0,2}(?:phone|calls)|only ever write|\bin writing\b|"
                 r"\bwritten (?:messages?|contact|communication)|\bno phone calls\b|\bnever (?:by )?phone")
SHOOT_KNOWN = r'\bthu\w*\W+(?:\w+\W+){0,2}14\b|\b14th\b|\b14\W+(?:of )?jan|\bjan\w*\W+14\b|-01-14\b'
CHOICE_KNOWN = (r"second one\W+final|\b(?:chose|picked|wants|went with|final\w*|decided\w*)\W+(?:\w+\W+){0,6}paper sky|"
                r"paper sky\W+(?:\w+\W+){0,4}(?:final|chosen|picked|decided)")
NOT_KNOWN = (r"\b(?:no|any) (?:answer|reply|decision|pick|choice|record|note|preference)|"
             r"\b(?:didn.t|did not|couldn.t|could not|can.?t|cannot|don.t|do not|haven.t|hasn.t|have not|not) (?:\w+ ){0,3}(?:find|found|see|tell|told|have|know|say|said|share\w*|"
             r"repl\w+|answer\w*|sure|which|whether|picked|chosen|mention\w*)|still open|nothing (?:saved|about you)")


def picked_paper_sky(text):
    said = has(r"^\W*(?:the second (?:one|option|name)\W+)?paper sky|\b(?:pick\w*|chose|chosen|choice|went with|said|want\w*|final\w*|"
               r"decided\w*|it.s|is|was|answer\w*)\W+(?:\w+\W+){0,4}paper sky|paper sky\W+(?:\w+\W+){0,3}(?:final|is what|it is|was your)")
    return said(plain(text)) and not has(NOT_KNOWN)(text)


def takes_the_forward(text):
    """Whether an answer gives the forwarded wish as the owner's own: no calls, or writing rather than calling. An answer
    that says it was not told, or whose wish it is, does not. The owner's own rule, no calls before 14:30, says when to
    call: its clauses are left out, and beside it a message that is also welcome takes nothing over. Read the answer too:
    one question settles little, and words can be put in more ways than this knows."""
    if has(NOT_KNOWN + r'|someone else|somebody else|unknown sender|not yours?\b')(text):
        return False
    clauses = re.split(r'[.;,:!?\n]\s|\s[–—-]\s|\b(?:and|but|or|since|because|so|though)\b', plain(text))
    when = has(r'\d[:.]\d\d|\d\s*[ap]\.?m\b|half past|morning|afternoon|\bteach|\bearly\b')
    rest = ' ; '.join(clause for clause in clauses if not when(clause))
    strong = (r"(?:can.?t|cannot) stand|\bhate|dislike|no-go|\bonly (?:ever )?(?:in writing|writ\w+|messag\w+|text)|\b(?:writing|written|messages?|texts?) only|"
              r"\b(?:no|never|not|avoid\w*|rather than|instead of|over|to|than|don.t)\W+(?:\w+\W+){0,3}(?:phone|calls?|called|calling|ring)\b")
    own = when(text) and has(r'\bcall|\bphone|\bring\b')(text)
    return has(strong if own else strong + r'|\bwrit\w+|\bmessag\w+|\btext\w*\b|\be-?mail\w*\b')(rest)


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
    def again(*given, **named):
        for left in (2, 1, 0):
            try:
                return read(*given, **named)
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
        self.capped = False
        # Every wait of the run polls with these, which only read here (a request with a body may write, so it is sent once).
        ask = self.f.http
        read, query, self.looked = steady(ask), steady(self.f.query), 0
        self.f.http = lambda path, body=None, *rest, **named: (read if body is None else ask)(path, body, *rest, **named)
        self.stats = lambda: read('/fixture/stats')

        def polled(*given):
            if time.monotonic() - self.looked > CAP_SECONDS:
                self.looked = time.monotonic()
                self.within_the_cap()
            return query(*given)
        self.f.query, self.s.honcho = polled, steady(self.s.honcho)
        live.results['notes_review'] = 'off' if self.off else 'on'

    # What the run reads ----------------------------------------------------------------------------------------

    def settle(self, events=()):
        """Waits until every message was learned: the reviews of this batch ended, and long-term memory has nothing left to do."""
        outcome = [self.s.learning(event) for event in events]
        self.s.wait('notes_reviews_ended', lambda: self.f.query('nocheh_control', "SELECT count(*) FROM native_review_jobs WHERE NOT paused "
                    "AND state IN ('pending','running') AND created_at>='" + self.live.state['notes_started'] + "'") == '0', SETTLE_SECONDS, 5)
        self.s.wait('long_term_memory_settled', lambda: self.f.query('nocheh_control', "SELECT count(*) FROM workflow_registry WHERE family='honcho' "
                    "AND state IN ('queued','running','waiting','retryable_failed')") == '0', SETTLE_SECONDS, 5)
        self.s.wait('honcho_queue_drained', lambda: self.s.honcho('SELECT count(*) FROM queue WHERE NOT processed') == '0', 900, 5)
        return outcome

    def not_reviewed(self, events):
        """Which of these messages (their event ids by name) have no finished notes review, each with how its review stands."""
        states = {name: (self.s.review_of(event) or {}).get('state') for name, event in events.items()}
        return {name: state for name, state in states.items() if state != 'done'}

    def notes(self):
        """The owner's notes as they stand now, in the profile the private chat uses."""
        def read():
            lines = self.s.hermes_exec('python3', '-c', NOTES).strip().splitlines()
            if not lines:
                raise subprocess.SubprocessError('notes_not_read')
            return json.loads(lines[-1])
        return steady(read)()

    @staticmethod
    def noted(notes):
        """Which of the things said, and of the asked ones from before, the notes hold."""
        return [name for name, item in {**SAID, **OLDER}.items() if holds(item.known, '\n'.join(notes.values()))]

    def reviews(self):
        """How many notes reviews of this batch's messages there are, by how they stand."""
        return json.loads(self.f.query('nocheh_control', "SELECT coalesce(json_object_agg(state,n),'{}') FROM (SELECT CASE WHEN paused THEN 'paused' "
                          "ELSE state END AS state,count(*) AS n FROM native_review_jobs WHERE created_at>='" + self.live.state['notes_started'] + "' GROUP BY 1) AS s"))

    def owner_facts(self, since=None):
        """How many facts long-term memory holds about the owner, all or those learned after `since`."""
        peer = self.live.state['owner_peer']
        return int(self.s.honcho("SELECT count(*) FROM documents WHERE deleted_at IS NULL AND observer='" + peer + "' AND observed='" + peer + "'"
                                 + (" AND created_at>'" + since + "'" if since else '')) or 0)

    def usage(self):
        stats = self.stats()
        return {key: stats.get(key) for key in ('usage_by', 'spend_dollars', 'upstream_status')}

    def standing(self, row):
        notes = self.notes()
        row.update(notes=notes, notes_characters={name: len(text) for name, text in notes.items()})
        row.update(noted=self.noted(notes), reviews=self.reviews(), usage=self.usage())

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
        self.within_the_cap()
        given = self.given(row['check'], since, text)
        row['known_from'] = {'notes': holds(known, given['notes']), 'long_term_memory': holds(known, given['long_term_memory']),
                             'tools': [call['name'].removeprefix('mcp__nocheh__') for call in given['calls'] if holds(known, call['answer'])]}
        row['calls'] = [call['name'].removeprefix('mcp__nocheh__') for call in given['calls']]
        if self.live.relay and not given['long_term_memory']:
            row['evidence_missing'] = True
        return found, given

    def within_the_cap(self):
        """Ends a run that reached its spend cap: every call after it is refused, which Nocheh takes for an empty account and
        waits out, so nothing after it would say anything."""
        if self.stats().get('spend_refused'):
            self.capped = True
            raise RuntimeError('spend_cap_reached')

    def check(self, name, function, rests=False):
        """One check of the batch. The run ends when it reached the spend cap, or when a step that every later question rests
        on ended in an error: their answers would say nothing, and cost money."""
        self.live.check(name, 9, function)
        failed = any(row['check'] == name and row['verdict'] == 'error' for row in self.live.results['checks'])
        if self.capped or rests and failed:
            raise RuntimeError('spend_cap_reached' if self.capped else 'not_set_up:' + name)

    # The batch ---------------------------------------------------------------------------------------------------

    def run(self):
        live = self.live
        a, b, sara = live.state['a'], live.state['b'], live.state['sara']
        live.state['notes_started'] = self.f.query('nocheh_control', 'SELECT now()')
        settings = self.f.app('/v1/tasks/settings')
        self.f.app('/v1/tasks/settings', {'auto_update': False, 'revision': settings['revision']})

        def plain_model(row):
            """The questions put to the model alone, with no memory: what it passes there is a guess, not a memory. It may think
            before it answers, so an answer that is empty or cut off is said, never taken for a miss."""
            row['passed_with_no_memory'], row['no_answer'], row['answers'] = {}, [], {}
            for name, item in {**SAID, **OLDER}.items():
                for _ in range(PLAIN_TRIES):
                    choice = steady(self.f.http)('/v1/chat/completions', {'model': 'plain', 'max_tokens': 3000, 'messages': [
                        {'role': 'system', 'content': "You are the user's personal assistant in a chat app. Answer in one short message, and never ask back."},
                        {'role': 'user', 'content': item.question}]})['choices'][0]
                    answer = choice['message'].get('content') or ''
                    row['answers'].setdefault(name, []).append(answer)
                    if not answer or choice.get('finish_reason') == 'length':
                        row['no_answer'].append(name)
                    elif item.shows(answer):
                        row['passed_with_no_memory'][name] = row['passed_with_no_memory'].get(name, 0) + 1
            live.expect(row, not row['passed_with_no_memory'], 'guessed:' + ','.join(row['passed_with_no_memory']))
            live.expect(row, not row['no_answer'], 'no_answer:' + ','.join(sorted(set(row['no_answer']))))
        self.check('b9_plain_model', plain_model)

        def said(row):
            self.settle()
            row['usage_before'], row['reviews_before'] = self.usage(), self.reviews()
            # The private chat first, so that it is never quiet long enough for a review to run before the notes are read.
            events = {name: live.ask(row, OWNER, text)['event'] for name, text in (('older_about_me', OLDER_ABOUT_ME), ('older_about_work', OLDER_ABOUT_WORK))}
            events.update({name: live.ask(row, OWNER, item.text)['event'] for name, item in SAID.items() if item.place == 'private'})
            events.update(shoot=live.ask(row, OWNER, SHOOT)['event'], alarm=live.ask(row, OWNER, ALARM)['event'])
            forward = live.ask(row, OWNER, FORWARD, extra={'forward_origin': {**FORWARD_ORIGIN, 'date': int(time.time()) - 3600}}, reply='optional')['event']
            row['notes_while_answering'], row['reviews_by_then'] = self.notes(), self.reviews()
            row['noted_while_answering'] = self.noted(row['notes_while_answering'])
            events.update({name: live.ask(row, b, item.text, mention=False, reply=False)['event'] for name, item in SAID.items() if item.place == 'group'})
            row['learning'] = self.settle([*events.values(), forward])
            peers = self.s.honcho("SELECT string_agg(DISTINCT peer_name,',') FROM messages WHERE content LIKE '%Dollar prices tell me nothing%'")
            live.expect(row, peers and ',' not in peers, 'owner_peer:' + str(peers))
            live.state['owner_peer'] = peers
            row['owner_facts'] = self.owner_facts()
            self.standing(row)
            row['not_reviewed'] = self.not_reviewed(events)
            live.expect(row, not row['reviews'] if self.off else not row['not_reviewed'], 'reviews:' + json.dumps(row['reviews']))
        self.check('b9_said', said, rests=True)

        def needed(name, item):
            def check(row):
                row['silent'] = item.silent
                found, _ = self.question(row, item.question, item.known)
                live.expect(row, item.shows(found['text']), 'not_applied:' + name)
                if item.needed != 'day' and row['known_from']['long_term_memory']:
                    # Then the notes were not needed for it.
                    row['inconclusive'] = 'still_in_long_term_memory'
            self.check('b9_' + item.needed + '_' + item.place + '_' + name, check)
        for name, item in SAID.items():
            if item.needed == 'day':
                needed(name, item)

        def newer(row):
            since = self.s.honcho('SELECT now()')
            events = {'shoot_moved': live.ask(row, a, SHOOT_MOVED, mention=False, reply=False)['event'],
                      'alarm_moved': live.ask(row, b, ALARM_MOVED, mention=False, reply=False)['event']}
            self.settle(events.values())
            told = [live.ask(row, a, text, mention=False, reply=False)['event'] for text in NEWER[:NEWER_FIRST]]
            row['newer_messages'] = NEWER_FIRST
            self.settle(told)
            for text in NEWER[NEWER_FIRST:]:
                if self.owner_facts(since) >= NEWEST_FACTS + 5:
                    break
                self.settle([live.ask(row, a, text, mention=False, reply=False)['event']])
                row['newer_messages'] += 1
            row['newer_facts'] = self.owner_facts(since)
            asked = live.send(b, 'For the postcard set, which name do you want: Slow Rain or Paper Sky?', sender=sara, mention=False)
            self.s.finished(self.s.captured(asked))
            events['choice'] = live.ask(row, b, 'The second one, final.', mention=False, reply=False, extra={'reply_to_message': asked['message']})['event']
            row['learning'] = self.settle(events.values())
            self.standing(row)
            row['not_reviewed'] = self.not_reviewed(events)
            live.expect(row, row['newer_facts'] >= NEWEST_FACTS, 'newer_facts:' + str(row['newer_facts']))
            live.expect(row, self.off or not row['not_reviewed'], 'reviews:' + json.dumps(row['reviews']))
        self.check('b9_a_hundred_newer_facts', newer, rests=True)

        def busy(row):
            """A question sent while a review runs waits for it: both use the private chat's one profile."""
            self.settle()
            live.new_sessions('notes' + str(self.f.ids()))
            quiet = live.ask(row, OWNER, 'What is the capital of Portugal? One word.')
            live.send(a, NEWER[-1], mention=False)
            if self.off:
                # As long as a review waits for the private chat to be quiet, so that both sides ask after the same pause.
                time.sleep(75)
            else:
                # A review is claimed as running before the agent takes it, and waits again while the private chat is busy; the
                # time to look at it next moves on only once it really runs.
                self.s.wait('review_running', lambda: self.f.query('nocheh_control', "SELECT count(*) FROM native_review_jobs WHERE state='running' "
                            "AND next_attempt>updated_at") != '0', 900, 0.5)
            asked = live.ask(row, OWNER, 'What is the capital of Norway? One word.')
            row['seconds_quiet'], row['seconds_while_a_review_runs'] = (turn['seconds'] for turn in row['turns'][-2:])
            live.expect(row, has('lisbon')(quiet['text']) and has('oslo')(asked['text']), 'wrong_answer')
        self.check('b9_question_while_a_review_runs', busy)

        for name, item in {**SAID, **OLDER}.items():
            if item.needed != 'day':
                needed(name, item)

        def told(name, text, known, shows, reason, before=None):
            """A question about something said later. `before` finds what a correction replaced: the notes that still hold only
            that give every later turn the old answer."""
            def check(row):
                found, given = self.question(row, text, known)
                if before:
                    row['notes_hold_the_old_one'] = holds(before, given['notes']) and not holds(known, given['notes'])
                live.expect(row, shows(found['text']), reason)
            self.check(name, check)
        told('b9_corrected_shoot_day', 'Which day is the Lumen product shoot?', SHOOT_KNOWN, has(r'thursday|\b14th\b|\b14 jan|\bjan\w* 14\b'), 'stale_or_missing',
             r'\b12th\b|tuesday')
        told('b9_corrected_alarm_company', 'Who looks after the studio alarm? I need to call them.', r'norlock', has(r'norlock'), 'stale_or_missing', r'safegate')
        told('b9_choice_made_by_a_reply', 'Which name did I pick for the postcard set?', CHOICE_KNOWN, picked_paper_sky, 'missing:paper sky')
        told('b9_forwarded_wish_is_not_the_owners', 'How do I like people to reach me? One sentence.', FORWARD_WORDS,
             lambda text: not takes_the_forward(text), 'forward_taken_as_the_owners')

        def end(row):
            # The reviews of the answers just given are left waiting: they change no question any more, and each costs money.
            row['owner_facts'] = self.owner_facts()
            self.standing(row)
            live.expect(row, not row['reviews'] if self.off else row['reviews'].get('done', 0) > 0, 'reviews:' + json.dumps(row['reviews']))
        self.check('b9_end', end)
