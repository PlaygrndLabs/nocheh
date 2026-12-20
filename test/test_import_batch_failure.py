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

    def batch(self, error):
        with tempfile.TemporaryDirectory() as state:
            job, lease = str(uuid.uuid4()), str(uuid.uuid4())
            directory = Path(state) / 'admin/jobs' / job; directory.mkdir(parents=True)
            preview, mapping = {'sha256': 'a' * 64, 'messages': 60}, {}
            (directory / 'job.json').write_text(json.dumps({'preview': preview, 'mapping': mapping, 'review_approved': False}))
            fingerprint = digest(canonical({'sha256': preview['sha256'], 'mapping': mapping, 'review_approved': False, 'total': 60}))
            with mock.patch.object(workflow_jobs, 'load', return_value={'TELEGRAM_OWNER_ID': '1'}), \
                    mock.patch.object(workflow_jobs, 'API', return_value=None), \
                    mock.patch.object(workflow_jobs, 'check_mapping'), \
                    mock.patch.object(workflow_jobs, 'run', side_effect=error):
                with self.assertRaises(ValueError) as caught:
                    workflow_jobs.import_batch(Path(state), {'job': job, 'lease': lease, 'configuration_hash': fingerprint,
                                                             'completed': 0, 'duplicates': 0, 'learning_after': 0})
            return str(caught.exception)

    def test_a_refused_batch_names_the_storage_reason(self):
        self.assertEqual(self.batch(refused(503, b'{"error":"service_unavailable"}')), 'service_unavailable')
        self.assertEqual(self.batch(refused(502, b'<html>gateway</html>')), 'archive_http_502')
        self.assertEqual(self.batch(ValueError('export_integrity_failed')), 'export_integrity_failed')


if __name__ == '__main__':
    unittest.main()
