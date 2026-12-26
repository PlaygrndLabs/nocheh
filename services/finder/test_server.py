"""nocheh-finder's socket (ADR-0517): answers in order, refuses what it cannot take, and a model that cannot load fails
the health check. The model is a stand-in here; the image's own check loads the real one."""
import json
import os
import socket
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from services.finder import model, server


class Stand:
    def spans(self, text):
        start = text.find('blue moon')
        return [(start, start + 9)] if start >= 0 else []


def ask(path, line):
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(5)
        connection.connect(path)
        connection.sendall(line)
        connection.shutdown(socket.SHUT_WR)
        return json.loads(connection.makefile('rb').readline())


class ServerTests(unittest.TestCase):
    def serve(self, load):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = os.path.join(folder.name, 'finder.sock')
        running = server.Server(path, server.Finder(load))
        threading.Thread(target=running.serve_forever, daemon=True).start()
        self.addCleanup(running.server_close)
        self.addCleanup(running.shutdown)
        return path

    def test_both_parts_are_joined_per_text_in_order(self):
        path = self.serve(Stand)
        texts = ['nothing here', 'password=blue moon then otp 4821', 'the blue moon rises']
        answer = ask(path, json.dumps({'texts': texts}).encode() + b'\n')
        self.assertEqual(answer['spans'], [[], [[9, 18], [28, 32]], [[4, 13]]])
        self.assertTrue(server.health(path))

    def test_requests_it_cannot_take_are_refused(self):
        path = self.serve(Stand)
        for line in (b'{"texts": "one"}\n', b'{"texts": [1]}\n', b'not json\n', b'{"texts": []}',
                     json.dumps({'texts': ['a' * (server.LIMIT + 1)]}).encode() + b'\n'):
            self.assertEqual(ask(path, line), {'error': 'invalid_request'}, line[:40])

    def test_a_model_that_cannot_load_fails_health_and_every_request(self):
        def broken():
            raise OSError('no weights')
        path = self.serve(broken)
        self.assertEqual(ask(path, b'{"texts": ["otp 4821"]}\n'), {'error': 'model_unavailable'})
        self.assertFalse(server.health(path))

    def test_off_loads_no_model_until_a_text_comes(self):
        loads = []
        def counted():
            loads.append(1)
            return Stand()
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = os.path.join(folder.name, 'finder.sock')
        finder = server.Finder(counted)
        finder.idle = True
        running = server.Server(path, finder)
        threading.Thread(target=running.serve_forever, daemon=True).start()
        self.addCleanup(running.server_close)
        self.addCleanup(running.shutdown)
        self.assertTrue(server.health(path))
        self.assertEqual(loads, [])
        self.assertEqual(ask(path, b'{"texts": ["the blue moon"]}\n')['spans'], [[[4, 13]]])
        self.assertEqual(loads, [1])

    def test_model_ids_and_uuids_are_not_findings(self):
        class Eager:
            def spans(self, text):
                return [(0, len(text))]
        path = self.serve(Eager)
        texts = ['id 3f2b9c1e-8d4a-4f6b-9e2c-7a1d5b8c0e3f', 'ab12' * 16, 'Kx9-long-key-77']
        self.assertEqual(ask(path, json.dumps({'texts': texts}).encode() + b'\n')['spans'], [[], [], [[0, 15]]])


class ModelTests(unittest.TestCase):
    def test_tags_become_secret_spans_and_other_kinds_are_left(self):
        secret = 1 + model.KINDS.index('secret') * 4
        person = 1 + model.KINDS.index('private_person') * 4
        offsets = [(0, 3), (4, 8), (8, 12), (13, 17), (18, 22), (23, 27)]
        labels = [person + 3, 0, secret, secret + 1, secret + 2, secret + 3]
        self.assertEqual(model.grouped(offsets, labels), [[8, 22, 'secret'], [23, 27, 'secret']])
        self.assertEqual(model.merged('x' * 8 + 'abcd' + ' ' + 'efgh', [[8, 12, 'secret'], [13, 17, 'secret']]), [[8, 17, 'secret']])

    @unittest.skipUnless((model.FOLDER / 'model_q4.onnx').exists(), 'the model is only in the finder image')
    def test_the_real_model_finds_a_password_in_a_sentence(self):
        text = 'Use the password Tulip-Harbor-58 for the staging box.'
        found = [text[start:end] for start, end in model.Model().spans(text)]
        self.assertIn('Tulip-Harbor-58', ' '.join(found))


if __name__ == '__main__':
    unittest.main()
