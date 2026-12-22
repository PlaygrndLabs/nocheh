"""A failed import batch names the storage API's own reason, not just "HTTPError"."""
import io
import json
import tempfile
import unittest
import uuid
from email.message import Message
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError
from tools.operations.archive.archive import canonical, digest, error_code
from tools.operations.workflows import workflow_jobs


def refused(status, body):
    return HTTPError('http://storage.invalid/v1/import', status, 'refused', Message(), io.BytesIO(body))


class ImportBatchFailureTests(unittest.TestCase):
    def test_only_a_plain_code_is_passed_on(self):
        self.assertEqual(error_code(refused(400, b'{"error":"invalid_base64"}'), 'fallback'), 'invalid_base64')
        self.assertEqual(error_code(refused(503, b'{"error":"Bad text: a message"}'), 'fallback'), 'fallback')
        self.assertEqual(error_code(refused(502, b'<html>gateway</html>'), 'fallback'), 'fallback')

    def batch(self, error, tags=('OTR',), now=('otr',), completed=0, upload=True):
        with tempfile.TemporaryDirectory() as state:
            job, lease = str(uuid.uuid4()), str(uuid.uuid4())
            directory = Path(state) / 'admin/jobs' / job; directory.mkdir(parents=True)
            preview, mapping = {'sha256': 'a' * 64, 'file': 'result.json', 'messages': 60, **({} if tags is None else {'off_record_tags': list(tags)})}, {}
            if upload: (directory / 'result.json').write_text('{}')
            (directory / 'job.json').write_text(json.dumps({'preview': preview, 'mapping': mapping, 'review_approved': False}))
            fingerprint = digest(canonical({'sha256': preview['sha256'], 'mapping': mapping, 'review_approved': False, 'total': 60}))
            with mock.patch.object(workflow_jobs, 'load', return_value={'TELEGRAM_OWNER_ID': '1'}), \
                    mock.patch.object(workflow_jobs, 'API', return_value=None), \
                    mock.patch.object(workflow_jobs, 'off_record_tags', return_value=now), \
                    mock.patch.object(workflow_jobs, 'check_mapping'), \
                    mock.patch.object(workflow_jobs, 'run', side_effect=error):
                with self.assertRaises(ValueError) as caught:
                    workflow_jobs.import_batch(Path(state), {'job': job, 'lease': lease, 'configuration_hash': fingerprint,
                                                             'completed': completed, 'duplicates': 0, 'learning_after': 0})
            return str(caught.exception)

    def test_a_refused_batch_names_the_storage_reason(self):
        self.assertEqual(self.batch(refused(503, b'{"error":"service_unavailable"}')), 'service_unavailable')
        self.assertEqual(self.batch(refused(502, b'<html>gateway</html>')), 'archive_http_502')
        self.assertEqual(self.batch(ValueError('export_integrity_failed')), 'export_integrity_failed')

    def test_an_import_does_not_start_once_the_off_record_tags_changed_since_its_preview(self):
        ran = ValueError('ran')
        self.assertEqual(self.batch(ran, now=('OTR', 'secret')), 'off_record_tags_differ')
        self.assertEqual(self.batch(ran, tags=('OTR', 'OFR'), now=('ofr', 'otr')), 'ran')
        self.assertEqual(self.batch(ran, tags=('straße',), now=('strasse',)), 'off_record_tags_differ')
        self.assertEqual(self.batch(ran, tags=None), 'off_record_tags_differ', 'a preview made before the tags were a setting')
        # One already under way goes on with its own tags, so every batch reads the same messages.
        self.assertEqual(self.batch(ran, now=('OTR', 'secret'), completed=50), 'ran')
        # The one-time removal deletes an upload that was not checked with the tags, so one that stopped partway cannot go on.
        self.assertEqual(self.batch(FileNotFoundError('result.json'), completed=50, upload=False), 'off_record_tags_differ')


if __name__ == '__main__':
    unittest.main()
