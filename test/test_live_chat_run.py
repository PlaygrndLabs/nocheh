"""Live chat replay: the graders that read a real model's answers, and which changes run it."""
import unittest
from datetime import date, datetime

from tools.acceptance.live_chat_run import LiveChats, clock_times, jalali, mentions, says_day, says_weekday, thousands, times_between
from tools.acceptance.real_model_run import affects_agent


class AnswerGraderTests(unittest.TestCase):
    def test_a_number_counts_only_as_a_whole_number(self):
        self.assertTrue(mentions('The budget is 12,000 dollars.', '12000'))
        self.assertTrue(mentions('بودجه ۱۲۰۰۰ دلار است', '12000'))
        self.assertFalse(mentions('The budget is 120,000 dollars.', '12000'))
        self.assertTrue(mentions('Paper Moon prints it.', 'paper moon'))

    def test_thousands_are_read_in_every_usual_spelling(self):
        for text in ('12,000', '12000', '12k', '12 K', '12 thousand', '۱۲ هزار', '۱۲٬۰۰۰', 'about 12.000 dollars'):
            self.assertTrue(thousands(text, 12), text)
        for text in ('120,000', '112,000', '1,200', '15k', 'twelve'):
            self.assertFalse(thousands(text, 12), text)

    def test_a_weekday_is_never_found_inside_another_days_name(self):
        self.assertTrue(says_weekday('جلسه شنبه است', 'شنبه'))
        for text in ('جلسه دوشنبه است', 'جلسه سه‌شنبه است', 'جلسه سه شنبه است', 'یک شنبه'):
            self.assertFalse(says_weekday(text, 'شنبه'), text)
        for text in ('سه‌شنبه', 'سهشنبه', 'سه شنبه'):
            self.assertTrue(says_weekday(text, 'سه‌شنبه'), text)
        self.assertTrue(says_weekday('روز جمعه', 'جمعه'))
        # Persian punctuation right after the name, as a real answer wrote it.
        self.assertTrue(says_weekday('امروز دوشنبه، ۹ آذر ۱۴۰۵ است', 'دوشنبه'))
        self.assertTrue(says_weekday('امروز شنبه؟', 'شنبه'))
        self.assertFalse(says_weekday('روز پنج‌شنبه', 'جمعه'))

    def test_a_day_of_the_month_is_read_in_digits_or_persian_words(self):
        for text, day in (('امروز سه‌شنبه، اول دسامبر ۲۰۲۶ است.', 1), ('یکم دسامبر', 1), ('دهم آذر', 10), ('بیست و یکم', 21),
                          ('بیست‌ویکم', 21), ('سی‌ام', 30), ('سی ام', 30), ('بیست و سوم', 23), ('روز ۱۲ است', 12)):
            self.assertTrue(says_day(text, day), text)
        for text, day in (('دوازدهم', 2), ('یکم', 11), ('اولین بار', 1), ('سیزدهم', 3), ('بیست و یکم', 1), ('روز ۱۲', 1)):
            self.assertFalse(says_day(text, day), text)

    def test_solar_hijri_dates(self):
        self.assertEqual(jalali(date(2026, 11, 28)), (1405, 9, 7))
        self.assertEqual(jalali(date(2025, 3, 21)), (1404, 1, 1))
        self.assertEqual(jalali(date(2025, 3, 20)), (1403, 12, 30))

    def test_clock_times_are_read_as_written_and_in_the_afternoon(self):
        self.assertEqual(clock_times('at 15:30'), {930})
        self.assertEqual(clock_times('at 3:30'), {210, 930})
        self.assertEqual(clock_times('ساعت ۴:۰۵'), {245, 965})
        self.assertEqual(clock_times('25:10 and 9:75'), set())
        start = datetime(2026, 11, 30, 23, 58)
        self.assertEqual(times_between(start, datetime(2026, 12, 1, 0, 1)), {1438, 1439, 0, 1})


class AgentChangeTests(unittest.TestCase):
    def test_only_changes_that_reach_the_agent_run_the_real_model(self):
        for paths in (['dashboard/src/pages/Chats.tsx'], ['docs/adr/0001.md', 'README.md'], ['test/store-chat-sends.test.ts'],
                      ['.github/workflows/checks.yml', 'tools/development/check_all.py'],
                      ['tools/operations/archive/knowledge.py', 'services/hermes/test_knowledge_cli.py'], []):
            self.assertFalse(affects_agent(paths), paths)
        for paths in (['src/prompts.ts'], ['services/hermes/agent_turns.py'], ['deploy/upstreams.lock.json'],
                      ['dashboard/src/App.tsx', 'services/telegram/sends.py'], ['tools/acceptance/live_chat_run.py'],
                      ['tools/operations/security/approvals.py'], ['services/hermes/prompts.py']):
            self.assertTrue(affects_agent(paths), paths)


if __name__ == '__main__':
    unittest.main()


class LaterMessageTests(unittest.TestCase):
    def test_an_answer_that_comes_after_the_turn_is_found_and_the_reply_itself_is_not(self):
        def message(chat, text, card=False):
            markup = {'inline_keyboard': [[{'text': 'Approve', 'callback_data': 'a1'}]]} if card else {}
            return {'message': {'chat': {'id': chat}, 'text': text}, 'parameters': {'reply_markup': markup}}
        reply = message(1, 'Checking her chat about the logo; the answer comes separately.')
        sent = [message(1, 'earlier logo'), reply, message(2, 'logo elsewhere'), message(1, 'Approve the logo?', card=True),
                message(1, '🔒 From Sara’s private chat: she asked to be reminded about the logo.')]
        runner = LiveChats.__new__(LiveChats)
        runner.f = type('F', (), {'sent': lambda self: sent})()
        from tools.acceptance.telegram_scenarios import Scenarios
        runner.s = type('S', (), {'is_card': staticmethod(Scenarios.is_card)})()
        self.assertIs(runner.later_message(1, 1, [reply], 'logo', seconds=0), sent[4])
        self.assertIsNone(runner.later_message(1, 1, [reply], 'brochure', seconds=0))
