import unittest
from unittest.mock import patch
from .task_words import Talk, plain, unsaid


def change(task, *words, item='', sure=True, **sets):
    """One change as a read's answer has it, with the copies it took."""
    return {'task': task, 'set': [*(['words'] if words else []), *sets], 'words': list(words), 'stage': '', 'priority': 0, 'waits_on': [], 'blocked_by': [], 'due': '',
            'item': item, 'sure': sure, 'why': '', **sets}


def made(text, language='English', line=None, unnamed=()):
    """A title as its answer holds it, with the steps it was made by."""
    return {'language': language, 'unnamed': list(unnamed), 'line': text if line is None else line, 'text': text}


class TaskWordTests(unittest.TestCase):
    """What a task says, in the words of the people it comes from (ADR-0530)."""

    def said(self, question, given):
        """The words a change gives its task, each with the path of its message."""
        return [(one['in'], one['says']) for one in Talk(question).copied(given)['words']]

    def test_a_copy_is_found_in_its_message_and_put_as_it_stands_there(self):
        question = {'message': {'text': 'Hi all!  The Dome-Motor\nsqueaks, since\u200c Monday. گنبد صدا می‌دهد'}}
        for copy in ('the dome motor squeaks', 'The Dome-Motor\nsqueaks,', ' "The dome-motor squeaks." '):
            self.assertEqual(self.said(question, change('new', copy)), [('message', 'The Dome-Motor\nsqueaks')])
        # The same letters from another keyboard are the same, and a slip that the copy mends is still found.
        self.assertEqual(self.said(question, change('new', 'گنبد صدا ميدهد')), [('message', 'گنبد صدا می‌دهد')])
        slip = {'message': {'text': 'We shuold paint the dome white befor the visit.'}}
        self.assertEqual(self.said(slip, change('new', 'We should paint the dome white before the visit')), [('message', 'We shuold paint the dome white befor the visit')])
        # A few letters are found only as a word of their own, and more of them give the whole words they stand in.
        self.assertEqual(self.said({'message': {'text': 'Democratic? No, OCR for the scans.'}}, change('new', 'OCR')), [('message', 'OCR')])
        self.assertEqual([self.said({'message': {'text': 'A democratic vote on exporting buttons.'}}, change('t1', copy)) for copy in ('OCR', 'export button')], [[], []])
        self.assertEqual(self.said({'message': {'text': 'A vote on exporting buttons.'}}, change('t1', 'vote on export')), [('message', 'vote on exporting')])
        # What the question puts around the words that an edit brought is no part of them.
        self.assertEqual(self.said({'message': {'text': 'Paint the dome {+white+} by {+Monday+}.'}}, change('new', 'Paint the dome white by Monday')), [('message', 'Paint the dome white by Monday')])

    def test_work_that_nobody_states_in_one_message_takes_words_of_several(self):
        question = {'message': {'text': 'Then let us do that before the visit.'}, 'replies_to': [{'from': 'Bo', 'text': 'Or we paint it white, it gets too hot.'}],
                    'chat': [{'from': 'Ana', 'text': 'The dome is 40 degrees at noon.'}, {'from': 'Cy', 'text': 'Lunch?', 'replies_to': {'from': 'Bo', 'text': 'It was so in May too.'}}]}
        words = change('new', 'The dome is 40 degrees at noon', 'paint it white, it gets too hot', 'let us do that before the visit', 'It was so in May too', 'the board agreed')
        self.assertEqual(self.said(question, words), [('chat.0', 'The dome is 40 degrees at noon'), ('replies_to.0', 'paint it white, it gets too hot'),
                                                      ('message', 'let us do that before the visit'), ('chat.1.replies_to', 'It was so in May too')])
        # Words that stand in two messages are taken from the one the change goes by, and else from the newest.
        window = {'messages': [{'id': f'm{number}', 'text': 'Order the lens.'} for number in (1, 2, 3)]}
        self.assertEqual([self.said(window, change('new', 'order the lens', item=item)) for item in ('m2', '')], [[('messages.1', 'Order the lens')], [('messages.2', 'Order the lens')]])

    def test_a_copy_that_leaves_words_out_is_found_in_parts_and_a_part_of_another_is_no_more(self):
        question = {'message': {'text': 'Paint the dome white, says the board, before the visit in June. Order the lens too.'}, 'chat': [{'text': 'White paint is sold out.'}]}
        self.assertEqual(self.said(question, change('new', 'Paint the dome white … before the visit in June')), [('message', 'Paint the dome white'), ('message', 'before the visit in June')])
        self.assertEqual(self.said(question, change('new', 'Order the lens too. White paint is sold out.')), [('message', 'Order the lens too'), ('chat.0', 'White paint is sold out')])
        self.assertEqual(self.said(question, change('new', 'the dome white', 'Paint the dome white', 'Paint the dome white')), [('message', 'Paint the dome white')])
        # A copy without letters says nothing.
        self.assertEqual(self.said({'message': {'text': 'Paint the dome :) 👍'}}, change('t1', '👍', ':)', stage='doing')), [])

    def test_work_whose_words_nobody_said_goes_by_its_short_message_or_is_a_guess(self):
        short, long = 'Could someone look at the dome motor? 🙏', 'The dome motor. ' * 20
        for question, said, sure in (({'message': {'text': short}}, [('message', short)], True), ({'message': {'text': long}}, [], False),
                                     ({'message': {'reaction': '🔥'}, 'about': [{'text': short}]}, [('about.0', short)], True)):
            found = Talk(question).copied(change('new', 'Repair the motor', stage='todo'))
            self.assertEqual(([(one['in'], one['says']) for one in found['words']], found['sure'], found['set']), (said, sure, ['words', 'stage'] if said else ['stage']))
        # A listed task then keeps the words it has, and what else the change sets stands.
        found = Talk({'message': {'text': short}, 'tasks': [{'id': 't1', 'title': 'Dome motor'}]}).copied(change('t1', 'Repair the motor', stage='doing'))
        self.assertEqual((found['words'], found['set'], found['sure']), ([], ['stage'], True))
        # Words that the answer does not set are no change of it.
        self.assertEqual(Talk({'message': {'text': short}}).copied({**change('t1', 'look at the dome motor'), 'set': ['stage']})['set'], ['stage'])

    def test_an_item_of_a_to_do_list_says_its_own_task(self):
        question = {'message': {'checklist': {'title': 'Before the visit', 'items': [{'new': 'n1', 'text': 'Paint the dome'}, {'task': 't1', 'text': 'Order the lens'}]}}}
        self.assertEqual([self.said(question, one) for one in (change('n1', 'Before the visit'), change('n1', stage='todo'), change('new', 'Paint it', item='n1'))], [[('message', 'Paint the dome')]] * 3)
        self.assertEqual(self.said(question, change('t1', 'Before the visit')), [('message', 'Before the visit')])
        # New work in the words of an item is that item, whatever the change calls it.
        self.assertEqual([Talk(question).copied(change('new', copy))['task'] for copy in ('paint the dome', 'Order the lens', 'Before the visit')], ['n1', 'new', 'new'])
        asked = []
        ask = lambda kind, said: asked.append((kind, said)) or made('Dome painting', 'German', 'Paint the dome', ['dome'])
        # Its words are its title as they stand, and are only asked for when titles are to be in one language.
        self.assertEqual([Talk({**question, **language}).title(Talk(question).copied(change('n1')), ask)[1] for language in ({}, {'title_language': 'English'})], ['Paint the dome', 'Dome painting'])
        self.assertEqual(asked, [('title', {'said': [{'words': ['Paint the dome']}], 'title_language': 'English'})])

    def test_news_of_the_code_and_pull_requests_have_words_too(self):
        push = {'news': {'push': {'repo': 'dome', 'branch': 'white-dome', 'by': 'Ana', 'messages': ['Paint the dome white', 'Sand the frame']}}}
        self.assertEqual(self.said(push, change('new', 'paint the dome white', 'white-dome')), [('news', 'Paint the dome white'), ('news', 'white-dome')])
        pull = {'message': {'text': 'Please look at 12'}, 'pull_requests': [{'repo': 'dome', 'number': 12, 'title': 'Paint the dome white'}]}
        self.assertEqual(self.said(pull, change('new', 'Paint the dome white')), [('pull_requests.0', 'Paint the dome white')])

    def test_a_titles_question_holds_the_copied_words_and_nothing_else(self):
        question = {'message': {'at': '2031-03-14 10:00', 'from': 'Bo', 'text': 'Yes, do that, but only the top half.'},
                    'replies_to': [{'at': '2031-03-14 09:00', 'from': 'Ana', 'text': 'Good morning! Order the lens, and paint the dome white by June 2032.'}],
                    'chat': [{'at': '2031-03-14 08:00', 'from': 'Cy', 'text': 'Lunch?'}], 'title_language': 'English',
                    'tasks': [{'id': 't1', 'title': 'Paint the dome white', 'said': [{'at': '2031-03-13 09:00', 'from': 'Ana', 'says': 'the dome has to be white'}]}]}
        asked, talk = [], Talk(question)
        ask = lambda kind, said: asked.append(said) or made('Paint the top half of the dome white')
        given = [talk.copied(change(task, 'only the top half', 'by june 2032', 'paint the dome white')) for task in ('t1', 'new')]
        self.assertEqual([one['title'] for one in talk.titled(given, ask)], ['Paint the top half of the dome white'] * 2)
        # The words of one message stand as they do there, and the messages by their time.
        new = [{'words': ['paint the dome white', 'by June 2032']}, {'words': ['only the top half']}]
        # A listed task also shows the words it had, and which ones are new.
        listed = {'said': [{'words': ['the dome has to be white']}, *({**one, 'new': True} for one in new)], 'title': 'Paint the dome white', 'title_language': 'English'}
        self.assertCountEqual(asked, [listed, {'said': new, 'title_language': 'English'}])
        # So nothing that is only near them may stand in the title, such as other work of the same message or the year it was sent in.
        answers = iter([made('Order the lens, paint the dome white'), made('Paint the dome white by June 2031'), made('Paint the dome white by June 2032')])
        self.assertEqual(talk.title(given[1], lambda kind, said: asked.append(said) or next(answers))[1], 'Paint the dome white by June 2032')
        self.assertEqual([one.get('not_said') for one in asked[2:]], [None, ['Order'], ['Order', '2031']])

    def test_words_that_only_point_at_something_are_followed_back_to_what_names_it(self):
        """Nobody states the work in one message: what "it" stands for is looked up in the talk before (ADR-0530)."""
        talk = [{'at': f'2031-03-14 09:{minute:02}', 'from': 'Cy', 'text': f'Note {minute} on the loan.'} for minute in range(30)]
        talk += [{'at': '2031-03-14 09:40', 'from': 'Ana', 'text': 'Nobody finds the light switch of the dome.'}, {'at': '2031-03-14 09:41', 'from': 'Bo', 'text': 'We could put it at the door.'}]
        question = {'message': {'at': '2031-03-14 10:00', 'from': 'Cy', 'text': 'Yes, let us do that.'}, 'replies_to': [talk[-1]], 'chat': talk, 'tasks': [{'id': 't1', 'title': 'Loan'}]}
        words = 'We could put it at the door', 'Yes, let us do that'

        def titled(task, *answers, **more):
            asked, given, read = [], iter(answers), Talk({**question, **more})
            changed, title = read.title(read.copied(change(task, *words)), lambda kind, data: asked.append((kind, data)) or next(given))
            return title, [one['says'] for one in changed['words']], asked
        first, last = made('Put it at the door', unnamed=['it', 'that']), made('Put the light switch of the dome at the door')
        title, said, asked = titled('new', first, ['the light switch of the dome', 'the lamp nobody spoke of'], last)
        self.assertEqual((title, said), (last['text'], ['the light switch of the dome', *words]))
        self.assertEqual([(kind, data) for kind, data in asked if kind == 'title'], [('title', {'said': [{'words': [says]} for says in shown]}) for shown in (words, said)])
        # It is shown the words, what they leave open, and the talk up to them, each message once: 20 before the first of theirs.
        (shown,) = [data for kind, data in asked if kind == 'words']
        self.assertEqual(shown['task'], {'words': list(words), 'unnamed': ['it', 'that']})
        self.assertEqual([one['text'] for one in shown['messages']], [one['text'] for one in talk[-21:]] + ['Yes, let us do that.'])
        self.assertEqual(shown['messages'][-2:], [{'id': 'm21', **talk[-1], 'tied': True}, {'id': 'm22', **question['message'], 'replies_to': {'from': 'Bo', 'text': 'We could put it at the door.'}, 'tied': True}])
        # Where nobody names it, the first title stands, and it is looked up once at the most.
        self.assertEqual(titled('new', first, [])[:2], (first['text'], list(words)))
        self.assertEqual(titled('new', first, ['the light switch of the dome'], first)[:2], (first['text'], ['the light switch of the dome', *words]))
        # What new words of a listed task point at is the task.
        self.assertEqual([kind for kind, _ in titled('t1', made('Loan at the door', unnamed=['it']))[2]], ['title'])
        # In a window with topics it is the talk of the same one.
        window = [{'id': 'm1', 'at': '2031-03-14 09:00', 'topic': 'Dome', 'from': 'Ana', 'text': 'The lamp is broken.'}, {'id': 'm2', 'at': '2031-03-14 09:01', 'topic': 'Loan', 'from': 'Bo', 'text': 'The bank called.'},
                  {'id': 'm3', 'at': '2031-03-14 09:02', 'topic': 'Dome', 'from': 'Cy', 'text': 'I repair it.'}, {'id': 'm4', 'at': '2031-03-14 09:03', 'topic': 'Dome', 'from': 'Ana', 'text': 'Thanks!'}]
        read = Talk({'messages': window})
        self.assertEqual(read.talk(read.copied(change('new', 'I repair it', item='m3'))), ['messages.0', 'messages.2'])

    def test_a_listed_task_whose_change_only_copies_its_own_words_is_changed_by_the_message(self):
        task = {'id': 't1', 'title': 'White dome', 'said': [{'at': '2031-03-13 09:00', 'says': 'the dome has to be white by June'}]}
        question = {'message': {'text': 'About the dome: make it grey instead.'}, 'tasks': [task]}
        for given, said in ((change('t1', 'The dome has to be white'), [('message', 'About the dome: make it grey instead.')]), (change('t1', 'white dome'), [('message', 'About the dome: make it grey instead.')]),
                            # Words of its own that change no more than how far it is say nothing, nor do words that stand nowhere.
                            (change('t1', 'The dome has to be white', stage='doing'), []), (change('t1', 'the board wants it'), [])):
            self.assertEqual(self.said(question, given), said)
        self.assertEqual(self.said({**question, 'message': {'text': 'About the dome. ' * 30}}, change('t1', 'the dome has to be white')), [])

    def test_a_title_that_says_what_nobody_said_is_asked_for_again_and_then_gives_way_to_the_teams_words(self):
        question = {'message': {'text': 'the export button does nothing on Safari :('}, 'tasks': [{'id': 't1', 'title': 'Export button'}]}
        def titled(task, *answers, sure=True):
            asked, given = [], iter(answers)
            talk = Talk(question)
            _, title = talk.title(talk.copied(change(task, 'the export button does nothing on safari', sure=sure)), lambda kind, said: asked.append(said.get('not_said')) or made(next(given)))
            return title, asked
        good, bad = 'Export button does nothing on Safari', 'Fix export button crash on Safari 17'
        self.assertEqual(titled('new', good), (good, [None]))
        self.assertEqual(titled('new', bad, '', good), (good, [None, ['17', 'Fix', 'crash'], ['17', 'Fix', 'crash']]))
        # Three tries are enough: new work is then called by its own words, and a listed task keeps the title it has.
        self.assertEqual(titled('new', bad, bad, bad)[0], 'the export button does nothing on Safari')
        self.assertEqual([titled('t1', bad, bad, bad)[0], titled('t1', 'Export button'), titled('t1', good)[0]], [None, (None, [None]), good])
        # A guess is only kept to be looked at, so nothing is asked for it.
        self.assertEqual([titled('new', sure=False), titled('t1', sure=False)], [('the export button does nothing on Safari', []), (None, [])])

    def test_a_title_in_other_letters_is_a_translation_whatever_its_answer_calls_it(self):
        for language, wanted in (({'title_language': 'English'}, 'Date filter on the orders page'), ({}, 'فیلتر تاریخ برای صفحه سفارش‌ها')):
            talk = Talk({'message': {'text': 'فیلتر تاریخ برای صفحه سفارش‌ها'}, **language})
            self.assertEqual(talk.title(talk.copied(change('new', 'فیلتر تاریخ برای صفحه سفارش‌ها')), lambda kind, said: made('Date filter on the orders page'))[1], wanted)

    def test_a_translation_is_made_of_a_line_that_says_no_more_than_the_words(self):
        said = 'گزارش ماهانه رو به جای سالانه بفرستید'
        good = made('Send the monthly report instead of the yearly one', 'Persian', 'گزارش ماهانه به جای سالانه')
        def titled(*answers):
            asked, given, talk = [], iter(answers), Talk({'message': {'text': said}, 'title_language': 'English'})
            return talk.title(talk.copied(change('new', said)), lambda kind, data: asked.append(data.get('not_said')) or next(given))[1], asked
        self.assertEqual(titled(good), (good['text'], [None]))
        # One that is its line, untranslated, is none, and a line with more in it than the words is asked for again.
        self.assertEqual(titled(made(said, 'Persian'), good), (good['text'], [None, None]))
        more = made('Weekly sales report', 'Persian', 'گزارش فروش هفتگی')
        self.assertEqual(titled(more, good), (good['text'], [None, ['هفتگی']]))
        # The words of a language come in many forms, so of three such titles the one nearest to the words is taken; one with a number that nobody said never is.
        odd = made('Weekly sales report of the shops', 'Persian', 'گزارش هفتگی فروشگاه‌ها')
        self.assertEqual(titled(odd, more, odd)[0], more['text'])
        self.assertEqual(titled(*[made('Report of 2031', 'Persian', 'گزارش ماهانه')] * 3)[0], said)

    def test_a_guess_of_an_earlier_read_gets_its_title_once_it_is_added(self):
        question = {'message': {'at': '2031-03-14 10:00', 'from': 'Bo', 'text': 'Yes, before the visit.'},
                    'suggested': [{'id': 's1', 'title': 'we could paint the dome white', 'said': [{'at': '2031-03-13 09:00', 'from': 'Ana', 'says': 'we could paint the dome white'}]}]}
        for words, more in (((), []), (('before the visit',), [{'words': ['before the visit']}])):
            asked, talk = [], Talk(question)
            given = talk.copied(change('s1', *words, stage='todo'))
            self.assertEqual(talk.title(given, lambda kind, said: asked.append(said) or made('Paint the dome white'))[1], 'Paint the dome white')
            self.assertEqual(asked, [{'said': [{'words': ['we could paint the dome white']}, *more]}])
        self.assertIsNone(talk.title(talk.copied(change('s1', sure=False)), None)[1])

    def test_only_a_title_of_new_words_is_set(self):
        question = {'message': {'text': 'Paint the dome white.'}, 'tasks': [{'id': 't1', 'title': 'Dome'}, {'id': 't2', 'title': 'Lens'}]}
        talk = Talk(question)
        changes = [talk.copied(one) for one in (change('t1', 'paint the dome white'), change('t2', stage='done'), change('new', 'Paint the dome white', stage='todo'))]
        answers = iter(['Dome', 'Paint the dome white'])
        with patch('services.hermes.task_words.AT_ONCE', 1):
            self.assertEqual([(one['title'], one['set']) for one in talk.titled(changes, lambda kind, said: made(next(answers)))],
                             [('', ['words']), ('', ['stage']), ('Paint the dome white', ['title', 'words', 'stage'])])

    def test_what_a_title_may_not_say(self):
        safari, export = 'hey Mira, the export button does nothing on Safari :(', 'Exports over 1,000 rows time out, maybe split the file? see src/export/run.py, it was #212'
        for title, source, translated, wrong in (
                ('Export button does nothing on Safari', safari, False, []), ('Fix export button on Safari', safari, False, ['Fix']),
                ('Improve export button performance on Safari', safari, False, ['Improve', 'performance']), ('Exporting buttons on Safari 17', safari, False, ['17']),
                ('Split the export file over 1000 rows', export, False, []), ('Split exports over 1,500 rows', export, False, ['1,500']),
                ('Split src/export/run.py', export, False, []), ('Split src/export/main.py', export, False, ['src/export/main.py']), ('Split #212', export, False, []), ('Split #213', export, False, ['#213']),
                ('Add a dark theme', 'I added a dark theme', False, []), ('OCR for scanned files', 'we need it for scanned files', False, ['OCR']),
                # Of a translation only the numbers, links and names of files can be checked.
                ('Split files of more than 1000 rows', 'فایل‌های بیشتر از ۱۰۰۰ ردیف رو جدا کنیم', True, []), ('Split files of more than 2000 rows', 'فایل‌های بیشتر از ۱۰۰۰ ردیف رو جدا کنیم', True, ['2000']),
                ('Export button does nothing', 'Der Export-Knopf tut nichts', True, []), ('Fix export button on Safari', safari, True, ['Fix'])):
            self.assertEqual(unsaid(title, source, translated), wrong, title)

    def test_letters_stand_where_they_do_in_the_text(self):
        letters, places = plain('Ａ ß-۱ كي')
        self.assertEqual((letters, places), ('ass1کی', [0, 2, 2, 4, 6, 7]))


if __name__ == '__main__':
    unittest.main()
