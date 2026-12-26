"""The local finder beside the model's secret check (ADR-0517): only counts and shapes are kept, never a text or a value,
a finder that is down or busy is counted and never waited for, and off stops it."""
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from services.hermes import finder_client


class SideBySideTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name) / 'finder' / 'side-by-side.json'

    def side(self, finder, day='2026-01-02'):
        return finder_client.SideBySide(self.state, finder, lambda: day)

    def test_only_counts_and_shapes_are_kept(self):
        def finder(texts):
            return [[[t.find('Kx9mPq22'), t.find('Kx9mPq22') + 8]] if 'Kx9mPq22' in t else [] for t in texts], 31
        parts = ['wifi password: Kx9mPq22', 'otp 4821 for the bank', 'nothing']
        self.side(finder).run(parts, ['Kx9mPq22', '4821'])
        written = self.state.read_text()
        for value in ('Kx9mPq22', '4821', 'wifi', 'bank'):
            self.assertNotIn(value, written)
        day = json.loads(written)['2026-01-02']
        self.assertEqual({key: day[key] for key in ('checks', 'texts', 'model', 'local', 'both', 'model_only', 'local_only', 'ms')},
                         {'checks': 1, 'texts': 3, 'model': 2, 'local': 1, 'both': 1, 'model_only': 1, 'local_only': 0, 'ms': 31})
        self.assertEqual(day['model_only_shapes'], {'4:digits': 1})

    def test_one_value_inside_the_other_counts_as_both(self):
        result = finder_client.compared(['token: ab12cd34ef'], ['ab12cd34ef', 'Zz-99-long-pass'])
        self.assertEqual((result['both'], result['model_only'], result['local_only']), (1, 0, 1))
        self.assertEqual(result['local_only_shapes'], ['15:digits+latin+symbols'])

    def test_a_finder_that_is_down_is_counted(self):
        def down(texts):
            raise finder_client.FinderUnavailable('FileNotFoundError')
        side = self.side(down)
        side.run(['otp 4821'], ['4821'])
        side.run(['otp 4821'], ['4821'])
        self.assertEqual(json.loads(self.state.read_text())['2026-01-02'], {'unavailable': 2, 'ms_max': 0})

    def test_a_full_queue_is_skipped_not_waited_for_and_off_stops_it(self):
        release = threading.Event()

        def slow(texts):
            release.wait(5)
            return [[] for _ in texts], 1
        side = self.side(slow)
        threads = [side.submit(['a'], []) for _ in range(finder_client.WAITING)]
        side.submit(['a'], [])
        release.set()
        for thread in threads:
            thread.join(5)
        day = json.loads(self.state.read_text())['2026-01-02']
        self.assertEqual((day['skipped'], day['checks']), (1, finder_client.WAITING))
        with patch.dict(os.environ, {'NOCHEH_FINDER': 'off'}):
            self.assertIsNone(side.submit(['a'], []))

    def test_old_days_are_dropped(self):
        for number in range(finder_client.DAYS + 3):
            self.side(lambda texts: ([[] for _ in texts], 0), f'2026-01-{number:02d}' if number < 32 else f'2026-02-{number - 31:02d}').run(['a'], [])
        self.assertEqual(len(json.loads(self.state.read_text())), finder_client.DAYS)

    def test_find_reads_the_socket_answer(self):
        import socket
        import socketserver
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = os.path.join(folder.name, 'f.sock')

        class Handler(socketserver.StreamRequestHandler):
            def handle(self):
                texts = json.loads(self.rfile.readline())['texts']
                self.wfile.write(json.dumps({'spans': [[[0, 4]] for _ in texts], 'ms': 3}).encode() + b'\n')
        running = socketserver.UnixStreamServer(path, Handler)
        threading.Thread(target=running.serve_forever, daemon=True).start()
        self.addCleanup(running.server_close)
        self.addCleanup(running.shutdown)
        with patch.dict(os.environ, {finder_client.SOCKET: path}):
            self.assertEqual(finder_client.find(['abcd', 'efgh']), ([[[0, 4]], [[0, 4]]], 3))
        with patch.dict(os.environ, {finder_client.SOCKET: path + '.missing'}), self.assertRaises(finder_client.FinderUnavailable):
            finder_client.find(['abcd'])


class FinderAsTheCheckTests(unittest.TestCase):
    """NOCHEH_FINDER=on: the finder is the secret check, and no outside model reads a text to check it."""

    def test_its_literals_are_each_value_once_and_an_odd_mode_is_shadow(self):
        found = ([[[9, 24]], [], [[4, 19], [0, 3]]], 5)
        with patch.object(finder_client, 'find', return_value=found) as asked:
            self.assertEqual(finder_client.literals('password Tulip-Harbor-58\x1fhello\x1fkey Tulip-Harbor-58', '\x1f'), ['Tulip-Harbor-58', 'key'])
        self.assertEqual(asked.call_args.args[0], ['password Tulip-Harbor-58', 'hello', 'key Tulip-Harbor-58'])
        for value, expected in (('on', 'on'), ('off', 'off'), ('shadow', 'shadow'), ('ON', 'shadow'), ('', 'shadow')):
            with patch.dict(os.environ, {'NOCHEH_FINDER': value}): self.assertEqual(finder_client.mode(), expected)

    def test_the_check_route_never_calls_the_model_and_fails_closed(self):
        from . import runtime
        handler = runtime.Handler.__new__(runtime.Handler)
        handler.path = '/internal/detect'
        with patch.dict(os.environ, {'NOCHEH_FINDER': 'on'}), patch.object(runtime, 'detect_literals') as model, \
                patch.object(runtime, 'finder_literals', return_value=['Tulip-Harbor-58']), patch.object(runtime.SIDE_BY_SIDE, 'submit') as side:
            self.assertEqual(handler.dispatch({'text': 'password Tulip-Harbor-58'}), {'literals': ['Tulip-Harbor-58']})
        model.assert_not_called()
        side.assert_not_called()
        with patch.dict(os.environ, {'NOCHEH_FINDER': 'on'}), patch.object(runtime, 'detect_literals') as model, \
                patch.object(runtime, 'finder_literals', side_effect=finder_client.FinderUnavailable('OSError')):
            with self.assertRaises(finder_client.FinderUnavailable): handler.dispatch({'text': 'password Tulip-Harbor-58'})
        model.assert_not_called()


if __name__ == '__main__':
    unittest.main()
