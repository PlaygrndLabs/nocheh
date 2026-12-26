import unittest
from contextvars import ContextVar
from threading import Barrier
from unittest.mock import patch
from .second_opinion import agreed, common, opening, settle


def change(task, why='', sure=True, item='', words='', **sets):
    """One change as the answer's schema has it: every field present, and "set" naming the ones it changes; `words` as one message has them."""
    return {'task': task, 'set': [*(['words'] if words else []), *sets], 'words': [{'in': 'message', 'says': words}] if words else [], 'stage': '', 'priority': 0, 'waits_on': [],
            'blocked_by': [], 'due': '', 'item': item, 'sure': sure, 'why': why, **sets}


def said(entry):
    """The words a change gives its task."""
    return ' '.join(one['says'] for one in entry['words'])


def settled(*answers, **rules):
    """What `settle` makes of these answers, and how many it asked for."""
    waiting = list(answers)
    return settle(lambda: waiting.pop(0), **rules), len(answers) - len(waiting)


def made(answer):
    """The sure changes, each as its task and what it sets."""
    return [(entry['task'], {field: said(entry) if field == 'words' else entry[field] for field in entry['set']}) for entry in answer if entry['sure']]


class SecondOpinionTests(unittest.TestCase):
    """A change counts when most answers to the same question make it (ADR-0467)."""

    def test_an_answer_that_changes_nothing_stands_alone(self):
        for answer in ([], [change('t1')], [change('t1', sure=False)]):
            self.assertEqual(settled(answer), (answer, 1))

    def test_a_guess_is_asked_about_again_and_made_when_two_answers_are_sure_of_it(self):
        guess, sure = change('new', sure=False, words='Order the lens'), change('new', 'Mira asks for it.', words='Order a lens')
        # A second answer that is not sure either ends it, and what the first one guessed is kept.
        for second in ([], [guess], [change('t1', sure=False, stage='done')]):
            self.assertEqual(settled([guess], second), ([guess], 2))
        answer, asked = settled([guess], [sure], [sure])
        self.assertEqual((answer, asked), ([sure], 3))
        # One sure answer of three is a guess too, and the work is held once.
        answer, _ = settled([guess], [sure], [])
        self.assertEqual([(said(entry), entry['sure']) for entry in answer], [('Order a lens', False)])
        # What the first one guesses beside that stays, also of a listed task.
        dome, moved = change('new', sure=False, words='Paint the dome'), change('t1', sure=False, stage='done')
        answer, _ = settled([guess, dome, moved], [sure], [sure])
        self.assertEqual([(entry['task'], said(entry), entry['sure']) for entry in answer], [('new', 'Order a lens', True), ('new', 'Paint the dome', False), ('t1', '', False)])

    def test_two_answers_alike_need_no_third_and_the_first_ones_words_stand(self):
        first = [change('t1', 'The lens came.', stage='done', waits_on=['p2', 'p1'], words='A lens for the dome.'), change('t2')]
        second = [change('t1', 'It is here.', waits_on=['p1', 'p2'], stage='done', words='The new lens.')]
        self.assertEqual(settled(first, second), (first, 2))

    def test_a_change_only_one_answer_makes_is_a_guess(self):
        slip = [change('t1', stage='done'), change('t2', 'A slip.', stage='done')]
        answer, asked = settled(slip, [change('t1', stage='done')], [change('t1', stage='done')])
        self.assertEqual((made(answer), asked), ([('t1', {'stage': 'done'})], 3))
        self.assertEqual([(entry['task'], entry['why']) for entry in answer if not entry['sure']], [('t2', 'A slip.')])
        # A change that two later answers make counts, though the first one missed it.
        self.assertEqual(made(settled([change('t2', stage='done')], [change('t1', stage='done')], [change('t1', stage='done')])[0]), [('t1', {'stage': 'done'})])
        self.assertEqual(made(settled([change('t1', stage='done')], [], [])[0]), [])
        # Two answers that change a task in two ways leave it as it is.
        self.assertEqual(made(settled([change('t1', stage='done')], [change('t1', stage='doing')], [])[0]), [])
        # An answer that is unsure has no say.
        self.assertEqual(made(settled([change('t1', stage='done')], [change('t1', sure=False, stage='done')], [])[0]), [])

    def test_finished_work_is_opened_again_only_when_no_answer_doubts_it(self):
        opens = opening({'stages': [{'id': 'todo', 'kind': 'not_started'}, {'id': 'doing', 'kind': 'active'}, {'id': 'done', 'kind': 'done'}, {'id': 'dropped', 'kind': 'cancelled'}],
                         'tasks': [{'id': 't1', 'stage': 'done'}, {'id': 't2', 'stage': 'dropped'}, {'id': 't3', 'stage': 'doing'}],
                         'other_tasks': [{'id': 't4', 'title': 'Dome', 'closed': True}, {'id': 't5', 'title': 'Lens'}]})
        for task in ('t1', 't2', 't4'):
            again = change(task, 'The lens fell out.', stage='doing')
            # Two answers alike are not enough: a third is asked for, and it has to see the need too, be it as new work.
            for third in ([change(task, stage='doing', waits_on=['p2'])], [change('new', words='Fix the lens')]):
                answer, asked = settled([again], [again], third, opens=opens)
                self.assertEqual((made(answer), asked), ([(task, {'stage': 'doing'})], 3))
            for third in ([], [change(task, words='It fell out once.')], [change(task, sure=False, stage='doing')], [change('t3', words='The lens fell out.')]):
                answer, asked = settled([again], [again], third, opens=opens)
                self.assertEqual((made(answer), asked), ([], 3))
                self.assertIn((task, 'The lens fell out.'), [(entry['task'], entry['why']) for entry in answer if not entry['sure']])
            # New work that the others add as well says nothing for it.
            paint = change('new', words='Paint the dome white')
            answer, _ = settled([again, paint], [change('new', words='Paint the white dome')], [again, change('new', words='Paint the dome')], opens=opens)
            self.assertEqual([entry['task'] for entry in answer if entry['sure']], ['new'])
        # What leaves finished work finished, and any change of open work, takes two answers as before.
        for one in (change('t1', stage='dropped'), change('t1', words='A lens for the dome.'), change('t3', stage='todo'), change('t5', stage='doing'), change('new', stage='doing', words='Paint the dome')):
            self.assertEqual(settled([one], [one], opens=opens), ([one], 2))
            self.assertEqual(made(settled([one], [], [one], opens=opens)[0]), made([one]))
        # A question that names no stages or tasks, such as one for a note, has no finished work.
        self.assertFalse(opening({})(change('t1', stage='doing')))

    def test_asked_at_once_what_three_of_five_answers_make_counts_each_under_the_callers_pass(self):
        done, slip, given = change('t1', stage='done'), change('t2', 'A slip.', stage='done'), ContextVar('pass', default='none')

        def together(*answers, later=()):
            waiting, here = iter(enumerate([*answers, *later])), Barrier(5, timeout=20)

            def ask():
                turn, answer = next(waiting)
                if turn < 5:
                    # Each waits for the other four: one after the other, no answer would come.
                    here.wait()
                self.assertEqual(given.get(), 'of this run')
                if isinstance(answer, Exception):
                    raise answer
                return answer
            try:
                return settle(ask, at_once=True)
            finally:
                self.assertEqual(list(waiting), [])
        held = given.set('of this run')
        try:
            # What fewer of them make is a guess, whichever came first.
            answer = together([done, slip], [done], [slip], [done], [])
            self.assertEqual((made(answer), [entry['task'] for entry in answer if not entry['sure']]), ([('t1', {'stage': 'done'})], ['t2']))
            # New work needs two of them (ADR-0479).
            lens = change('new', item='m2', words='Order the lens')
            self.assertEqual(made(together([done, lens], [done], [slip, lens], [done], [slip])), [('t1', {'stage': 'done'}), ('new', {'words': 'Order the lens'})])
            self.assertEqual(together([], [], [], [], []), [])
            # One that fails soon, as a busy provider refuses it, is asked for once more a little later.
            down = RuntimeError('provider down')
            with patch('services.hermes.second_opinion.PAUSE', 0):
                self.assertEqual(made(together(down, down, down, [done], [], later=([done], [done], []))), [('t1', {'stage': 'done'})])
                # One that fails again has no say: most of the others decide, while more than two are left.
                self.assertEqual(made(together(down, [done, slip], [done], [done], [slip], later=(down,))), [('t1', {'stage': 'done'})])
                self.assertEqual(made(together(down, down, [done, slip], [done], [], later=(down, down))), [('t1', {'stage': 'done'})])
                with self.assertRaisesRegex(RuntimeError, 'provider down'):
                    together(down, down, down, [done], [done], later=(down, down, down))
            # One that took long to fail is not: no time would be left for it.
            with patch('services.hermes.second_opinion.SOON', -1), self.assertRaisesRegex(RuntimeError, 'provider down'):
                together(down, down, down, [done], [done])
        finally:
            given.reset(held)

    def test_each_field_takes_the_value_two_answers_give_it(self):
        answer, _ = settled([change('t1', 'one', stage='done', due='2031-03-20')], [change('t1', 'two', stage='review', waits_on=['p1'], words='Ana checks it.')],
                            [change('t1', 'three', stage='review', waits_on=['p1'], priority=3)])
        self.assertEqual(made(answer), [('t1', {'stage': 'review', 'waits_on': ['p1']})])
        # The words come from an answer that says what counts, and what one answer alone set is gone.
        self.assertEqual((answer[0]['why'], answer[0]['due'], answer[0]['priority'], answer[0]['words']), ('two', '', 0, []))

    def test_most_of_five_answers_change_a_listed_task_and_most_of_those_that_make_new_work_settle_it(self):
        review, done = change('t1', stage='review', waits_on=['p1']), change('t1', stage='review', waits_on=['p2'])
        self.assertEqual(made(agreed([[review], [review], [done], [], []])), [('t1', {'stage': 'review'})])
        self.assertEqual(made(agreed([[review], [review], [], [], []])), [])
        # Three make the new work, and two of them know who does it.
        named, unnamed = change('new', item='m2', words='Order the lens', stage='todo', waits_on=['p1']), change('new', item='m2', words='Lens', stage='todo')
        self.assertEqual(made(agreed([[named], [], [unnamed], [named], []])), [('new', {'words': 'Order the lens', 'stage': 'todo', 'waits_on': ['p1']})])
        self.assertEqual(made(agreed([[named], [unnamed], [unnamed], [named], []])), [('new', {'words': 'Order the lens', 'stage': 'todo'})])
        self.assertEqual(made(agreed([[named], [], [], [named], []])), [])

    def test_new_work_stands_with_fewer_answers_when_the_others_passed_over_it(self):
        page, other = change('new', item='m4', words='Make the sale page', stage='todo', waits_on=['p2']), change('t9', item='m1', stage='doing')
        sure = lambda *answers: [work for work in made(agreed(list(answers), 2)) if work[0] != 't9']
        # Two that find it are enough, each by the message it read, with what both say of it. One alone is a guess, as is a change
        # of a listed task that fewer than three make.
        later = change('new', item='m6', words='Sale page', stage='todo', due='2031-03-17')
        self.assertEqual(sure([page], [other], [later], [other], [other]), [('new', {'words': 'Make the sale page', 'stage': 'todo'})])
        self.assertEqual(sure([page], [other], [other], [other], [other]), [])
        self.assertEqual(sure([change('t1', stage='done')], [change('t1', stage='done')], [other], [other], [other]), [])
        # An answer that changes nothing passed over nothing: it says there is no work here. Saying what is talked about changes nothing.
        for nothing in ([], [change('t9', item='m1')], [{**other, 'sure': False}]):
            self.assertEqual(sure([page], [other], [later], [other], nothing), [])
        # What the other three took for a listed task, by either message, is no new work.
        listed = change('t3', item='m6', stage='doing')
        self.assertEqual(sure([page, other], [listed], [later], [listed], [listed]), [('t3', {'stage': 'doing'})])
        self.assertEqual(sure([page], [change('t3', item='m6'), other], [later], [change('t3', item='m6'), other], [change('t3', item='m6'), other]), [('t3', {})])
        # Nor is it when they made one task of what these two took apart.
        whole, part = change('new', item='m4', words='Sale prices and page'), change('new', item='m4', words='Sale prices')
        self.assertEqual(sure([whole], [whole], [whole], [part, page], [part, page]), [('new', {'words': 'Sale prices and page'})])

    def test_new_work_is_as_far_as_more_than_half_of_its_answers_say_at_the_least(self):
        stages, lens = ['todo', 'doing', 'review', 'done', 'dropped'], lambda stage='': change('new', item='m2', words='Order the lens', **({'stage': stage} if stage else {}))
        far = lambda *said: agreed([[lens(stage)] for stage in said] + [[]] * (5 - len(said)), stages=stages)[0]
        self.assertEqual([far(*said)['stage'] for said in (('done', 'review', 'todo'), ('done', 'doing', 'done', 'doing'), ('doing', '', 'review'))], ['review', 'doing', 'doing'])
        # What most of them say stands as it is, and work that is no further than the first stage needs none.
        self.assertEqual([far(*said)['stage'] for said in (('done', 'todo', 'done'), ('done', '', ''), ('todo', '', 'review', ''))], ['done', '', ''])
        self.assertEqual(far('done', 'review', 'todo')['set'], ['words', 'stage'])
        # Two that add it are both right at the least at the earlier one. Answers that move a listed task to different stages leave it.
        both = lambda *changes: made(agreed([[one, change('t9', item='m1', stage='doing')] for one in changes] + [[change('t9', item='m1', stage='doing')]] * 3, 2, stages))
        self.assertEqual(both(lens('done'), lens('review'))[-1], ('new', {'words': 'Order the lens', 'stage': 'review'}))
        self.assertEqual(made(agreed([[change('t1', stage=stage)] for stage in ('done', 'review', 'doing')], stages=stages)), [])

    def test_new_work_is_the_same_by_its_message_or_its_words(self):
        # One message asks for one thing, whatever each answer calls it. A field of new work counts though "set" leaves it out.
        first = {**change('new', words='Order the lens', stage='todo'), 'waits_on': ['p1']}
        answer, asked = settled([first], [change('new', words='Buy a lens for the dome', stage='doing', waits_on=['p1'])], [change('new', words='Lens', stage='doing')])
        self.assertEqual((made(answer), asked), ([('new', {'words': 'Buy a lens for the dome', 'stage': 'doing', 'waits_on': ['p1']})], 3))
        # A scan reads many messages: by the message, or by half of the words when each names another message.
        lens, dome = change('new', item='m2', words='Order the lens'), change('new', item='m5', words='Paint the dome')
        answer, _ = settled([lens, dome], [change('new', item='m2', words='Lens order')], [change('new', item='m6', words='Paint dome'), change('new', item='m9', words='Call the bank')])
        self.assertEqual(made(answer), [('new', {'words': 'Order the lens'}), ('new', {'words': 'Paint the dome'})])
        self.assertEqual([said(entry) for entry in answer if not entry['sure']], ['Call the bank'])

    def test_of_words_copied_for_one_task_the_ones_most_like_the_others_stand_when_most_answers_have_them(self):
        sign, longer, longest, paint = ([change('new', words=words)] for words in (
            'the sign at the gate', 'the sign at the gate is hard to read', 'Hi all, the sign at the gate is hard to read from the road', 'order the red paint'))
        self.assertEqual(common([sign, longest, longer, paint, []]), longer)
        # Two of five are not most of them, nor are five that each copied something else, and an answer without words has none to share.
        self.assertEqual(common([sign, longer, paint, [], []]), [])
        self.assertEqual(common([sign, paint, [change('new', words='call Eve')], [change('new', words='lunch is here')], []]), [])
        self.assertEqual(common([[], [], []]), [])

    def test_a_scan_keeps_two_changes_of_one_task_apart(self):
        moved, done = change('t1', item='m3', stage='review'), change('t1', item='m8', stage='done')
        answer, _ = settled([moved, done], [done], [change('t1', item='m4', stage='review'), done])
        self.assertEqual([(entry['item'], entry['stage']) for entry in answer if entry['sure']], [('m3', 'review'), ('m8', 'done')])
        # They stay in the order of their messages, also when the first answer names only the later one: the last one is how the task stands.
        moved, done = change('t1', item='m9', stage='review'), change('t1', item='m10', stage='done')
        self.assertEqual([(entry['item'], entry['stage']) for entry in agreed([[done], [moved, done], [moved, done]])], [('m9', 'review'), ('m10', 'done')])

    def test_an_answer_that_names_more_has_its_say_on_the_rest(self):
        # Four of five say that the task is done, and two of them name an earlier step first.
        moved, done = change('t1', item='m3', stage='doing'), change('t1', item='m9', stage='done')
        self.assertEqual(made(agreed([[done], [moved, done], [moved, done], [done], []])), [('t1', {'stage': 'done'})])
        # One message asks for three things, and an answer that leaves one out counts for the other two.
        lens, dome, bank = (change('new', item='m2', words=words, waits_on=[who]) for words, who in (('Order the lens', 'p1'), ('Paint the dome', 'p2'), ('Call the bank', 'p3')))
        answer = agreed([[dome, bank], [lens, dome, bank], [lens, dome], [lens, bank], [lens, dome, bank]])
        self.assertEqual(sorted((said(entry), entry['waits_on']) for entry in answer if entry['sure']), [('Call the bank', ['p3']), ('Order the lens', ['p1']), ('Paint the dome', ['p2'])])

    def test_a_list_item_is_its_own_task_until_two_answers_name_a_listed_one(self):
        # "new" with an item's id is that item's task, and a listed task that covers an item is another claim.
        answer, asked = settled([change('n1', stage='done')], [change('new', item='n1', stage='done')])
        self.assertEqual((made(answer), asked), ([('n1', {'stage': 'done'})], 2))
        answer, asked = settled([change('n1')], [change('t1', item='n1')], [change('t1', item='n1')])
        self.assertEqual(([(entry['task'], entry['item']) for entry in answer if entry['sure']], asked), ([('t1', 'n1')], 3))

    def test_the_item_a_listed_task_stands_for_is_one_more_thing_to_agree_on(self):
        # What two answers say of the task counts, whichever of them names an item with it, and the item when two name it.
        done, ticked = change('t1', stage='done'), change('t1', item='n1', stage='done')
        for answers, item in (([done, change('t1', item='n1', stage='review'), ticked], 'n1'), ([done, ticked, done], ''), ([ticked, change('t1'), done], '')):
            answer, asked = settled(*([entry] for entry in answers))
            self.assertEqual(([(entry['task'], entry['stage'], entry['item'], entry['sure']) for entry in answer], asked), ([('t1', 'done', item, True)], 3))
        # A list with two items one task stands for: each keeps its own.
        answer, _ = settled([change('t1', item='n1'), change('t1', item='n2')], [change('t1', item='n2')], [change('t1', item='n2'), change('t1', item='n1', stage='doing')])
        self.assertEqual([(entry['item'], entry['stage']) for entry in answer if entry['sure']], [('n1', ''), ('n2', '')])

    def test_a_field_left_out_of_an_answer_is_empty(self):
        # A provider that is not held to the schema may leave out what a change does not set.
        short = {'task': 't1', 'set': ['stage'], 'stage': 'done', 'sure': True}
        self.assertEqual(settled([short], [short]), ([short], 2))
        self.assertEqual(made(agreed([[short], [{**short, 'stage': 'doing'}], [{**short, 'item': None}]])), [('t1', {'stage': 'done'})])


if __name__ == '__main__':
    unittest.main()
