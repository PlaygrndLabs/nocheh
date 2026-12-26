"""The finder's fixed rules (ADR-0517): made-up values only. Keys are built from parts, so no file holds a whole one."""
import unittest

from services.finder.patterns import spans


def found(text):
    return sorted({text[start:end] for start, end in spans(text)})


class PatternTests(unittest.TestCase):
    def test_provider_key_formats(self):
        keys = ('sk-' + 'proj-' + 'Ab3' * 10, 'gh' + 'p_' + 'x7Y' * 12, 'xo' + 'xb-' + '1234-abcd-EFGH', 'sk' + '_live_' + 'Q9w' * 8,
                'AI' + 'za' + 'Sy' + 'k2M' * 11, '123456789:AA' + 'Hd5' * 11, 'hf' + '_' + 'Rt6' * 11, 'AK' + 'IA' + 'ZQ3X' * 4)
        for key in keys:
            self.assertEqual(found(f'use {key} for the deploy'), [key], key)

    def test_a_value_after_its_label(self):
        cases = {'password=2341414': '2341414', 'my pass is Blue-Fox_99 now': 'Blue-Fox_99', 'otp: 482913': '482913',
                 'رمز عبور: Kx9mPq22': 'Kx9mPq22', 'کد تایید ۴۸۲۹۱۳ است': '۴۸۲۹۱۳', 'ramz wifi: sabz1403': 'sabz1403',
                 'توکن ربات: tk88Lw0q': 'tk88Lw0q', 'pin 4471.': '4471'}
        for text, value in cases.items():
            self.assertEqual(found(text), [value], text)

    def test_links_headers_and_recovery_phrases(self):
        self.assertEqual(found('postgres://app:s3cretPw@db.example.test/app'), ['s3cretPw'])
        self.assertEqual(found('Authorization: Bearer abcDEF123456789xyz'), ['abcDEF123456789xyz'])
        phrase = ' '.join(['apple', 'river', 'stone', 'cloud', 'lamp', 'tiger', 'grass', 'ocean', 'pencil', 'mirror', 'garden', 'violet'])
        self.assertEqual(found('recovery phrase: ' + phrase), [phrase])

    def test_plain_words_and_ids_are_not_secrets(self):
        for text in ('the password is in the drawer', 'send me the code for the landing page', 'pin the message please',
                     'token 8c6f0b2e-4d1a-4b7e-9f3a-2c5d6e7f8a9b was retired', 'secret ' + 'ab12' * 16,
                     'کد پروژه را بفرست', 'the meeting is at 1400 near gate 12', 'call me on Friday'):
            self.assertEqual(found(text), [], text)

    def test_code_and_pin_alone_take_only_digits(self):
        self.assertEqual(found('code: Alpha42x'), [])
        self.assertEqual(found('code: 5521'), ['5521'])


if __name__ == '__main__':
    unittest.main()
