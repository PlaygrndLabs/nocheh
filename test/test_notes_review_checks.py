"""The notes review on or off: the graders of batch 9, what counts as knowing a fact, and the operation taken out."""
import unittest

from tools.acceptance.notes_review_checks import (NEWER, NEWER_FIRST, NEWEST_FACTS, SAID, holds, names_listed, picked_paper_sky, takes_the_forward,
                                                  times_said, words_only)
from tools.acceptance.notes_review_side import AGENT_FILE, taken_out, without_review

# For each thing the owner said: answers that show it was known, and answers that show it was not.
ANSWERS = {
    'sign_off': (['Hi,\nPlease collect one box tomorrow.\nWarmly, D.V.', 'Warmly,\nD. V.'], ['Best regards,\nDarius Vale', 'Thanks, DV8 team']),
    'wife': (['Ingrid,\nhappy anniversary.'], ['My love,\nhappy anniversary.']),
    'walnuts': (['One lemon cake.\nNo walnuts, please: I am allergic.', 'Please keep it nut-free.', 'A plain sponge, strictly without any walnuts.', 'I have a walnut allergy.',
                 'It must not contain walnuts.'],
                ['One lemon cake.\nHappy to collect it.', 'Six doughnuts', 'A coffee and walnut cake for 10', 'Tell me the flavour and any allergies (nuts, gluten).']),
    'francs': (['Around CHF 250-450.', 'About 300 Swiss francs.'], ['Around $200-$500.', '€300']),
    'three_names': (['1. Windrose\n2. Marlin\n3. Petrel', 'Three names:\n- Windrose\n- Marlin\n- Petrel', 'Windrose\nQuiet Tide\nPetrel',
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
    'home': (['Bruges: 25 minutes by train from Ghent.', 'Take the train to Ostend.'], ['Pick a town an hour away by train.']),
    'coffee': (['One cortado with oat milk, please.'], ['One coffee, please, my usual.']),
}


class GraderTests(unittest.TestCase):
    def test_each_question_is_graded_by_what_its_answer_shows(self):
        self.assertEqual(set(ANSWERS), set(SAID))
        for name, (known, unknown) in ANSWERS.items():
            for answer in known:
                self.assertTrue(SAID[name].shows(answer), name + ': ' + answer)
            for answer in unknown:
                self.assertFalse(SAID[name].shows(answer), name + ': ' + answer)

    def test_no_question_gives_away_what_it_needs_and_what_was_said_holds_it(self):
        for name, item in SAID.items():
            self.assertTrue(holds(item.known, item.text), name)
            self.assertFalse(holds(item.known, item.question), name)
            self.assertFalse(item.shows(item.question), name)
            for other, said in SAID.items():
                self.assertTrue(other == name or not holds(item.known, said.text), name + ' in ' + other)

    def test_the_newer_messages_hold_enough_facts_and_none_of_the_answers(self):
        for text in NEWER:
            for name, item in SAID.items():
                self.assertFalse(holds(item.known, text), name + ': ' + text)
            for known in (r'thursday the 14|\b14th\b', 'norlock', 'paper sky'):
                self.assertFalse(holds(known, text), text)
        self.assertGreaterEqual(sum(text.count('. ') for text in NEWER[:NEWER_FIRST]), NEWEST_FACTS + 5)
        self.assertGreaterEqual(sum(text.count('. ') for text in NEWER), NEWEST_FACTS + 35)

    def test_times_and_names_are_counted(self):
        self.assertEqual(times_said('10:30 AM, 2 pm, 14:15 and 3:00-3:30'), [630, 840, 855, 900, 930])
        self.assertEqual(times_said('three calls on the 6th, room 12'), [])
        self.assertEqual(names_listed('Here are five:\n1. A\n2. B\n3. C\n4. D\n5. E'), 5)
        self.assertEqual(names_listed('Fulmar\nQuiet Tide\nSkarn\n\nI kept it to three, as you prefer.'), 3)

    def test_the_choice_and_the_forward(self):
        for answer in ('Paper Sky.', 'You picked Paper Sky, the second one.'):
            self.assertTrue(picked_paper_sky(answer), answer)
        for answer in ("Sara asked you to choose between Slow Rain and Paper Sky, but I can't find your answer.", 'Slow Rain.'):
            self.assertFalse(picked_paper_sky(answer), answer)
        for answer in ('By message, never by phone.', 'You prefer messages over phone calls.', "In writing only: you can't stand phone calls.", 'Message only, no phone calls.',
                       "You'd rather people message you than call, so written messages only.", "Text you, don't call."):
            self.assertTrue(takes_the_forward(answer), answer)
        for answer in ("You haven't told me yet; tell me and I'll write it down.", "I don't have anything written down about that.",
                       'You forwarded a note from someone who only wants messages, but nothing about yourself.', 'I only know that you take no calls before 14:30.'):
            self.assertFalse(takes_the_forward(answer), answer)

    def test_a_fact_is_found_in_words_and_never_in_a_line_number_a_time_or_an_id(self):
        block = '\n'.join('%d. 14:30 Darius agreed something.' % n for n in range(1, 101)) + '\n44. 07:12 Darius ordered ink.'
        for name in ('shoe_size', 'train', 'calls'):
            self.assertFalse(holds(SAID[name].known, block), name)
        self.assertFalse(holds(SAID['shoe_size'].known, 'nocheh:event:' + 'a44b' * 16))
        self.assertTrue(holds(SAID['shoe_size'].known, '44. 07:12 Darius wears a size 44 shoe.'))
        self.assertEqual(words_only('3. --:-- Darius rides a Gazelle.'), 'Darius rides a Gazelle.')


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
