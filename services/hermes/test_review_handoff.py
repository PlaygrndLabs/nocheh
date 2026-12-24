"""A blocked native review must release its HTTP/workflow caller, not its identity."""
import fcntl
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from .review_worker import start,observe
from .scopes import Scopes
from services.chats import Served


class ReviewHandoffTests(unittest.TestCase):
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory();self.addCleanup(self.directory.cleanup)
        self.root=Path(self.directory.name);self.profile=self.root/'profiles'/('nocheh-'+'c'*24)
        self.profile.mkdir(parents=True);self.policy=Scopes({'enabled':True},Served.of('42'))
        self.body={'id':'a'*64,'scope':'42','content':'synthetic protected input','archive_credential':'synthetic credential'}
        self.prepare=patch('services.hermes.review_worker.review_profile',return_value=self.profile)
        self.prepare.start();self.addCleanup(self.prepare.stop)

    def wait_state(self,body,state):
        deadline=time.monotonic()+3
        while time.monotonic()<deadline:
            value=observe(self.root,self.policy,body)
            if value['state']==state:
                # A receipt can become durable immediately before the worker
                # releases its file descriptors. Wait for cleanup before reuse.
                lease=self.root/'nocheh-review-runs'/(body['id']+'.lock')
                if state in ('done','ambiguous','failed') and lease.exists():
                    with lease.open('rb') as file:
                        try:fcntl.flock(file,fcntl.LOCK_EX|fcntl.LOCK_NB)
                        except BlockingIOError:time.sleep(.01);continue
                return value
            time.sleep(.01)
        self.fail('review did not reach '+state)

    def test_handoff_is_bounded_observable_and_replay_safe(self):
        entered=threading.Event();release=threading.Event();finished=threading.Event()
        def native(*args):
            entered.set()
            try:
                if not release.wait(3):raise RuntimeError('fixture_timeout')
                return {'state':'done'}
            finally:finished.set()
        second={**self.body,'id':'b'*64}
        with patch('services.hermes.review_worker._review',side_effect=native) as child:
            try:
                self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
                self.assertTrue(entered.wait(1));self.assertFalse(finished.is_set())
                self.assertEqual(observe(self.root,self.policy,self.body),{'state':'running'})
                self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
                self.assertEqual(start(self.root,self.policy,'model',None,second),{'state':'waiting','error_code':'profile_busy'})
                self.assertFalse((self.root/'nocheh-review-runs'/(second['id']+'.started')).exists())
                self.assertEqual(observe(self.root,self.policy,second),{'state':'not_found'},'a busy start leaves nothing that began')
                with (self.profile/'.turn.lock').open('a') as lock:
                    with self.assertRaises(BlockingIOError):fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                self.assertEqual(child.call_count,1)
            finally:release.set()
            self.wait_state(self.body,'done')
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'done'})
            self.assertEqual(child.call_count,1,'replayed completion never mutates notes again')
            self.assertEqual(start(self.root,self.policy,'model',None,second),{'state':'running'})
            self.wait_state(second,'done');self.assertEqual(child.call_count,2)
        for file in (self.root/'nocheh-review-runs').iterdir():
            self.assertNotIn(b'synthetic',file.read_bytes(),'supervisor receipts contain neither content nor credential')

    def test_lost_supervisor_receipt_reconciles_child_without_relaunch(self):
        journal=self.root/'nocheh-review-runs';journal.mkdir()
        (journal/(self.body['id']+'.started')).write_text('{}')
        with patch('services.hermes.review_worker._review',side_effect=AssertionError('replayed effect')):
            self.assertEqual(observe(self.root,self.policy,self.body),{'state':'ambiguous'})
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'ambiguous'})
            receipts=self.profile/'reviews';receipts.mkdir();(receipts/self.body['id']).write_text('done')
            self.assertEqual(observe(self.root,self.policy,self.body),{'state':'done'})
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'done'})

    def test_a_review_that_failed_without_changing_notes_starts_again(self):
        receipts=self.profile/'reviews';receipts.mkdir()
        def failed(*args):
            (receipts/self.body['id']).write_text('failed');return {'state':'failed','error_code':'assistant_runtime_unavailable'}
        def done(*args):
            (receipts/self.body['id']).write_text('done');return {'state':'done'}
        with patch('services.hermes.review_worker._review',side_effect=failed):
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'failed')
        with patch('services.hermes.review_worker._review',side_effect=done) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'done');self.assertEqual(child.call_count,1)
        (receipts/self.body['id']).write_text('running')
        with patch('services.hermes.review_worker._review',side_effect=AssertionError('replayed effect')):
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'done'},'the supervisor done receipt still wins')
        (self.root/'nocheh-review-runs'/(self.body['id']+'.done')).unlink()
        with patch('services.hermes.review_worker._review',side_effect=AssertionError('replayed effect')):
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'ambiguous'},'a review that may have changed notes never starts again')

    def test_a_failed_review_starts_again_after_its_epoch_profile_is_removed(self):
        import shutil
        receipts=self.profile/'reviews';receipts.mkdir();runs=self.root/'nocheh-review-runs'
        def failed(*args):
            (receipts/self.body['id']).write_text('failed');return {'state':'failed','error_code':'assistant_runtime_unavailable'}
        with patch('services.hermes.review_worker._review',side_effect=failed):
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'failed')
        self.assertTrue((runs/(self.body['id']+'.failed')).is_file())
        # A newer epoch's profile replaces this one, and the idle earlier profile goes with its receipt.
        shutil.rmtree(self.profile);newer=self.root/'profiles'/('nocheh-'+'d'*24);newer.mkdir()
        self.assertEqual(observe(self.root,self.policy,self.body),{'state':'failed'})
        with patch('services.hermes.review_worker.review_profile',return_value=newer), \
                patch('services.hermes.review_worker._review',return_value={'state':'done'}) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'done');self.assertEqual(child.call_count,1)
        self.assertFalse((runs/(self.body['id']+'.failed')).exists(),'a launched review no longer counts as failed')
        # A review that changed notes keeps no failed marker, so losing its profile leaves it uncertain.
        second={**self.body,'id':'b'*64};(newer/'memories').mkdir()
        def wrote(*args):
            (newer/'reviews').mkdir(exist_ok=True);(newer/'reviews'/second['id']).write_text('running')
            (newer/'memories'/'MEMORY.md').write_text('a new note');raise RuntimeError('fixture_stopped')
        with patch('services.hermes.review_worker.review_profile',return_value=newer), \
                patch('services.hermes.review_worker._review',side_effect=wrote):
            self.assertEqual(start(self.root,self.policy,'model',None,second),{'state':'running'})
            self.wait_state(second,'ambiguous')
        self.assertFalse((runs/(second['id']+'.failed')).exists())
        shutil.rmtree(newer)
        with patch('services.hermes.review_worker._review',side_effect=AssertionError('replayed effect')):
            self.assertEqual(start(self.root,self.policy,'model',None,second),{'state':'ambiguous'})

    def test_a_review_the_launcher_refused_counts_as_failed_and_starts_again(self):
        # No turn ran, so the review left no receipt and changed nothing: it is failed, never uncertain, and runs again.
        from .review_worker import LaunchRefused
        runs=self.root/'nocheh-review-runs'
        with patch('services.hermes.review_worker._review',side_effect=LaunchRefused('review_launch_refused')):
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'failed')
        self.assertTrue((runs/(self.body['id']+'.failed')).is_file())
        with patch('services.hermes.review_worker._review',return_value={'state':'done'}) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'done');self.assertEqual(child.call_count,1)
        # A refusal after a run of it began, which left its receipt, stays uncertain.
        second={**self.body,'id':'b'*64};receipts=self.profile/'reviews'
        def begun(*args):
            receipts.mkdir(exist_ok=True);(receipts/second['id']).write_text('running');raise LaunchRefused('review_launch_refused')
        with patch('services.hermes.review_worker._review',side_effect=begun):
            self.assertEqual(start(self.root,self.policy,'model',None,second),{'state':'running'})
            self.wait_state(second,'ambiguous')
        self.assertFalse((runs/(second['id']+'.failed')).exists())

    def test_a_review_stopped_at_its_time_limit_without_changing_notes_starts_again(self):
        import subprocess
        receipts=self.profile/'reviews';receipts.mkdir();notes=self.profile/'memories';notes.mkdir()
        (notes/'MEMORY.md').write_text('earlier note')
        def killed(*args):
            (receipts/self.body['id']).write_text('running');raise subprocess.TimeoutExpired('review',220)
        with patch('services.hermes.review_worker._review',side_effect=killed):
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'failed')
        def wrote(*args):
            (receipts/self.body['id']).write_text('running');(notes/'MEMORY.md').write_text('a new note')
            raise subprocess.TimeoutExpired('review',220)
        with patch('services.hermes.review_worker._review',side_effect=wrote) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'ambiguous');self.assertEqual(child.call_count,1)
        self.assertEqual((receipts/self.body['id']).read_text(),'running','a stopped review that changed notes stays uncertain')

    def test_a_review_counts_why_its_model_calls_failed(self):
        import json,subprocess
        from .review_worker import _review
        credentials=SimpleNamespace(runtime=lambda:{'api_mode':'chat_completions'})
        child=SimpleNamespace(returncode=0,stdout=json.dumps({'state':'failed','error_code':'assistant_runtime_unavailable',
                                                              'failure_reason':'provider_error','failure_cause':'overloaded:529',
                                                              'usage':{'calls':1}}).encode())
        with patch('services.hermes.security_transport.isolated_enabled',return_value=False), \
                patch('services.hermes.usage.record') as record:
            with patch('services.hermes.review_worker.subprocess.run',return_value=child):
                self.assertEqual(_review(self.profile,self.policy,'model',credentials,self.body),
                                 {'state':'failed','error_code':'assistant_runtime_unavailable'})
            with patch('services.hermes.review_worker.subprocess.run',side_effect=subprocess.TimeoutExpired('review',220)):
                with self.assertRaises(subprocess.TimeoutExpired):_review(self.profile,self.policy,'model',credentials,self.body)
        self.assertEqual([(c.kwargs['reason'],c.kwargs.get('cause')) for c in record.call_args_list],
                         [('provider_error','overloaded:529'),('timed_out',None)])

    def test_a_review_the_provider_refused_for_credit_says_so_until_it_runs_again(self):
        # The account is out of credit: that says nothing about the review, so Nocheh is told and tries it again later,
        # also after a newer epoch's profile replaced this one with its receipt (ADR-0485).
        import json,shutil
        credentials=SimpleNamespace(runtime=lambda:{'api_mode':'chat_completions'})
        receipts=self.profile/'reviews';receipts.mkdir();marker=self.root/'nocheh-review-runs'/(self.body['id']+'.failed')
        def ended(cause):
            def run(*args,**kwargs):
                (receipts/self.body['id']).write_text('failed')
                return SimpleNamespace(returncode=0,stdout=json.dumps({'state':'failed','error_code':'assistant_runtime_unavailable',
                    'failure_reason':'rate_limited','failure_cause':cause,'usage':{'calls':1}}).encode())
            return run
        unpaid={'state':'failed','error_code':'provider_out_of_credit'}
        with patch('services.hermes.security_transport.isolated_enabled',return_value=False),patch('services.hermes.usage.record'):
            with patch('services.hermes.review_worker.subprocess.run',side_effect=ended('billing:400')):
                self.assertEqual(start(self.root,self.policy,'model',credentials,self.body),{'state':'running'})
                self.assertEqual(self.wait_state(self.body,'failed'),unpaid)
            # Any other failure of the next run is an ordinary one again.
            with patch('services.hermes.review_worker.subprocess.run',side_effect=ended('rate_limit:429')):
                self.assertEqual(start(self.root,self.policy,'model',credentials,self.body),{'state':'running'})
                self.assertEqual(self.wait_state(self.body,'failed'),{'state':'failed'})
            with patch('services.hermes.review_worker.subprocess.run',side_effect=ended('billing')):
                self.assertEqual(start(self.root,self.policy,'model',credentials,self.body),{'state':'running'})
                self.wait_state(self.body,'failed')
        self.assertNotIn(b'synthetic',marker.read_bytes())
        shutil.rmtree(self.profile)
        self.assertEqual(observe(self.root,self.policy,self.body),unpaid)

    def test_a_review_a_safety_change_stopped_logs_which_change_by_code(self):
        # A review the broker refused after it began, such as for a newer safety epoch, says in the agent's log which
        # change stopped it, by code only (ADR-0387); a finished review logs nothing.
        import io,json
        from .review_worker import _review
        credentials=SimpleNamespace(runtime=lambda:{'api_mode':'chat_completions'})
        stopped=SimpleNamespace(returncode=0,stdout=json.dumps({'state':'failed','failure_reason':'context_changed',
                                                                'failure_cause':'audience_context_changed','usage':{'calls':2}}).encode())
        with patch('services.hermes.security_transport.isolated_enabled',return_value=False),patch('services.hermes.usage.record'), \
                patch('services.hermes.review_worker.subprocess.run',return_value=stopped) as run,patch('sys.stderr',new_callable=io.StringIO) as log:
            self.assertEqual(_review(self.profile,self.policy,'model',credentials,self.body),{'state':'failed'})
            run.return_value=SimpleNamespace(returncode=0,stdout=json.dumps({'state':'done','failure_reason':'Private words'}).encode())
            self.assertEqual(_review(self.profile,self.policy,'model',credentials,self.body),{'state':'done'})
        self.assertEqual([json.loads(line) for line in log.getvalue().splitlines()],
                         [{'event':'memory_review_unfinished','state':'failed','reason':'context_changed','cause':'audience_context_changed',
                           'calls':2,'prompt_tokens':0,'note_calls':0,'refused':0}])

    def test_a_review_that_reached_its_input_limit_is_a_failure_only_on_its_last_try(self):
        # Nocheh runs it again by itself, up to four tries, so an earlier try is counted as stopped and the owner is not
        # told; the last one is a failure with its own reason (ADR-0463). Any other failure is told at once, as before.
        import io,json,sqlite3
        from contextlib import closing
        from . import usage
        from .review_worker import _review
        credentials=SimpleNamespace(runtime=lambda:{'api_mode':'chat_completions'})
        def child(reason):
            return SimpleNamespace(returncode=0,stdout=json.dumps({'state':'failed','failure_reason':reason,'review_counts':{'note_calls':4,'refused':3,'text':'Private words'},
                'usage':{'calls':5,'input_tokens':40000,'cache_read_tokens':9000,'cache_write_tokens':1000}}).encode())
        path=self.root/'usage.sqlite'
        with patch('services.hermes.security_transport.isolated_enabled',return_value=False),patch.object(usage,'DATABASE',path), \
                patch.object(usage,'time',SimpleNamespace(time=lambda:1_800_000_000)), \
                patch('services.hermes.review_worker.subprocess.run') as run,patch('sys.stderr',new_callable=io.StringIO) as log:
            def count(reason,**body):
                run.return_value=child(reason)
                self.assertEqual(_review(self.profile,self.policy,'model',credentials,{**self.body,**body}),{'state':'failed'})
                with closing(sqlite3.connect(path)) as db:
                    runs,failed,stopped,reasons=db.execute('SELECT runs,failed,stopped,reasons FROM usage_daily').fetchone()
                return runs,failed,stopped,json.loads(reasons)
            self.assertEqual(count('input_limit',final_attempt=False),(1,0,1,{}))
            self.assertEqual(count('input_limit',final_attempt=True),(2,1,1,{'input_limit':1}))
            self.assertEqual(count('timed_out',final_attempt=False)[:3],(3,2,1))
            self.assertEqual(count('input_limit')[:3],(4,3,1),'a start that does not say is taken as the last')
            # A safety change that stops a try is no failure while the review runs again; on the last try it is given up.
            self.assertEqual(count('context_changed',final_attempt=False)[:3],(5,3,2))
            self.assertEqual(count('context_changed',final_attempt=True),(6,4,2,{'input_limit':2,'timed_out':1,'interrupted':1}))
        lines=[json.loads(line) for line in log.getvalue().splitlines()]
        self.assertEqual([line['reason'] for line in lines],['input_limit','input_limit','timed_out','input_limit','context_changed','context_changed'],
                         'every try that did not finish is in the log with what stopped it, told or not')
        self.assertEqual(lines[0],{'event':'memory_review_unfinished','state':'failed','reason':'input_limit','cause':None,
                                   'calls':5,'prompt_tokens':50000,'note_calls':4,'refused':3})

    def test_a_failed_review_process_records_and_logs_its_bridge_cause(self):
        # The bridge exits 1 with the launcher's cause as its last stderr line: the review counts it, and the agent's log
        # says it, by code only; nothing else the child wrote is kept.
        import io,subprocess
        from .review_worker import _review
        credentials=SimpleNamespace(runtime=lambda:{'api_mode':'chat_completions'})
        child=SimpleNamespace(returncode=1,stdout=b'',stderr=b'Traceback (most recent call last):\n  private words\n{"cause":"one_time_key_kind_mismatch:409"}\n')
        with patch('services.hermes.security_transport.isolated_enabled',return_value=False),patch('services.hermes.usage.record') as record, \
                patch('services.hermes.review_worker.subprocess.run',return_value=child) as run,patch('services.hermes.agent_log._LOG',new_callable=io.StringIO) as log:
            with self.assertRaisesRegex(RuntimeError,'review_launch_refused'):_review(self.profile,self.policy,'model',credentials,self.body)
            # A child that failed without a cause, such as a crash, is not taken as refused.
            run.return_value=SimpleNamespace(returncode=1,stdout=b'',stderr=b'Traceback: private words\n')
            with self.assertRaisesRegex(RuntimeError,'review_worker_failed'):_review(self.profile,self.policy,'model',credentials,self.body)
        self.assertEqual(run.call_args.kwargs['stderr'],subprocess.PIPE)
        self.assertEqual([(c.kwargs['reason'],c.kwargs.get('cause')) for c in record.call_args_list],
                         [('nocheh_error','one_time_key_kind_mismatch:409'),('nocheh_error',None)])
        self.assertEqual(log.getvalue().splitlines(),['{"event": "memory_review_failed", "exit_code": 1, "cause": "one_time_key_kind_mismatch:409"}',
                                                      '{"event": "memory_review_failed", "exit_code": 1, "cause": null}'])

    def test_the_parent_records_the_review_as_the_writer_of_the_notes_it_changed(self):
        # The review asked to replace a forward's note: the new note keeps that note's source, and the review is named
        # first, by its id. A review that stops after writing is recorded too (ADR-0257).
        import json,subprocess
        from . import note_sources
        from .review_worker import _review
        credentials=SimpleNamespace(runtime=lambda:{'api_mode':'chat_completions'})
        memories=self.profile/'memories';memories.mkdir()
        (memories/'MEMORY.md').write_text('Alice forwarded: the trip is in May.')
        forward={'by':'review','review':'b'*64}
        note_sources.save(self.profile,{note_sources.key('memory','Alice forwarded: the trip is in May.'):{'origins':[forward],'more':0,'at':'2026-11-01'}})
        sent=[]
        def run(*args,**kwargs):
            sent.append(json.loads(kwargs['input']))
            (memories/'MEMORY.md').write_text('The trip is in June.')
            return SimpleNamespace(returncode=0,stdout=json.dumps({'state':'done','memory_ops':[
                {'action':'replace','target':'memory','old_text':'trip is in May','content':'The trip is in June.'}]}).encode())
        labels={note_sources.key('memory','Alice forwarded: the trip is in May.'):{'from':'forward','label':'a forward'}}
        with patch('services.hermes.security_transport.isolated_enabled',return_value=False),patch('services.hermes.usage.record'),\
             patch.object(note_sources,'lookup',return_value=labels),patch('services.hermes.review_worker.subprocess.run',side_effect=run):
            self.assertEqual(_review(self.profile,self.policy,'model',credentials,self.body),{'state':'done'})
        self.assertEqual(sent[0]['note_sources'],labels)
        record=note_sources.load(self.profile)[note_sources.key('memory','The trip is in June.')]
        self.assertEqual(record['origins'],[{'by':'review','review':self.body['id']},forward])
        def stopped(*args,**kwargs):
            (memories/'MEMORY.md').write_text('The trip is in June.\n§\nHalf written.');raise subprocess.TimeoutExpired('review',220)
        with patch('services.hermes.security_transport.isolated_enabled',return_value=False),patch('services.hermes.usage.record'),\
             patch.object(note_sources,'lookup',return_value={}),patch('services.hermes.review_worker.subprocess.run',side_effect=stopped):
            with self.assertRaises(subprocess.TimeoutExpired):_review(self.profile,self.policy,'model',credentials,self.body)
        self.assertEqual(note_sources.load(self.profile)[note_sources.key('memory','Half written.')]['origins'],[{'by':'review','review':self.body['id']}])

    def test_failed_thread_launch_keeps_ambiguity_and_releases_capacity(self):
        with patch('services.hermes.review_worker.threading.Thread.start',side_effect=RuntimeError('fixture_launch_failed')):
            with self.assertRaisesRegex(RuntimeError,'fixture_launch_failed'):start(self.root,self.policy,'model',None,self.body)
        self.assertEqual(observe(self.root,self.policy,self.body),{'state':'ambiguous'})
        second={**self.body,'id':'b'*64}
        with patch('services.hermes.review_worker._review',return_value={'state':'done'}) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'ambiguous'})
            child.assert_not_called()
            self.assertEqual(start(self.root,self.policy,'model',None,second),{'state':'running'})
            self.wait_state(second,'done')

    def test_child_failure_is_not_reexecuted_or_reported_as_completion(self):
        with patch('services.hermes.review_worker._review',side_effect=RuntimeError('protected failure text')) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'ambiguous')
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'ambiguous'})
            self.assertEqual(child.call_count,1)
        self.assertFalse((self.root/'nocheh-review-runs'/(self.body['id']+'.done')).exists())

    def test_foreground_quiet_interval_has_no_launch_receipt(self):
        (self.profile/'.foreground').touch()
        with patch('services.hermes.review_worker._review') as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'waiting','error_code':'profile_busy'})
            child.assert_not_called()
            self.assertEqual(observe(self.root,self.policy,self.body),{'state':'not_found'})
        # Nocheh starts a not_found review again (ADR-0258); once the profile is quiet it runs once.
        (self.profile/'.foreground').unlink()
        with patch('services.hermes.review_worker._review',return_value={'state':'done'}) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'done');self.assertEqual(child.call_count,1)

    def test_a_start_that_fails_before_launch_leaves_no_start_marker(self):
        # Profile preparation runs before any lock, so a failure there (a restart, a busy file system) starts nothing.
        for failure in (OSError('fixture_preparation_failed'),ValueError('owner_review_required')):
            with patch('services.hermes.review_worker.review_profile',side_effect=failure), \
                    patch('services.hermes.review_worker._review',side_effect=AssertionError('launched')):
                with self.assertRaises(type(failure)):start(self.root,self.policy,'model',None,self.body)
            self.assertFalse((self.root/'nocheh-review-runs'/(self.body['id']+'.started')).exists())
            self.assertEqual(observe(self.root,self.policy,self.body),{'state':'not_found'})
        with patch('services.hermes.review_worker._review',return_value={'state':'done'}) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'done')
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'done'})
            self.assertEqual(child.call_count,1)

    def test_a_start_past_its_launch_deadline_launches_nothing(self):
        # Nocheh may already have given this start up and started the review again (ADR-0258).
        with patch('services.hermes.review_worker.LAUNCH_DEADLINE',-1), \
                patch('services.hermes.review_worker._review',side_effect=AssertionError('launched')):
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'waiting','error_code':'profile_busy'})
        self.assertFalse((self.root/'nocheh-review-runs'/(self.body['id']+'.started')).exists())
        self.assertEqual(observe(self.root,self.policy,self.body),{'state':'not_found'})
        with patch('services.hermes.review_worker._review',return_value={'state':'done'}) as child:
            self.assertEqual(start(self.root,self.policy,'model',None,self.body),{'state':'running'})
            self.wait_state(self.body,'done');self.assertEqual(child.call_count,1)

    def test_observation_and_launch_reject_symlinked_supervisor_state(self):
        other=self.root/'other';other.mkdir();(self.root/'nocheh-review-runs').symlink_to(other,target_is_directory=True)
        for operation in (lambda:observe(self.root,self.policy,self.body),lambda:start(self.root,self.policy,'model',None,self.body)):
            with self.assertRaisesRegex(ValueError,'review_receipt_path_denied'):operation()


if __name__=='__main__':unittest.main()
