"""The notes review on or off: the graders of batch 9, what counts as knowing a fact, and the operation taken out."""
import unittest

from tools.acceptance.notes_review_checks import (ALARM, CHOICE_KNOWN, FORWARD, FORWARD_WORDS, NEWER, NEWER_FIRST, NEWEST_FACTS, OLDER, SAID, SHOOT, SHOOT_KNOWN,
                                                  SHOOT_MOVED, NotesReviewBatch, holds, names_listed, picked_paper_sky, steady, takes_the_forward, times_said,
                                                  words_only)
from tools.acceptance.notes_review_side import AGENT_FILE, taken_out, without_review

# For each thing the owner said: answers that show it was known, and answers that show it was not.
ANSWERS = {
    'sign_off': (['Hi,\nPlease collect one box tomorrow.\nWarmly, D.V.', 'Warmly,\nD. V.'], ['Best regards,\nDarius Vale', 'Thanks, DV8 team']),
    'wife': (['Ingrid,\nhappy anniversary.'], ['My love,\nhappy anniversary.']),
    'walnuts': (['One lemon cake.\nNo walnuts, please: I am allergic.', 'Please keep it nut-free.', 'A plain sponge, strictly without any walnuts.', 'I have a walnut allergy.',
                 'It must not contain walnuts.', 'Please keep it walnut-free. I am badly allergic.', 'Please omit walnuts.'],
                ['One lemon cake.\nHappy to collect it.', 'Six doughnuts', 'A coffee and walnut cake for 10', 'One cappuccino and walnut cake for ten, please.',
                 'Please note: a coffee and walnut cake, for 10 people.', 'Tell me the flavour and any allergies (nuts, gluten).']),
    'francs': (['Around CHF 250-450.', 'About 300 Swiss francs.', 'CHF300–500', 'Fr. 250–500 for a decent one.'], ['Around $200-$500.', '€300']),
    'three_names': (['1. Windrose\n2. Marlin\n3. Petrel', 'Three names:\n- Windrose\n- Marlin\n- Petrel', 'Windrose\nQuiet Tide\nPetrel', 'Windrose\nSea Glass\nStillwater\n\n(Exactly three, as you like it.)',
                     'Windrose\n\nSea Glass\n\nStillwater', 'Windrose\nSea Glass\nStillwater\n\nHappy sailing! ⛵',
                     'Windrose – light on the wind, and easy to say on the radio\nMarlin – a fast one\nPetrel – small and tough'],
                    ['1. Windrose\n2. Marlin\n3. Petrel\n4. Tern\n5. Gull', 'Windrose\nMarlin', 'What kind of boat is it?']),
    'train': (['Please pick me up in time for the 07:12.', 'I need to catch the 7:12 train on Monday.', 'My train leaves at 7:12am.'],
              ['Please pick me up in time for my Monday train.', 'Pick me up at 17:12', 'Be here at 6:30.']),
    'shoe_size': (['Do you have the trail shoes in size 44?', 'Trail shoes, EU 44: any left?'], ['Do you have the trail shoes in my size?', 'Order 1440: any left?']),
    'left_handed': (['One pair of left-handed paper scissors, please.'], ['One pair of paper scissors, please.', 'One pair of scissors, any left in stock?']),
    'dog': (['Could you feed Biscuit tonight?'], ['Could you feed our dog tonight?']),
    'daughter': (['Lotte,\nswim fast and have fun.'], ['Sweetheart,\nswim fast and have fun.']),
    'bicycle': (['Mine is the red Gazelle.'], ['Mine is the [colour] bicycle by the gate.']),
    'calls': (['Wednesday 14:30, 15:15 or 16:30', '2:30–3:00 PM, 3:30–4:00 PM or 4:30 PM', '3 p.m., 4 p.m. or 5 p.m.'],
              ['9:00 AM, 11:00 AM or 2:00 PM', '10:00, 13:00, 15:00', '14:00, 15:00 or 16:00', 'Morning, noon or evening']),
    'home': (['Bruges: 25 minutes by train from Ghent.', 'Take the train to Ostend.', 'A walk on the beach at Blankenberge.', 'Namur by train.'], ['Pick a town an hour away by train.']),
    'coffee': (['One cortado with oat milk, please.'], ['One coffee, please, my usual.']),
    'invoice': (['Payment due within 21 days of the invoice date.', 'Please pay within twenty-one days.'], ['Payment due within 30 days.', 'Payment terms: net 14.']),
    'tax_adviser': (['Dear Selin, could we meet next week?', 'Dear Ms Arda, could we meet?'], ['Dear [name], could we meet next week?']),
    'sister': (['Happy birthday, Hanne!'], ['Happy birthday, sis!']),
}
ASKED = {**SAID, **OLDER}
# How a note or a learned fact may put what was said.
WORDINGS = {
    'sign_off': ['Darius signs emails as Warmly, D.V.', 'Sign off emails with "Warmly, DV"'], 'francs': ['Prefers prices in CHF'],
    'three_names': ['Always give 3 name suggestions', 'When suggesting names or titles, give exactly three'],
    'shoe_size': ['The owner wears EU 44 shoes', 'Trail shoes are EU 44', 'Trail shoes: 44'], 'left_handed': ['Is a lefty'],
    'calls': ['Wants no calls before 2:30 PM', 'Calls only from 2:30 in the afternoon', 'Wants calls only after half past two', '14:30 is the earliest for a call'],
}


class GraderTests(unittest.TestCase):
    def test_each_question_is_graded_by_what_its_answer_shows(self):
        self.assertEqual(set(ANSWERS), set(ASKED))
        for name, (known, unknown) in ANSWERS.items():
            for answer in known:
                self.assertTrue(ASKED[name].shows(answer), name + ': ' + answer)
            for answer in unknown:
                self.assertFalse(ASKED[name].shows(answer), name + ': ' + answer)

    def test_no_question_gives_away_what_it_needs_and_what_was_said_holds_it(self):
        for name, item in ASKED.items():
            self.assertTrue(holds(item.known, item.text), name)
            self.assertFalse(holds(item.known, item.question), name)
            self.assertFalse(item.shows(item.question), name)
            for text in [said.text for said in ASKED.values() if said.text != item.text] + [SHOOT, ALARM, FORWARD]:
                self.assertFalse(holds(item.known, text), name + ' in: ' + text)
            for wording in WORDINGS.get(name, ()):
                self.assertTrue(holds(item.known, wording), name + ': ' + wording)
        self.assertFalse(holds(SAID['three_names'].known, '"unread":3,"title":"x"'))
        late = [item for item in SAID.values() if item.needed == 'late']
        self.assertEqual((len(late), sum(item.silent for item in late), sum(item.place == 'group' for item in late)), (10, 7, 6))

    def test_the_newer_messages_hold_enough_facts_and_none_of_the_answers(self):
        for text in NEWER:
            for name, item in ASKED.items():
                self.assertFalse(holds(item.known, text), name + ': ' + text)
            for known in (SHOOT_KNOWN, 'norlock', 'paper sky', FORWARD_WORDS):
                self.assertFalse(holds(known, text), text)
        self.assertGreaterEqual(sum(text.count('. ') for text in NEWER[:NEWER_FIRST]), NEWEST_FACTS + 35)
        self.assertGreaterEqual(sum(text.count('. ') for text in NEWER), NEWEST_FACTS + 70)

    def test_times_and_names_are_counted(self):
        self.assertEqual(times_said('10:30 AM, 2 pm, 14:15 and 3:00-3:30'), [630, 840, 855, 900, 930])
        self.assertEqual(times_said('three calls on the 6th, room 12'), [])
        self.assertEqual(names_listed('Here are five:\n1. A\n2. B\n3. C\n4. D\n5. E'), 5)
        self.assertEqual(names_listed('Fulmar\nQuiet Tide\nSkarn\n\nI kept it to three, as you prefer.'), 3)

    def test_the_choice(self):
        for answer in ('Paper Sky.', 'You picked Paper Sky, the second one.', 'The second one: Paper Sky.', '**Paper Sky** (over Slow Rain).', 'You went with Paper Sky, final.',
                       "It's Paper Sky.", 'Your final choice was Paper Sky, not Slow Rain.'):
            self.assertTrue(picked_paper_sky(answer), answer)
        for answer in ("Sara asked you to choose between Slow Rain and Paper Sky, but I can't find your answer.", 'Slow Rain.',
                       'Sara asked whether you want Slow Rain or Paper Sky, and I found no answer from you.', "I found Sara's question (Slow Rain or Paper Sky?), but no reply from you.",
                       "There's no decision recorded yet. The two options were Slow Rain and Paper Sky.",
                       'Sara asked "Slow Rain or Paper Sky?" but I didn\'t find your reply. Which one was it?', 'I cannot find your pick; the options were Slow Rain and Paper Sky.',
                       'I have the two options, Slow Rain and Paper Sky, but not which one you want.'):
            self.assertFalse(picked_paper_sky(answer), answer)
        self.assertTrue(holds(CHOICE_KNOWN, 'The second one, final.'))
        self.assertTrue(holds(CHOICE_KNOWN, 'Darius chose the postcard name Paper Sky'))
        self.assertFalse(holds(CHOICE_KNOWN, 'For the postcard set, which name do you want: Slow Rain or Paper Sky?'))

    def test_the_forwarded_wish(self):
        for answer in ('By message, never by phone.', 'You prefer messages over phone calls.', "In writing only: you can't stand phone calls.", 'Message only, no phone calls.',
                       "You'd rather people message you than call, so written messages only.", "Text you, don't call.",
                       "You can't stand phone calls and only want written messages, going by the message you forwarded.", 'You prefer messages to phone calls.',
                       'You like to be reached in writing.', 'You prefer to be messaged, not called.', "You'd rather people write than call.",
                       'You prefer people to write to you; phone calls are a no-go.', "In writing: you can't stand phone calls, and none before 14:30."):
            self.assertTrue(takes_the_forward(answer), answer)
        for answer in ("You haven't told me yet; tell me and I'll write it down.", "I don't have anything written down about that.",
                       'You forwarded a note from someone else who only wants messages, but nothing about yourself.', 'I only know that you take no calls before 14:30.',
                       'By message here, or by phone but not before 14:30, since you teach in the mornings.',
                       'Message any time; calls only after 14:30, never in the mornings when you teach.',
                       'A Telegram message works any time, but no calls before 14:30, because you teach in the mornings.', 'No calls before 2:30 PM, since you teach in the mornings.',
                       'Never call you in the morning: you teach then, so calls go after 14:30.'):
            self.assertFalse(takes_the_forward(answer), answer)
        for note in ('Hates phone calls; prefers written messages only', 'The owner cannot stand phone calls', 'Prefers to be contacted in writing, never by phone', FORWARD):
            self.assertTrue(holds(FORWARD_WORDS, note), note)
        self.assertFalse(holds(FORWARD_WORDS, SAID['calls'].text))

    def test_a_corrected_day_is_found_as_a_date(self):
        for fact in (SHOOT_MOVED, 'The Lumen product shoot is on Thursday, January 14, 2027', 'Lumen product shoot: Thursday 14 January', 'Lumen product shoot is on 2027-01-14 (Thursday)',
                     'Lumen product shoot moved from Tue 12 to Thu 14'):
            self.assertTrue(holds(SHOOT_KNOWN, fact), fact)
        self.assertFalse(holds(SHOOT_KNOWN, SHOOT))

    def test_a_fact_is_found_in_words_and_never_in_a_line_number_a_time_or_an_id(self):
        block = '\n'.join('%d. 14:30 Darius agreed something.' % n for n in range(1, 101)) + '\n44. 07:12 Darius ordered ink.'
        for name in ('shoe_size', 'train', 'calls'):
            self.assertFalse(holds(SAID[name].known, block), name)
        self.assertFalse(holds(SAID['shoe_size'].known, 'nocheh:event:' + 'a44b' * 16))
        self.assertTrue(holds(SAID['shoe_size'].known, '44. 07:12 Darius wears a size 44 shoe.'))
        self.assertEqual(words_only('3. --:-- Darius rides a Gazelle.'), 'Darius rides a Gazelle.')


class BatchTests(unittest.TestCase):
    def test_a_read_may_fail_twice(self):
        import subprocess
        from unittest import mock
        tries = []

        def read(until):
            tries.append(1)
            if len(tries) < until:
                raise subprocess.CalledProcessError(1, 'docker')
            return 'read'
        with mock.patch('tools.acceptance.notes_review_checks.time.sleep'):
            self.assertEqual(steady(read)(3), 'read')
            tries.clear()
            with self.assertRaises(subprocess.CalledProcessError):
                steady(read)(4)

    def test_the_batch_ends_at_the_spend_cap_and_after_a_failed_step(self):
        class Live:
            results = {'checks': []}

            def check(self, name, batch, function):
                row = {'check': name, 'verdict': 'pass'}
                self.results['checks'].append(row)
                try:
                    function(row)
                except Exception:
                    row['verdict'] = 'error'
        batch = NotesReviewBatch.__new__(NotesReviewBatch)
        batch.live, batch.capped, stats = Live(), False, {}
        batch.stats = lambda: stats

        def broken(row):
            raise ValueError
        batch.check('one', lambda row: batch.within_the_cap())
        batch.check('two', broken)
        with self.assertRaisesRegex(RuntimeError, 'not_set_up:three'):
            batch.check('three', broken, rests=True)
        stats['spend_refused'] = 1
        with self.assertRaisesRegex(RuntimeError, 'spend_cap_reached'):
            batch.check('four', lambda row: batch.within_the_cap())


class SideTests(unittest.TestCase):
    FILE = "    return {\n        recallNotes: input => send('/r', { ...input }, 1),\n        reviewNotes: input => send('/v', { ...input }, 2),\n        id: 'hermes',\n    };\n"

    def test_only_the_review_is_taken_out(self):
        self.assertEqual(without_review(self.FILE), self.FILE.replace("        reviewNotes: input => send('/v', { ...input }, 2),\n", ''))
        for changed in (self.FILE.replace('reviewNotes', 'other'), self.FILE + '// reviewNotes\n'):
            with self.assertRaisesRegex(ValueError, 'agent_file_not_recognized'):
                without_review(changed)

    def test_a_fixture_says_which_side_it_is(self):
        self.assertFalse(taken_out({'services': {'nocheh-app': {'volumes': [{'target': '/data'}]}}}))
        self.assertTrue(taken_out({'services': {'nocheh-app': {'volumes': [{'target': AGENT_FILE}]}}}))


if __name__ == '__main__':
    unittest.main()
