"""Thin host adapters. Protected files and arguments never enter Inngest history."""
import fcntl
import json
import re
import time
from urllib.error import HTTPError
from services.off_record import tag_key
from tools.operations.archive.archive import API, canonical, digest, error_code, off_record_tags
from tools.operations.installation.configuration import load
from tools.operations.archive.import_job import check_mapping, run, safe_name


def tool_tick(state,body):
    from tools.operations.security.tool_receipts import tick
    for key in ('action_id','workflow_id'):
        if not isinstance(body.get(key),str) or not re.fullmatch('[a-f0-9]{64}',body[key]):raise ValueError('invalid_workflow_identity')
    if not isinstance(body.get('workflow_token'),str) or not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',body['workflow_token']):raise ValueError('invalid_workflow_lease')
    # The executor's existing exact approval, current native preference check,
    # sandbox and durable receipt path remain outside the event engine.
    class WorkerAPI(API):
        def call(self,path,body=None,binary=False,timeout=10):
            return super().call(path,body,binary,15 if path.endswith('/finish') else 10)
    # Leave time for the executor's 90-second overall bound and receipt commit.
    # A large receipt backlog cannot cause the parent to kill a newly started tool.
    admission_deadline=time.monotonic()+120
    worked=tick(state,WorkerAPI(),'wf-'+body['workflow_id'],action_id=body['action_id'],workflow={k:body[k] for k in ('workflow_id','workflow_token')},admit=lambda:time.monotonic()<admission_deadline)
    return {'completed':int(worked)}


def import_batch(state, body):
    job=body['job'];lease=body['lease']
    if not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',job):raise ValueError('invalid_job')
    if not re.fullmatch(r'[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}',lease):raise ValueError('invalid_import_lease')
    directory=state/'admin/jobs'/job
    with (directory/'execution.lock').open('a') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise ValueError('import_batch_busy') from None
        metadata=json.loads((directory/'job.json').read_text())
        preview=metadata['preview'];mapping=metadata['mapping'];approved=metadata.get('review_approved') is True
        fingerprint=digest(canonical({'sha256':preview['sha256'],'mapping':mapping,'review_approved':approved,'total':preview['messages']}))
        if fingerprint!=body['configuration_hash']:raise ValueError('import_configuration_changed')
        # Messages are counted and left out by the tags the export was checked with; the owner may have changed them since.
        if body['completed']==0 and ('off_record_tags' not in preview or {tag_key(tag) for tag in preview['off_record_tags']}!={tag_key(tag) for tag in off_record_tags(state)}):
            raise ValueError('off_record_tags_differ')
        try:
            check_mapping(mapping,load(state)['TELEGRAM_OWNER_ID'],API())
            return run(directory,mapping,body['completed'],API(job,lease),limit=50,duplicates=body['duplicates'],learning_after=body['learning_after'])
        except FileNotFoundError:
            # The one-time removal deletes an upload that was not checked with the list (ADR-0457), so a stopped import cannot go on.
            if (directory/safe_name(preview['file'])).exists():raise
            raise ValueError('off_record_tags_differ') from None
        except HTTPError as error:
            # The storage API's own code is the reason the import keeps; the class name alone would say only "HTTPError".
            raise ValueError(error_code(error,f'archive_http_{error.code}')) from None
