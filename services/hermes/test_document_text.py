"""Documents read by Hermes's own reader for Nocheh's preparation step."""
import base64
import errno
import io
import sys
import tempfile
import types
import unittest
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from services.hermes import document_text, usage
from tools.operations.provider import usage as provider_usage


class ExtractionError(Exception):
    pass


def reader(text=None, error=None):
    module = types.ModuleType('tools.read_extract')
    module.ExtractionError = ExtractionError
    module.is_extractable_document = lambda name: name.endswith(('.docx', '.pdf', '.pptx'))
    module.calls = []

    def extract(data, name):
        module.calls.append(name)
        if error: raise error
        return text
    module.extract_document_bytes = extract
    return module


class DocumentTextTests(unittest.TestCase):
    def read(self, module, name='', mime=''):
        with patch.dict(sys.modules, {'tools.read_extract': module}):
            return document_text.read(b'synthetic bytes', {'name': name, 'mime_type': mime})

    def test_the_type_comes_from_the_name_then_the_mime_type(self):
        module = reader('Synthetic slide about the garden club\n')
        self.assertEqual(self.read(module, 'Board/plan.PPTX'), {'state': 'done', 'text': 'Synthetic slide about the garden club\n'})
        self.assertEqual(self.read(module, 'scan', 'application/pdf; charset=binary')['state'], 'done')
        self.assertEqual(module.calls, ['document.pptx', 'document.pdf'], 'the original name never reaches the reader')
        self.assertEqual(self.read(reader('x'), 'notes.bin'), {'state': 'done', 'text': 'synthetic bytes'}, 'any other UTF-8 file is text')

    def test_text_files_are_read_as_they_are_at_any_size_and_in_any_common_encoding(self):
        def read(data, name='', mime=''):
            with patch.dict(sys.modules, {'tools.read_extract': reader('never')}):
                return document_text.read(data, {'name': name, 'mime_type': mime})
        long = ('Synthetic garden club log line, سلام\n' * 20000).encode()
        self.assertGreater(len(long), 200000)
        self.assertEqual(read(long, 'club.log'), {'state': 'done', 'text': long.decode()})
        page = '<!DOCTYPE html><html><head><style>p{}</style></head><body><p>Synthetic page</p></body></html>\n' * 3000
        self.assertEqual(read(page.encode(), 'saved.html')['text'], page, 'a web page keeps its markup')
        self.assertEqual(read('Synthetic note\n'.encode('utf-16'), 'note.txt'), {'state': 'done', 'text': 'Synthetic note\n'})
        self.assertEqual(read(b'\xef\xbb\xbfSynthetic', 'a.md'), {'state': 'done', 'text': 'Synthetic'})
        # Older Windows files write Persian with the Arabic yeh and kaf this encoding has.
        persian = 'اين يك يادداشت ساختگي درباره باشگاه باغباني است و جلسه بعدي سه\u200cشنبه است.\n' * 20
        self.assertEqual(read(persian.encode('cp1256'), 'notes.txt')['text'], persian, 'an older Windows encoding is read by its best fit')
        self.assertEqual(read(persian.encode('cp1256'), 'notes.bin'), {'state': 'unsupported'}, 'only when the name or type says text')
        self.assertEqual(read(persian.encode('cp1256'), 'notes', 'text/plain; charset=windows-1256')['state'], 'done')
        self.assertEqual(read(bytes(range(256)) * 10, 'blob.dat'), {'state': 'unsupported'})
        big = read(('a' * 1000 + '\n').encode() * 1100, 'big.csv')['text']
        self.assertTrue(big.endswith('[The rest of this document is not included.]') and len(big) < document_text.TEXT_LIMIT + 100)

    def test_a_zip_file_lists_the_files_it_holds_without_reading_them(self):
        made = io.BytesIO()
        with zipfile.ZipFile(made, 'w', zipfile.ZIP_DEFLATED) as archive:
            archive.writestr('reports/', '')
            archive.writestr('reports/plan.pdf', b'%PDF-1.4 synthetic' * 100)
            archive.writestr('photo.jpg', b'\xff\xd8' + b'x' * 3000)
        with patch.dict(sys.modules, {'tools.read_extract': reader('never')}) as _, \
                patch.object(document_text, 'suffix', return_value=''):
            listed = document_text.read(made.getvalue(), {'name': 'bundle.zip', 'mime_type': 'application/zip'})
            self.assertEqual(listed, {'state': 'done', 'text': 'This ZIP file holds 2 files; the files inside are not read:\n'
                                      '- reports/plan.pdf (1.8 KB)\n- photo.jpg (2.9 KB)\n'})
            with patch.object(document_text, 'LISTED', 1):
                self.assertTrue(document_text.read(made.getvalue(), {})['text'].endswith('- and 1 more\n'))
            self.assertEqual(document_text.read(b'PK\x03\x04 broken', {'name': 'x.zip'}), {'state': 'unreadable'})
            empty = io.BytesIO()
            zipfile.ZipFile(empty, 'w').close()
            self.assertEqual(document_text.read(empty.getvalue(), {})['text'], 'This ZIP file holds no files.\n')

    def test_scanned_and_broken_documents_say_so(self):
        self.assertEqual(self.read(reader(error=ExtractionError('NeedsOcrError: pages 1-3')), 'a.pdf'), {'state': 'scanned'})
        self.assertEqual(self.read(reader(error=ExtractionError('MalformedError: bad zip')), 'a.docx'), {'state': 'unreadable'})
        self.assertEqual(self.read(reader('  \n'), 'a.docx'), {'state': 'unreadable'})

    def test_hermes_agent_notes_become_a_plain_note_and_long_text_is_cut(self):
        noted = '[EXTRACTION COVERAGE WARNING: 2 of 3 pages in this PDF yielded no text. render with pdftoppm ... ranges.]\n## Synthetic total\n'
        self.assertEqual(self.read(reader(noted), 'a.pdf')['text'], document_text.SCANNED + '## Synthetic total\n')
        long = self.read(reader('a' * (document_text.TEXT_LIMIT + 5)), 'a.docx')['text']
        self.assertTrue(long.startswith('a' * document_text.TEXT_LIMIT) and long.endswith('[The rest of this document is not included.]'))

    def test_the_file_is_read_by_nocheh_reader(self):
        body = {'bytes_base64': base64.b64encode(b'synthetic').decode(), 'name': 'a.docx', 'mime_type': 7}
        with patch.object(document_text.reader_client, 'read', return_value=({'state': 'done', 'text': 'Synthetic', 'size': 0}, b'')) as read:
            self.assertEqual(document_text.extract(body), {'state': 'done', 'text': 'Synthetic'})
        read.assert_called_once_with('document', b'synthetic', {'name': 'a.docx', 'mime_type': ''})
        for answer in ({'state': 'failed', 'reason': 'timed_out'}, {'state': 'surprise'}, {}):
            with patch.object(document_text.reader_client, 'read', return_value=(answer, b'')):
                self.assertEqual(document_text.extract(body), {'state': 'unreadable'})
        with patch.object(document_text.reader_client, 'read', side_effect=document_text.reader_client.ReaderUnavailable('busy')), \
                self.assertRaises(document_text.reader_client.ReaderUnavailable):
            document_text.extract(body)
        with patch.object(document_text, 'LIMIT', 3), patch.object(document_text.reader_client, 'read') as read:
            self.assertEqual(document_text.extract(body), {'state': 'too_large'})
            read.assert_not_called()

    def test_a_write_that_found_no_room_or_was_refused_is_counted_once_and_a_broken_file_is_not(self):
        full = OSError(errno.ENOSPC, 'No space left on device')
        refused = OSError(errno.EROFS, 'Read-only file system')
        chained = ExtractionError('OSError: no room')
        chained.__cause__ = full
        hint = {'name': 'a.docx', 'mime_type': ''}
        with patch.dict(sys.modules, {'tools.read_extract': reader(error=chained)}):
            self.assertEqual(document_text.answer(b'x', hint), {'state': 'unreadable', 'write_failure': 'temp_full'})
        with patch.dict(sys.modules, {'tools.read_extract': reader(error=refused)}):
            self.assertEqual(document_text.answer(b'x', hint), {'state': 'unreadable', 'write_failure': 'read_only'})
        # Only the error's number counts: a file can choose an error's words.
        with patch.dict(sys.modules, {'tools.read_extract': reader(error=ExtractionError('[Errno 28] No space left on device'))}):
            self.assertEqual(document_text.answer(b'x', hint), {'state': 'unreadable'})
        with patch.dict(sys.modules, {'tools.read_extract': reader(error=ValueError('synthetic bug'))}), \
                self.assertRaises(ValueError):
            document_text.answer(b'x', hint)

        body = {'bytes_base64': base64.b64encode(b'synthetic').decode(), 'name': 'a.docx'}
        child = lambda answer: patch.object(document_text.reader_client, 'read', return_value=(answer, b''))
        with tempfile.TemporaryDirectory() as state:
            target = Path(state) / 'hermes/usage/usage.sqlite'
            target.parent.mkdir(parents=True)
            with patch.object(usage, 'DATABASE', target):
                with child({'state': 'unreadable', 'write_failure': 'temp_full'}):
                    self.assertEqual(document_text.extract(body), {'state': 'unreadable'}, 'the file gets today’s status')
                with child({'state': 'unreadable', 'write_failure': 'made-up'}):
                    self.assertEqual(document_text.extract(body), {'state': 'unreadable'})
                with child({'state': 'done', 'text': 'Synthetic'}):
                    document_text.extract(body)
            day = datetime.now(timezone.utc).strftime('%Y-%m-%d')
            self.assertEqual(provider_usage.reader_rows(state, day),
                             [{'day': day, 'reader': 'document', 'done': 1, 'temp_full': 1, 'read_only': 0}])


if __name__ == '__main__':
    unittest.main()
