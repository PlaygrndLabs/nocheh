import concurrent.futures
import io
import json
import sqlite3
import tempfile
import time
import unittest
import urllib.error
import uuid
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace
from services.hermes import usage
from tools.operations.provider.problems import why
from tools.operations.provider.usage import honcho_rows
from . import meter, outage
from .meter import REASONING_MODEL, ArchivePreparation, CoolingDown, Egress, Ledger, PreparationUnavailable, Rejected, handler, validate


GATEWAY='https://gateway.example.test/v1'


class Response(io.BytesIO):
    status=200
    headers={'Content-Type':'application/json'}


class Transport:
    def __init__(self, fail=False): self.calls=[];self.fail=fail
    def open(self,request,timeout):
        self.calls.append(request)
        if self.fail: raise TimeoutError()
        return Response(b'{"data":[],"usage":{"prompt_tokens":10,"total_tokens":10}}')


class HttpFailureTransport:
    def open(self,request,timeout):
        raise urllib.error.HTTPError(request.full_url,502,'upstream failure',{},io.BytesIO())


class BudgetTests(unittest.TestCase):
    def test_closed_months_fold_into_totals_without_changing_lifetime_or_the_cap(self):
        from datetime import datetime, timezone
        at=lambda month,day=10:datetime(2026,month,day,tzinfo=timezone.utc).timestamp()
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';Ledger(path)
            with sqlite3.connect(path) as db:
                rows=[('/v1/embeddings',10_000,at(7),200,'response'),('/v1/embeddings',10_000,at(7,20),502,'http_error'),
                      ('/v1/embeddings',10_000,at(8),502,'legacy_error_unverified'),('/v1/chat/completions',0,at(8),200,'response'),
                      ('/v1/embeddings',20,at(9),200,'response'),('/v1/embeddings',30,at(10),200,'response')]
                db.executemany('INSERT INTO calls(route,reserved,started,status,outcome,duration_ms,settlement_version) VALUES(?,?,?,?,?,5,1)',rows)
                db.execute('UPDATE policy SET monthly_since=? WHERE id=1',(at(7,1),))
            with patch('services.honcho.meter.time.time',return_value=at(10,15)):
                self.assertEqual(Ledger(path).roll_up(at(10,15)),0,'the ledger opened in October already folded')
                before=Ledger(path)
            with sqlite3.connect(path) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM calls').fetchone()[0],2,'September and October keep their rows')
                rolled=db.execute('SELECT month,route,outcome,calls,reserved FROM call_rollups ORDER BY 1,2,3').fetchall()
            self.assertEqual(rolled,[('2026-07','/v1/embeddings','http_error',1,10_000),('2026-07','/v1/embeddings','response',1,10_000),
                                     ('2026-08','/v1/chat/completions','response',1,0),('2026-08','/v1/embeddings','legacy_error_unverified',1,10_000)])
            report=before.report()
            self.assertEqual(report['lifetime_reserved_usd'],(30_000+20+30)/1e6)
            self.assertEqual(len(report['monthly_rollups']),4)
            self.assertEqual(before.roll_up(at(10,28)),0,'a second fold in the same month does nothing')
            self.assertEqual(before.roll_up(at(11,2)),1,'a new month folds September')

    def test_the_pilot_window_keeps_every_call(self):
        from datetime import datetime, timezone
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';ledger=Ledger(path)
            with sqlite3.connect(path) as db:
                db.execute("INSERT INTO calls(route,reserved,started,status,outcome) VALUES('/v1/embeddings',10000,?,200,'response')",
                           (datetime(2025,1,5,tzinfo=timezone.utc).timestamp(),))
            self.assertEqual(Ledger(path).roll_up(),0)
            self.assertEqual(Ledger(path).report()['reserved_usd'],.01)

    def test_monthly_limit_changes_are_durable_revision_checked_and_do_not_reset_reservations(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';ledger=Ledger(path);ledger.enable_monthly()
            ledger.reserve('/v1/embeddings',b'first')
            operation=str(uuid.uuid4())
            self.assertEqual(ledger.set_monthly_limit(2,0,operation),1)
            self.assertEqual(ledger.set_monthly_limit(2,0,operation),1)
            self.assertEqual(ledger.report()['reserved_usd'],.01)
            self.assertEqual(ledger.report()['limit_usd'],.02)
            with self.assertRaisesRegex(Rejected,'budget_version_conflict'):
                ledger.set_monthly_limit(3,0,str(uuid.uuid4()))
            ledger.reserve('/v1/embeddings',b'second')
            with self.assertRaisesRegex(Rejected,'monthly_budget_exhausted'):
                ledger.reserve('/v1/embeddings',b'third')
            self.assertEqual(ledger.set_monthly_limit(0,1,str(uuid.uuid4())),2)
            # The paid route stops, but subscription reasoning remains available.
            ledger.reserve('/v1/chat/completions',b'reasoning')
            with self.assertRaisesRegex(Rejected,'monthly_budget_exhausted'):
                ledger.reserve('/v1/embeddings',b'paused')
            restored=Ledger(path).report()
            self.assertEqual((restored['limit_usd'],restored['reserved_usd'],restored['revision']),(0,.02,2))

    def test_limit_validation_and_old_policy_migration(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite'
            with sqlite3.connect(path) as db:
                db.execute('CREATE TABLE policy(id INTEGER PRIMARY KEY CHECK(id=1),monthly_since REAL)')
                db.execute('INSERT INTO policy VALUES(1,NULL)')
            ledger=Ledger(path)
            self.assertEqual(ledger.report()['limit_cents'],500)
            with self.assertRaisesRegex(Rejected,'monthly_budget_not_enabled'):
                ledger.set_monthly_limit(100,0,str(uuid.uuid4()))
            ledger.enable_monthly()
            for amount in (True,-1,1_501,1.5):
                with self.assertRaisesRegex(Rejected,'invalid_budget_limit'):
                    ledger.set_monthly_limit(amount,0,str(uuid.uuid4()))
            with self.assertRaisesRegex(Rejected,'invalid_budget_operation'):
                ledger.set_monthly_limit(100,0,'not-a-uuid')

    def test_the_first_search_limit_can_end_the_trial(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');before=time.time()
            with self.assertRaisesRegex(Rejected,'invalid_budget_limit'):
                ledger.set_monthly_limit(1_501,0,str(uuid.uuid4()),end_trial=True)
            self.assertEqual(ledger.report()['mode'],'pilot')
            self.assertEqual(ledger.set_monthly_limit(700,0,str(uuid.uuid4()),end_trial=True),1)
            report=ledger.report()
            self.assertEqual((report['mode'],report['limit_cents']),('monthly',700))
            self.assertGreaterEqual(datetime.fromisoformat(report['window_started_at']).timestamp(),before-1)
            # Once monthly, the start stays where it was.
            started=report['window_started_at']
            ledger.set_monthly_limit(800,1,str(uuid.uuid4()),end_trial=True)
            self.assertEqual(ledger.report()['window_started_at'],started)

    def test_summary_distinguishes_reserved_from_reported_embedding_usage(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');ledger.enable_monthly()
            good=ledger.reserve('/v1/embeddings',b'good');ledger.finish(good,200,0.1,{'total_tokens':9280})
            failed=ledger.reserve('/v1/embeddings',b'failed');ledger.finish(failed,502,0.1,None)
            reasoning=ledger.reserve('/v1/chat/completions',b'reasoning');ledger.finish(reasoning,200,0.1,{'total_tokens':40})
            summary=ledger.summary()
            self.assertNotIn('calls',summary)
            self.assertEqual((summary['embedding_requests'],summary['reasoning_requests']),(2,1))
            self.assertEqual((summary['embedding_reported_requests'],summary['embedding_unreported_requests']),(1,1))
            self.assertEqual(summary['reserved_usd'],.000186)
            self.assertEqual(summary['counted_toward_cap_usd'],.000186)
            self.assertEqual(summary['legacy_error_exposure_unverified_usd'],.01)
            self.assertEqual(summary['estimated_embedding_cost_usd'],.0001856)

    def test_monthly_legacy_successes_settle_once_but_uncertain_and_pilot_calls_keep_their_holds(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';ledger=Ledger(path)
            pilot=ledger.reserve('/v1/embeddings',b'pilot')
            pilot_error=ledger.reserve('/v1/embeddings',b'pilot-error')
            ledger.enable_monthly()
            good=ledger.reserve('/v1/embeddings',b'good')
            failed=ledger.reserve('/v1/embeddings',b'failed')
            unknown=ledger.reserve('/v1/embeddings',b'unknown')
            with sqlite3.connect(path) as db:
                db.execute('UPDATE calls SET status=200,usage=?,settlement_version=0 WHERE id=?',(json.dumps({'total_tokens':9280}),good))
                db.execute('UPDATE calls SET status=502,settlement_version=0 WHERE id=?',(failed,))
                db.execute('UPDATE calls SET status=200,usage=NULL,settlement_version=0 WHERE id=?',(unknown,))
                db.execute('UPDATE calls SET status=200,usage=?,settlement_version=0 WHERE id=?',(json.dumps({'total_tokens':10}),pilot))
                db.execute('UPDATE calls SET status=502,settlement_version=0 WHERE id=?',(pilot_error,))
            first=Ledger(path).report()
            second=Ledger(path).report()
            self.assertEqual(first['reserved_usd'],.010186)
            self.assertEqual(second['reserved_usd'],first['reserved_usd'])
            self.assertEqual(first['lifetime_reserved_usd'],.040186)
            self.assertEqual(first['legacy_error_exposure_unverified_usd'],.01)
            self.assertEqual(first['calls'][pilot_error-1]['outcome'],'legacy_pilot_error')

    def test_http_error_releases_cap_but_transport_failure_keeps_hold(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';ledger=Ledger(path);ledger.enable_monthly()
            payload={'model':'text-embedding-3-small','input':'fixture'}
            status=Egress(ledger,'internal','temporary',HttpFailureTransport(),reasoning_key='honcho-client').send('/v1/embeddings',payload)[0]
            self.assertEqual(status,502)
            report=Ledger(path).report()
            self.assertEqual(report['reserved_usd'],0)
            self.assertEqual(report['released_error_holds_usd'],.01)
            self.assertEqual(report['calls'][0]['outcome'],'http_error')
            with sqlite3.connect(path) as db:db.execute('DELETE FROM egress_cooldown')
            status=Egress(ledger,'internal','temporary',Transport(True),reasoning_key='honcho-client').send('/v1/embeddings',payload)[0]
            self.assertEqual(status,502)
            self.assertEqual(Ledger(path).report()['reserved_usd'],.01)

    def thinking(self, ledger, prompt, output, status=200, model='claude-sonnet-5-5', outcome='response'):
        call=ledger.reserve('/v1/chat/completions',f'{prompt}-{output}-{uuid.uuid4()}'.encode(),model=model)
        ledger.finish(call,status,.1,{'prompt_tokens':prompt,'completion_tokens':output} if status==200 else None,outcome,
                      provider='anthropic',model=model)

    def test_thinking_is_priced_at_list_price_as_it_finishes(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            # Sonnet 5.5: $2 per million input, $10 per million output.
            self.thinking(ledger,1_000_000,100_000)
            self.thinking(ledger,10,1,model='anthropic/claude-sonnet-5.5')
            summary=ledger.summary()
            self.assertAlmostEqual(summary['thinking_spent_usd'],3+0.00003)
            self.assertEqual(summary['thinking_unpriced_requests'],0)
            self.assertEqual(summary['reasoning_requests'],2)
            self.assertIsNone(summary['thinking_limit_usd'])
            self.assertIsNone(summary['thinking_remaining_usd'])
            row=[r for r in ledger.usage('2000-01-01') if r['route']=='/v1/chat/completions']
            self.assertEqual(sum(r['priced_calls'] for r in row),2)
            # A model with no known price stays unpriced, not free; a refused call costs nothing.
            self.thinking(ledger,500,50,model='other-model')
            self.thinking(ledger,0,0,status=401,outcome='http_error')
            summary=ledger.summary()
            self.assertEqual(summary['thinking_unpriced_requests'],1)
            self.assertAlmostEqual(summary['thinking_spent_usd'],3+0.00003)

    def test_thinking_recorded_before_pricing_is_priced_from_the_days_totals(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';ledger=Ledger(path)
            self.thinking(ledger,1_000,100)
            self.thinking(ledger,0,0,status=401,outcome='http_error')
            self.thinking(ledger,500,50,model='other-model')
            haiku=[self.thinking(ledger,150_000,0,model='claude-haiku-5-5') for _ in range(2)]
            with ledger.connect() as db:
                # As the meter recorded thinking before it priced it: tokens, no cost.
                db.execute("UPDATE usage_daily SET cost_microdollars=0,priced_calls=0 WHERE route='/v1/chat/completions'")
                # A day priced in part, as on the day the pricing meter started.
                db.execute("INSERT INTO usage_daily(day,route,provider,model,calls,failed,input_tokens,output_tokens,cost_microdollars,priced_calls) VALUES('2000-01-31','/v1/chat/completions','anthropic','claude-sonnet-5-5',3,0,3000,300,1,1)")
            summary=Ledger(path).summary()
            self.assertAlmostEqual(summary['thinking_spent_usd'],(1_000*2+100*10+300_000*0.5)/1e6)
            self.assertEqual(summary['thinking_unpriced_requests'],1,'only the model with no price stays unpriced')
            rows={(r['day'],r['model']):r for r in Ledger(path).usage('2000-01-01')}
            self.assertEqual((rows[('2000-01-31','claude-sonnet-5-5')]['cost_microdollars'],rows[('2000-01-31','claude-sonnet-5-5')]['priced_calls']),(9_000,3))

    def test_long_prompts_take_the_long_prompt_card(self):
        from .meter import thinking_cost
        self.assertEqual(thinking_cost('claude-haiku-5-5',{'prompt_tokens':100_000,'completion_tokens':0}),10_000)
        self.assertEqual(thinking_cost('claude-haiku-5-5',{'prompt_tokens':100_001,'completion_tokens':0}),50_001)
        self.assertIsNone(thinking_cost('claude-sonnet-5-5',None))
        self.assertIsNone(thinking_cost('claude-sonnet-5-5',{}))

    def test_meter_prices_match_the_usage_page(self):
        from . import meter
        from services.hermes import usage
        self.assertEqual(meter.CLAUDE_PRICES,usage.CLAUDE_PRICES)
        self.assertEqual(meter.CLAUDE_LONG_PROMPT_PRICES,usage.CLAUDE_LONG_PROMPT_PRICES)
        self.assertEqual(meter.CLAUDE_LONG_PROMPT,usage.CLAUDE_LONG_PROMPT)
        for model in ('claude-sonnet-5-5','claude-haiku-5-5','anthropic/claude-opus-5.5'):
            for prompt,output in ((1234,567),(150_000,2_000)):
                self.assertAlmostEqual(meter.thinking_cost(model,{'prompt_tokens':prompt,'completion_tokens':output})/1e6,
                                       usage.claude_cost(model,{'input_tokens':prompt,'output_tokens':output,'calls':1}),places=6)

    def test_thinking_runs_freely_until_the_owner_turns_a_dollar_limit_on(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            for _ in range(3):self.thinking(ledger,1_000_000,0)
            self.assertAlmostEqual(ledger.summary()['thinking_spent_usd'],6)
            revision=ledger.set_thinking_limit(700,0,str(uuid.uuid4()))
            summary=ledger.summary()
            self.assertEqual((summary['thinking_limit_usd'],summary['thinking_limit_cents']),(7,700))
            self.assertAlmostEqual(summary['thinking_remaining_usd'],1)
            self.thinking(ledger,500_000,0)
            with self.assertRaisesRegex(Rejected,'monthly_thinking_limit_reached'):
                ledger.reserve('/v1/chat/completions',b'over',model='claude-sonnet-5-5')
            self.assertEqual(ledger.summary()['thinking_remaining_usd'],0)
            revision=ledger.set_thinking_limit(None,revision,str(uuid.uuid4()))
            ledger.reserve('/v1/chat/completions',b'free-again',model='claude-sonnet-5-5')
            # $0 pauses thinking.
            ledger.set_thinking_limit(0,revision,str(uuid.uuid4()))
            with self.assertRaisesRegex(Rejected,'monthly_thinking_limit_reached'):
                ledger.reserve('/v1/chat/completions',b'paused',model='claude-sonnet-5-5')
            for value in (-1,1.5,'10',True,100_001):
                with self.assertRaisesRegex(Rejected,'invalid_thinking_limit'):
                    ledger.set_thinking_limit(value,3,str(uuid.uuid4()))

    def test_the_monthly_spending_limit_pauses_thinking_but_not_memory_search(self):
        from datetime import datetime, timezone
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            ledger.set_spend_pause(datetime.now(timezone.utc).strftime('%Y-%m'))
            with self.assertRaisesRegex(Rejected,'monthly_spend_limit_reached'):
                ledger.reserve('/v1/chat/completions',b'paused',model='claude-sonnet-5-5')
            ledger.reserve('/v1/embeddings',b'search')
            # A pause from an earlier month has passed.
            ledger.set_spend_pause('2000-01')
            ledger.reserve('/v1/chat/completions',b'next-month',model='claude-sonnet-5-5')
            ledger.set_spend_pause(None)
            ledger.reserve('/v1/chat/completions',b'resumed',model='claude-sonnet-5-5')
            with self.assertRaisesRegex(Rejected,'invalid_spending_pause'):
                ledger.set_spend_pause('soon')

    def test_a_thinking_limit_refuses_a_model_without_a_price(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            ledger.reserve('/v1/chat/completions',b'free',model='other-model')
            ledger.set_thinking_limit(5000,0,str(uuid.uuid4()))
            with self.assertRaisesRegex(Rejected,'thinking_price_unknown'):
                ledger.reserve('/v1/chat/completions',b'unpriced',model='other-model')

    def test_thinking_limit_counts_this_month_only(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';ledger=Ledger(path)
            self.thinking(ledger,1_000_000,0)
            with ledger.connect() as db:
                db.execute("UPDATE usage_daily SET day='2000-01-31'")
            ledger.set_thinking_limit(100,0,str(uuid.uuid4()))
            self.assertEqual(ledger.summary()['thinking_spent_usd'],0)
            ledger.reserve('/v1/chat/completions',b'this-month',model='claude-sonnet-5-5')

    def test_embedding_cap_and_thinking_limit_are_independent(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');ledger.enable_monthly()
            revision=ledger.set_monthly_limit(1,0,str(uuid.uuid4()))
            ledger.set_thinking_limit(100,revision,str(uuid.uuid4()))
            self.thinking(ledger,500_000,0)
            with self.assertRaisesRegex(Rejected,'monthly_thinking_limit_reached'):
                ledger.reserve('/v1/chat/completions',b'third',model='claude-sonnet-5-5')
            ledger.reserve('/v1/embeddings',b'paid')
            with self.assertRaisesRegex(Rejected,'monthly_budget_exhausted'):
                ledger.reserve('/v1/embeddings',b'second-paid')
            self.assertEqual(ledger.summary()['counted_toward_cap_usd'],.01)

    def test_egress_holds_thinking_to_the_limit(self):
        class Answer:
            def open(self,request,timeout):
                return Response(json.dumps({'choices':[{'message':{'role':'assistant','content':'ok'}}],
                                            'usage':{'prompt_tokens':400_000,'completion_tokens':20_000}}).encode())
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');ledger.set_thinking_limit(100,0,str(uuid.uuid4()))
            egress=Egress(ledger,'internal','temporary',Answer(),reasoning_key='key',reasoning_url=GATEWAY)
            payload={'model':REASONING_MODEL,'messages':[{'role':'user','content':'synthetic'}]}
            self.assertEqual(egress.send('/v1/chat/completions',payload)[0],200)
            self.assertAlmostEqual(ledger.summary()['thinking_spent_usd'],1)
            with self.assertRaisesRegex(Rejected,'monthly_thinking_limit_reached'):
                egress.send('/v1/chat/completions',payload)

    def test_a_refused_request_logs_the_providers_reason_only(self):
        class Refusing:
            def open(self,request,timeout):
                body={'type':'error','error':{'type':'invalid_request_error','message':'synthetic: field not supported'}}
                raise urllib.error.HTTPError(request.full_url,400,'',{},io.BytesIO(json.dumps(body).encode()))
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            egress=Egress(ledger,'internal','temporary',Refusing(),reasoning_key='honcho-client',reasoning_url=GATEWAY)
            payload={'model':REASONING_MODEL,'messages':[{'role':'user','content':'private words'}]}
            with patch('sys.stderr',new=io.StringIO()) as log:
                status,_,body=egress.send('/v1/chat/completions',payload)
            line=json.loads(log.getvalue())
            self.assertEqual((status,line['status'],line['type'],line['message']),
                             (400,400,'invalid_request_error','synthetic: field not supported'))
            self.assertNotIn('private words',log.getvalue())
            self.assertEqual(json.loads(body)['error']['message'],'honcho_upstream_rejected')

    def test_a_refusal_in_any_shape_leaves_the_start_of_its_words_in_the_log(self):
        for body,told in (({'message':'Plan expired'},'Plan expired'),({'detail':'Your trial has ended'},'Your trial has ended'),
                          ('Plan expired','Plan expired'),([{'error':{'message':'x'*400}}],'x'*300),
                          ({'error':'Plan expired'},'Plan expired'),({'detail':[{'input':'private words'}]},''),([],''),(None,''),(7,'')):
            with self.subTest(body=body),patch('sys.stderr',new=io.StringIO()) as log:
                sent=body if isinstance(body,str) else json.dumps(body)
                self.assertFalse(meter.reason('/v1/embeddings',400,io.BytesIO(sent.encode())))
                self.assertEqual(json.loads(log.getvalue())['message'],told)

    def test_an_account_out_of_credit_is_told_to_learning_and_counted_apart(self):
        self.assertEqual((meter.OUT_OF_CREDIT.pattern,meter.SHORT_QUOTA.pattern,meter.REFUSAL_PARTS,meter.NO_CREDIT,meter.NO_CREDIT),
                         (usage.OUT_OF_CREDIT.pattern,usage.SHORT_QUOTA.pattern,usage.REFUSAL_PARTS,usage.NO_CREDIT,outage.NO_CREDIT))
        cases=json.loads((Path(__file__).parents[2]/'test/fixtures/out-of-credit.json').read_text())
        # An answer too long to be a plain refusal may repeat the request, so its status alone says it.
        cases+=[{'credit':status==402,'status':status,'body':'Your credit balance is too low. '+'x'*meter.REFUSAL} for status in (400,402)]
        class Refusing:
            def open(self,request,timeout):
                body=self.case['body']
                raise urllib.error.HTTPError(request.full_url,self.case['status'],'',{},io.BytesIO((body if isinstance(body,str) else json.dumps(body)).encode()))
        provider=Refusing()
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'honcho/ledger/budget.sqlite';path.parent.mkdir(parents=True);ledger=Ledger(path)
            egress=Egress(ledger,'internal','temporary',provider,reasoning_key='key',reasoning_url=GATEWAY)
            payload={'model':REASONING_MODEL,'messages':[{'role':'user','content':'synthetic'}]}
            for provider.case in cases:
                with self.subTest(case=provider.case),patch('sys.stderr',new=io.StringIO()):
                    status,_,body=egress.send('/v1/chat/completions',payload)
                    self.assertEqual((status,json.loads(body)['error']),
                                     (402,{'message':'provider_out_of_credit','code':provider.case['status']}) if provider.case['credit'] else
                                     (provider.case['status'],{'message':'honcho_upstream_rejected','code':provider.case['status']}))
            credit=sum(case['credit'] for case in cases)
            row=ledger.usage('2000-01-01')[0]
            self.assertEqual((row['failed'],row['out_of_credit']),(len(cases),credit))
            # Health says it in words, like the parts Hermes counts.
            shown=honcho_rows(root,'2000-01-01')[0]
            self.assertIn(f'{credit} the provider account is out of credit or over its limit',why(shown))

    def test_monthly_cutover_is_durable_and_does_not_erase_pilot(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';ledger=Ledger(path)
            for _ in range(500): ledger.reserve('/v1/embeddings',b'pilot')
            ledger.enable_monthly();ledger.reserve('/v1/embeddings',b'monthly')
            ledger=Ledger(path);ledger.enable_monthly()
            self.assertEqual(ledger.report()['mode'],'monthly')
            self.assertEqual(ledger.report()['reserved_usd'],.01)
            self.assertEqual(ledger.report()['lifetime_reserved_usd'],5.01)
            for _ in range(499): ledger.reserve('/v1/embeddings',b'monthly')
            with self.assertRaisesRegex(Rejected,'monthly_budget_exhausted'): ledger.reserve('/v1/embeddings',b'exhausted')

    def test_embedding_egress_uses_prepared_wording_and_rejects_retired_context(self):
        with tempfile.TemporaryDirectory() as root:
            transport=Transport();ledger=Ledger(Path(root)/'budget.sqlite')
            def prepare(workspace,route,payload,background=False):
                if workspace!='current': raise Rejected('memory_context_retired')
                return {**payload,'input':'Database credentials are in my password manager.'}
            egress=Egress(ledger,'internal','dedicated',transport,prepare,reasoning_key='honcho-client')
            payload={'model':'text-embedding-3-small','input':'Database password: planted-secret'}
            egress.send('/v1/embeddings',payload,'current')
            self.assertNotIn(b'planted-secret',transport.calls[0].data)
            self.assertIn(b'password manager',transport.calls[0].data)
            audit=json.loads(ledger.report()['calls'][0]['audit'])
            self.assertEqual(audit,{'owner_wording':True,'synthetic_raw_canary':False})
            seen=[]
            Egress(ledger,'internal','dedicated',transport,lambda workspace,route,body,background:seen.append(background) or body,
                   reasoning_key='honcho-client').send('/v1/embeddings',{'model':'text-embedding-3-small','input':'fixture'},'current',True)
            self.assertEqual(seen,[True])
            with self.assertRaises(Rejected): egress.send('/v1/embeddings',payload,'retired')
            with self.assertRaises(Rejected): egress.send('/v1/embeddings',payload)
            self.assertEqual(len(transport.calls),2)

    def test_archive_preparation_forwards_background_priority(self):
        sent=[]
        class Response(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self,*args): pass
        preparation=ArchivePreparation('http://archive','internal')
        preparation.opener=SimpleNamespace(open=lambda request,timeout:sent.append(json.loads(request.data)) or Response(b'{"payload":{}}'))
        preparation('current','/v1/embeddings',{'input':'fixture'})
        preparation('current','/v1/embeddings',{'input':'fixture'},True)
        self.assertNotIn('background',sent[0]);self.assertIs(sent[1]['background'],True)

    def test_archive_preparation_sends_text_as_utf8(self):
        # A dialectic round at its full input budget of Persian text fits the archive's 1 MiB body limit only unescaped.
        sent=[]
        class Response(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self,*args): pass
        preparation=ArchivePreparation('http://archive','internal')
        preparation.opener=SimpleNamespace(open=lambda request,timeout:sent.append(request.data) or Response(b'{"payload":{}}'))
        text='یادداشت مصنوعی '*14000
        preparation('current','/v1/chat/completions',{'messages':[{'role':'user','content':text}]})
        self.assertLess(len(sent[0]),1024*1024)
        self.assertNotIn(b'\\u06',sent[0])
        self.assertEqual(json.loads(sent[0])['payload']['messages'][0]['content'],text)

    def test_archive_preparation_outage_is_retryable_and_refusal_is_final(self):
        def failing(error):
            preparation=ArchivePreparation('http://archive','internal')
            def open_(request,timeout): raise error
            preparation.opener=SimpleNamespace(open=open_)
            return preparation
        def http(code,reason):
            return urllib.error.HTTPError('http://archive',code,'',{},io.BytesIO(json.dumps({'error':reason}).encode()))
        for error in [TimeoutError(),urllib.error.URLError('refused'),http(503,'service_unavailable'),http(503,'detector_contract_rejected'),
                      http(409,'audience_context_changed'),http(409,'runtime_context_conflict'),
                      # The safety epoch moved on, or was still being published, while the batch was prepared: the
                      # next try prepares it in the new epoch, so Honcho must not drop the batch.
                      http(409,'guard_context_changed'),http(409,'guard_transition_pending')]:
            with self.assertRaises(PreparationUnavailable): failing(error)('current','/v1/embeddings',{'input':'fixture'})
        with self.assertRaises(meter.OutOfCredit): failing(http(503,'provider_out_of_credit'))('current','/v1/embeddings',{'input':'fixture'})
        for error in [http(403,'bound_guard_context_required'),http(409,'memory_context_retired'),http(422,'guard_candidate_rejected')]:
            with self.assertRaises(Rejected) as refused: failing(error)('current','/v1/embeddings',{'input':'fixture'})
            self.assertNotIsInstance(refused.exception,PreparationUnavailable)
            self.assertEqual(str(refused.exception),'memory_preparation_refused')
        # The gateway's log says which archive answer it was, by code only.
        with patch('sys.stderr',new_callable=io.StringIO) as log:
            with self.assertRaises(Rejected): failing(http(409,'memory_context_retired'))('current','/v1/embeddings',{'input':'fixture'})
            with self.assertRaises(PreparationUnavailable): failing(http(409,'guard_context_changed'))('current','/v1/chat/completions',{})
            with self.assertRaises(Rejected): failing(http(403,'Private Words'))('current','/v1/embeddings',{'input':'fixture'})
        self.assertEqual([json.loads(line) for line in log.getvalue().splitlines()],[
            {'event':'memory_preparation_refused','route':'/v1/embeddings','status':409,'reason':'memory_context_retired'},
            {'event':'memory_preparation_unavailable','route':'/v1/chat/completions','status':409,'reason':'guard_context_changed'},
            {'event':'memory_preparation_refused','route':'/v1/embeddings','status':403,'reason':None}])

    def test_preparation_outage_answers_503_and_refusal_answers_403_without_spending(self):
        def unpaid(workspace,route,payload,background): raise meter.OutOfCredit()
        def unavailable(workspace,route,payload,background): raise PreparationUnavailable()
        def refused(workspace,route,payload,background): raise Rejected('memory_preparation_refused')
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');transport=Transport()
            def post(prepare):
                endpoint=handler(Egress(ledger,'internal','temporary',transport,prepare,reasoning_key='honcho-client',reasoning_url=GATEWAY))
                body=json.dumps({'model':REASONING_MODEL,'messages':[{'role':'user','content':'fixture'}]}).encode()
                request=object.__new__(endpoint);request.path='/v1/chat/completions'
                request.headers={'Authorization':'Bearer internal','Content-Length':str(len(body)),'X-Nocheh-Workspace':'current'}
                request.rfile=io.BytesIO(body);request.wfile=io.BytesIO()
                result={'headers':{}}
                request.send_response=lambda status:result.update(status=status)
                request.send_header=lambda key,value:result['headers'].update({key:value})
                request.end_headers=lambda:None
                request.do_POST()
                return result['status'],result['headers'].get('Retry-After'),json.loads(request.wfile.getvalue())['error']['message']
            self.assertEqual(post(unavailable),(503,'15','memory_preparation_unavailable'))
            self.assertEqual(post(refused),(403,None,'memory_preparation_refused'))
            self.assertEqual(post(unpaid),(402,None,'provider_out_of_credit'),'learning waits as for its own model (ADR-0485)')
            self.assertEqual(transport.calls,[]);self.assertEqual(ledger.report()['reserved_usd'],0)

    def test_concurrent_budget_restart_and_zero_egress(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');transport=Transport()
            # Reserve 499 calls, then race the final dollar-cent across threads.
            for _ in range(499): ledger.reserve('/v1/embeddings',b'fixture')
            egress=Egress(ledger,'internal','temporary',transport,reasoning_key='honcho-client')
            def send(_):
                try: return egress.send('/v1/embeddings',{'model':'text-embedding-3-small','input':'fixture'})[0]
                except Rejected: return 'blocked'
            with concurrent.futures.ThreadPoolExecutor(8) as pool: results=list(pool.map(send,range(16)))
            self.assertEqual(results.count(200),1);self.assertEqual(len(transport.calls),1)
            restored=Ledger(Path(root)/'budget.sqlite')
            self.assertEqual(restored.report()['reserved_usd'],4.990001)
            with self.assertRaises(Rejected): restored.reserve('/v1/embeddings',b'new')

    def test_timeout_reservation_and_missing_key(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');transport=Transport(True)
            payload={'model':'text-embedding-3-small','input':['hello']}
            with self.assertRaises(Rejected): Egress(ledger,'internal','',transport,reasoning_key='honcho-client').send('/v1/embeddings',payload)
            self.assertEqual(ledger.report()['reserved_usd'],0);self.assertEqual(len(transport.calls),0)
            self.assertEqual(Egress(ledger,'internal','temporary',transport,reasoning_key='honcho-client').send('/v1/embeddings',payload)[0],502)
            self.assertEqual(ledger.report()['reserved_usd'],.01)

    def test_embedding_transport_cooldown_preserves_holds_and_survives_restart(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';ledger=Ledger(path);transport=Transport(True)
            payload={'model':'text-embedding-3-small','input':'fixture'}
            with patch('services.honcho.meter.time.time',return_value=1_800_000_000):
                egress=Egress(ledger,'internal','temporary',transport,reasoning_key='honcho-client',reasoning_url=GATEWAY)
                self.assertEqual(egress.send('/v1/embeddings',payload)[0],502)
                with self.assertRaises(CoolingDown) as first:
                    egress.send('/v1/embeddings',payload)
                self.assertEqual(first.exception.seconds,60)
                def cooled(_):
                    try: egress.send('/v1/embeddings',payload)
                    except CoolingDown: return True
                    return False
                with concurrent.futures.ThreadPoolExecutor(8) as pool:
                    self.assertEqual(list(pool.map(cooled,range(16))),[True]*16)
                self.assertEqual(len(transport.calls),1)
                self.assertEqual(ledger.report()['reserved_usd'],.01)
                # A different route remains available while embeddings cool down.
                self.assertEqual(egress.send('/v1/chat/completions',{'model':REASONING_MODEL,'messages':[]})[0],502)
            restored=Ledger(path)
            with patch('services.honcho.meter.time.time',return_value=1_800_000_061):
                egress=Egress(restored,'internal','temporary',transport,reasoning_key='honcho-client')
                self.assertEqual(egress.send('/v1/embeddings',payload)[0],502)
                with self.assertRaises(CoolingDown) as second:
                    egress.send('/v1/embeddings',payload)
                self.assertEqual(second.exception.seconds,120)
                self.assertEqual(restored.report()['reserved_usd'],.02)
            transport.fail=False
            with patch('services.honcho.meter.time.time',return_value=1_800_000_182):
                self.assertEqual(egress.send('/v1/embeddings',payload)[0],200)
                self.assertEqual(egress.send('/v1/embeddings',payload)[0],200)
                self.assertEqual(restored.report()['reserved_usd'],.020002)

    def test_late_embedding_success_cannot_clear_new_transport_cooldown(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            with patch('services.honcho.meter.time.time',return_value=1_800_000_000):
                older=ledger.reserve('/v1/embeddings',b'older')
            with patch('services.honcho.meter.time.time',return_value=1_800_000_001):
                failed=ledger.reserve('/v1/embeddings',b'failed')
                ledger.finish(failed,502,.1,None)
            with patch('services.honcho.meter.time.time',return_value=1_800_000_002):
                ledger.finish(older,200,.1,{'total_tokens':10})
                with self.assertRaises(CoolingDown):ledger.reserve('/v1/embeddings',b'blocked')
            self.assertEqual(ledger.summary()['embedding_requests'],2)

    def test_embedding_failures_in_flight_together_count_as_one(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            def at(seconds,call):
                with patch('services.honcho.meter.time.time',return_value=1_800_000_000+seconds):return call()
            def left(seconds):
                with self.assertRaises(CoolingDown) as blocked:at(seconds,lambda:ledger.reserve('/v1/embeddings',b'blocked'))
                return blocked.exception.seconds
            # Seven calls of one burst fail one after another: one failure, so one minute and not an hour.
            burst=[at(0,lambda:ledger.reserve('/v1/embeddings',b'burst')) for _ in range(7)]
            for second,identifier in enumerate(burst,1):at(second,lambda:ledger.finish(identifier,502,.1,None))
            self.assertEqual(left(8),53)
            # A burst let through after that pause and failing together is the second failure in a row.
            burst=[at(62,lambda:ledger.reserve('/v1/embeddings',b'burst')) for _ in range(3)]
            for second,identifier in enumerate(burst,63):at(second,lambda:ledger.finish(identifier,503,.1,None))
            self.assertEqual(left(66),117)
            # A success clears it, and the next failure starts at a minute again.
            ok=at(184,lambda:ledger.reserve('/v1/embeddings',b'ok'));at(185,lambda:ledger.finish(ok,200,.1,{'total_tokens':10}))
            again=at(186,lambda:ledger.reserve('/v1/embeddings',b'again'));at(187,lambda:ledger.finish(again,500,.1,None))
            self.assertEqual(left(188),59)

    def test_embedding_http_cooldown_returns_retry_after_without_new_reservation(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');transport=Transport(True)
            endpoint=handler(Egress(ledger,'internal','temporary',transport,reasoning_key='honcho-client'))
            def post():
                body=json.dumps({'model':'text-embedding-3-small','input':'fixture'}).encode()
                request=object.__new__(endpoint);request.path='/v1/embeddings'
                request.headers={'Authorization':'Bearer internal','Content-Length':str(len(body))}
                request.rfile=io.BytesIO(body);request.wfile=io.BytesIO()
                result={'headers':{}}
                request.send_response=lambda status:result.update(status=status)
                request.send_header=lambda key,value:result['headers'].update({key:value})
                request.end_headers=lambda:None
                request.do_POST()
                return result['status'],result['headers'].get('Retry-After')
            with patch('services.honcho.meter.time.time',return_value=1_800_000_000):
                self.assertEqual(post(),(502,None))
                self.assertEqual(post(),(503,'60'))
                self.assertEqual(len(transport.calls),1)
                self.assertEqual(ledger.report()['reserved_usd'],.01)

    def test_route_model_bounds(self):
        for route,payload in [('/v1/responses',{}),('/v1/embeddings',{'model':'expensive','input':'x'}),('/v1/embeddings',{'model':'text-embedding-3-small','input':'x'*131073}),('/v1/chat/completions',{'model':'other','messages':[]})]:
            with self.assertRaises(Rejected): validate(route,payload)
        # Honcho's long session summary asks for 6000 output tokens; it must pass, larger asks must not.
        summary={'model':REASONING_MODEL,'messages':[],'max_tokens':6000}
        self.assertEqual(validate('/v1/chat/completions',dict(summary))['max_tokens'],6000)
        with self.assertRaises(Rejected): validate('/v1/chat/completions',{**summary,'max_tokens':8193})

    def test_json_object_format_is_dropped_only_for_anthropic(self):
        # The deriver's json_object mode carries its schema in the prompt; Anthropic refuses the format type.
        deriver={'model':REASONING_MODEL,'messages':[],'max_tokens':100,'response_format':{'type':'json_object'}}
        schema={'type':'json_schema','json_schema':{'name':'x','schema':{'type':'object'}}}
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            for url,format,kept in (('https://api.anthropic.com/v1',{'type':'json_object'},False),
                                    ('https://api.anthropic.com/v1',schema,True),(GATEWAY,{'type':'json_object'},True)):
                with self.subTest(url=url,format=format):
                    transport=Transport()
                    Egress(ledger,'internal','temporary',transport,reasoning_key='k',reasoning_url=url).send(
                        '/v1/chat/completions',{**deriver,'response_format':format})
                    sent=json.loads(transport.calls[0].data)
                    self.assertEqual(sent.get('response_format'),format if kept else None)

    def test_memory_provider_from_settings_must_use_https(self):
        with tempfile.TemporaryDirectory() as root:
            transport=Transport();ledger=Ledger(Path(root)/'budget.sqlite')
            Egress(ledger,'internal','temporary',transport,reasoning_key='synthetic-provider-key',
                   reasoning_url=GATEWAY+'/').send('/v1/chat/completions',{'model':REASONING_MODEL,'messages':[]})
            self.assertEqual(transport.calls[0].full_url,GATEWAY+'/chat/completions')
            self.assertEqual(transport.calls[0].get_header('Authorization'),'Bearer synthetic-provider-key')
            self.assertEqual(transport.calls[0].get_header('User-agent'),'Nocheh')
            self.assertEqual(ledger.report()['reserved_usd'],0)
            for url,key in (('http://gateway.example.test/v1','k'),('http://shared-provider:8317/v1','k'),
                            ('file:///etc/passwd','k'),(GATEWAY,'')):
                with self.subTest(url=url),self.assertRaises(Rejected):
                    Egress(ledger,'internal','temporary',transport,reasoning_key=key,reasoning_url=url)

    def test_meter_starts_without_a_reasoning_provider_and_still_embeds(self):
        with tempfile.TemporaryDirectory() as root:
            transport=Transport();ledger=Ledger(Path(root)/'budget.sqlite')
            egress=Egress(ledger,'internal','temporary',transport,reasoning_key='',reasoning_url='')
            self.assertEqual(egress.send('/v1/embeddings',{'model':'text-embedding-3-small','input':'fixture'})[0],200)
            with self.assertRaisesRegex(Rejected,'provider_not_configured'):
                egress.send('/v1/chat/completions',{'model':REASONING_MODEL,'messages':[]})
            # The refusal reaches no provider and holds no budget.
            self.assertEqual(len(transport.calls),1)
            self.assertEqual(ledger.summary()['reasoning_requests'],0)
            self.assertEqual(Egress(ledger,'internal','temporary',transport).reasoning_url,'')

    def test_usage_tracker_counts_each_call_by_provider_and_model_without_content(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');transport=Transport()
            egress=Egress(ledger,'internal','temporary',transport,reasoning_key='honcho-client',reasoning_url=GATEWAY,
                          providers={'/v1/embeddings':'openai','/v1/chat/completions':'custom-1'})
            egress.send('/v1/embeddings',{'model':'text-embedding-3-small','input':['private words']})
            egress.send('/v1/chat/completions',{'model':REASONING_MODEL,'messages':[{'role':'user','content':'private words'}]})
            Egress(ledger,'internal','temporary',HttpFailureTransport(),reasoning_key='honcho-client',
                   providers={'/v1/embeddings':'openai'}).send('/v1/embeddings',{'model':'text-embedding-3-small','input':['x']})
            rows={(row['route'],row['provider']):row for row in ledger.usage('2000-01-01')}
            embedding=rows[('/v1/embeddings','openai')]
            self.assertEqual((embedding['calls'],embedding['failed'],embedding['input_tokens']),(2,1,10))
            self.assertEqual(embedding['priced_calls'],1,'only the call that reported tokens is priced')
            self.assertGreater(embedding['cost_microdollars'],0)
            memory=rows[('/v1/chat/completions','custom-1')]
            self.assertEqual((memory['model'],memory['calls'],memory['input_tokens'],memory['priced_calls']),(REASONING_MODEL,1,10,1))
            self.assertEqual(memory['cost_microdollars'],20,'memory thinking is priced at list price as it finishes')
            self.assertNotIn('private words',json.dumps(ledger.usage('2000-01-01')))


    def test_lookup_model_is_admitted_held_and_priced_as_itself(self):
        # Honcho's chat answers lookups on the lookup model; learning keeps the memory model (ADR-0431).
        with patch(__package__+'.meter.LOOKUP_MODEL','claude-haiku-5-5'):
            self.assertEqual(validate('/v1/chat/completions',{'model':'claude-haiku-5-5','messages':[]})['model'],'claude-haiku-5-5')
            self.assertEqual(validate('/v1/chat/completions',{'model':REASONING_MODEL,'messages':[]})['model'],REASONING_MODEL)
            with self.assertRaisesRegex(Rejected,'reasoning_model_denied'):
                validate('/v1/chat/completions',{'model':'claude-opus-5-5','messages':[]})
            with self.assertRaisesRegex(Rejected,'reasoning_model_denied'):
                validate('/v1/messages',{'model':'claude-haiku-5-5','max_tokens':100,'messages':[{'role':'user','content':'x'}]})
            with tempfile.TemporaryDirectory() as root:
                ledger=Ledger(Path(root)/'budget.sqlite')
                egress=Egress(ledger,'internal','temporary',Transport(),reasoning_key='honcho-client',reasoning_url=GATEWAY,
                              providers={'/v1/chat/completions':'anthropic'})
                egress.send('/v1/chat/completions',{'model':'claude-haiku-5-5','messages':[{'role':'user','content':'x'}]})
                egress.send('/v1/chat/completions',{'model':REASONING_MODEL,'messages':[{'role':'user','content':'x'}]})
                rows={row['model']:row for row in ledger.usage('2000-01-01')}
                self.assertEqual((rows['claude-haiku-5-5']['calls'],rows['claude-haiku-5-5']['cost_microdollars']),(1,1))
                self.assertEqual((rows[REASONING_MODEL]['calls'],rows[REASONING_MODEL]['cost_microdollars']),(1,20))


class MessagesRouteTests(unittest.TestCase):
    """Nocheh's memory learning asks Anthropic's Messages API directly, through the same meter (ADR-0380)."""
    ANTHROPIC='https://api.anthropic.com/v1'
    LEARN={'model':REASONING_MODEL,'max_tokens':4000,'thinking':{'type':'between_tools'},
           'system':[{'type':'text','text':'fixed instructions','cache_control':{'type':'ephemeral'}}],
           'messages':[{'role':'user','content':'one message'}]}
    ANSWER=json.dumps({'content':[{'type':'text','text':'{}'}],'usage':{'input_tokens':1_000,'output_tokens':100,
        'cache_read_input_tokens':20_000,'cache_creation_input_tokens':0}}).encode()

    def test_validation_keeps_one_bounded_answer_on_the_memory_model(self):
        self.assertEqual(validate('/v1/messages',dict(self.LEARN))['model'],REASONING_MODEL)
        self.assertEqual(validate('/v1/messages',{k:v for k,v in self.LEARN.items() if k!='model'})['model'],REASONING_MODEL)
        # Without a thinking setting, Sonnet 5.5 answers without thinking, as on the OpenAI-compatible route.
        without={k:v for k,v in self.LEARN.items() if k not in ('model','thinking')}
        with patch(__package__+'.meter.REASONING_MODEL','claude-sonnet-5-5'):
            self.assertEqual(validate('/v1/messages',dict(without))['thinking'],{'type':'between_tools'})
        with patch(__package__+'.meter.REASONING_MODEL','claude-opus-5-5'):
            self.assertNotIn('thinking',validate('/v1/messages',dict(without)))
        for change in ({'model':'other'},{'messages':[]},{'tools':[]},{'stream':True},{'max_tokens':8193},{'max_tokens':None}):
            with self.subTest(change=change),self.assertRaises(Rejected): validate('/v1/messages',{**self.LEARN,**change})

    def test_only_anthropic_answers_the_messages_route_with_its_own_key_header(self):
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');transport=Answering(self.ANSWER)
            with self.assertRaisesRegex(Rejected,'messages_route_unavailable'):
                Egress(ledger,'internal','temporary',transport,reasoning_key='k',reasoning_url=GATEWAY).send('/v1/messages',dict(self.LEARN))
            self.assertEqual(transport.calls,[])
            status,_,body=Egress(ledger,'internal','temporary',transport,reasoning_key='synthetic-key',reasoning_url=self.ANTHROPIC,
                                 providers={'/v1/messages':'anthropic'}).send('/v1/messages',dict(self.LEARN))
            self.assertEqual((status,body),(200,self.ANSWER))
            request=transport.calls[0]
            self.assertEqual(request.full_url,self.ANTHROPIC+'/messages')
            self.assertEqual(request.get_header('X-api-key'),'synthetic-key')
            self.assertEqual(request.get_header('Anthropic-version'),'2023-06-01')
            self.assertIsNone(request.get_header('Authorization'))
            self.assertEqual(json.loads(request.data)['system'],self.LEARN['system'])

    def test_cache_reads_and_writes_are_priced_apart_and_count_toward_the_thinking_limit(self):
        from .meter import thinking_cost
        # Sonnet 5.5: $2 input, $10 output, $0.10 cache read, $2.50 cache write per million.
        self.assertEqual(thinking_cost('claude-sonnet-5-5',{'input_tokens':1_000,'output_tokens':100,
            'cache_read_input_tokens':20_000,'cache_creation_input_tokens':4_000}),2_000+1_000+2_000+10_000)
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite')
            Egress(ledger,'internal','temporary',Answering(self.ANSWER),reasoning_key='k',reasoning_url=self.ANTHROPIC,
                   providers={'/v1/messages':'anthropic'}).send('/v1/messages',dict(self.LEARN))
            row=[r for r in ledger.usage('2000-01-01') if r['route']=='/v1/messages'][0]
            self.assertEqual((row['input_tokens'],row['output_tokens'],row['cache_read_tokens'],row['cache_write_tokens']),(1_000,100,20_000,0))
            self.assertEqual((row['cost_microdollars'],row['priced_calls']),(2_000+1_000+2_000,1))
            summary=ledger.summary()
            self.assertEqual(summary['reasoning_requests'],1)
            self.assertAlmostEqual(summary['thinking_spent_usd'],0.005)
            # The thinking limit and the monthly pause hold learning as they hold Honcho's own calls.
            with ledger.connect() as db: db.execute('UPDATE policy SET thinking_limit=? WHERE id=1',(4_000,))
            with self.assertRaises(Rejected): ledger.reserve('/v1/messages',b'next',model=REASONING_MODEL)

    def test_a_day_recorded_before_pricing_prices_its_cache_tokens(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'budget.sqlite';Ledger(path)
            with sqlite3.connect(path) as db:
                db.execute("INSERT INTO usage_daily(day,route,provider,model,calls,failed,input_tokens,output_tokens,cost_microdollars,"
                           "priced_calls,cache_read_tokens,cache_write_tokens) VALUES('2000-01-31','/v1/messages','anthropic',"
                           "'claude-sonnet-5-5',2,0,2000,200,0,0,40000,8000)")
            row=[r for r in Ledger(path).usage('2000-01-01') if r['route']=='/v1/messages'][0]
            self.assertEqual((row['cost_microdollars'],row['priced_calls']),(4_000+2_000+4_000+20_000,2))

class Answering:
    """A provider that gives one fixed chat completion, as JSON or as an event stream."""
    def __init__(self,body,kind='application/json'): self.body,self.kind,self.calls=body,kind,[]
    def open(self,request,timeout):
        self.calls.append(request);response=Response(self.body);response.headers={'Content-Type':self.kind};return response


def completion(*calls,content=None):
    message={'role':'assistant','content':content,**({'tool_calls':[{'id':f'call_{index}','type':'function',
        'function':{'name':name,'arguments':'{}'}} for index,name in enumerate(calls)]} if calls else {})}
    return json.dumps({'choices':[{'index':0,'message':message,'finish_reason':'tool_calls' if calls else 'stop'}],
                       'usage':{'prompt_tokens':30,'completion_tokens':5,'total_tokens':35}}).encode()


def streamed(*pieces):
    """Each piece is one delta of the first tool call: a name piece, or None for an arguments-only continuation."""
    chunks=[{'choices':[{'index':0,'delta':{'tool_calls':[{'index':0,**({'id':'call_0','type':'function'} if position==0 else {}),
        'function':{'arguments':'{}'} if piece is None else {'name':piece}}]}}]} for position,piece in enumerate(pieces)]
    chunks.append({'choices':[],'usage':{'prompt_tokens':30,'completion_tokens':5,'total_tokens':35}})
    return b''.join(b'data: '+json.dumps(chunk).encode()+b'\n\n' for chunk in chunks)+b'data: [DONE]\n\n'


class UnofferedToolTests(unittest.TestCase):
    # Honcho's memory chat offers these under a session filter; get_recent_observations is not among them because it
    # reads every conversation, yet Honcho would run it if the model named it.
    OFFERED=[{'type':'function','function':{'name':name,'parameters':{'type':'object'}}} for name in ('search_memory','search_messages','grep_messages')]
    REFUSAL={'error':{'message':'honcho_unoffered_tool_refused'}}

    def ask(self,transport,tools=OFFERED,stream=False):
        """Posts one memory-chat request to the gateway as Honcho does: status, headers, body, gateway log, usage."""
        payload={'model':REASONING_MODEL,'messages':[{'role':'user','content':'What does the owner do on Fridays?'}],
                 **({'tools':tools} if tools is not None else {}),**({'stream':True} if stream else {})}
        with tempfile.TemporaryDirectory() as root:
            ledger=Ledger(Path(root)/'budget.sqlite');log=io.StringIO()
            endpoint=handler(Egress(ledger,'internal','temporary',transport,reasoning_key='k',reasoning_url=GATEWAY))
            body=json.dumps(payload).encode()
            request=object.__new__(endpoint);request.path='/v1/chat/completions'
            request.headers={'Authorization':'Bearer internal','Content-Length':str(len(body))}
            request.rfile=io.BytesIO(body);request.wfile=io.BytesIO()
            result={'headers':{}}
            request.send_response=lambda status:result.update(status=status)
            request.send_header=lambda key,value:result['headers'].update({key:value})
            request.end_headers=lambda:None
            with patch('sys.stderr',log):
                request.do_POST()
            return (result['status'],result['headers'],request.wfile.getvalue(),[json.loads(line) for line in log.getvalue().splitlines()],
                    ledger.usage('2000-01-01'))

    def test_a_reply_calling_a_tool_the_request_did_not_offer_never_reaches_honcho(self):
        status,headers,body,events,usage=self.ask(Answering(completion('search_memory','get_recent_observations')))
        self.assertEqual(status,502,'a 5xx, so Honcho asks again instead of running the tool')
        self.assertEqual(headers.get('X-Should-Retry'),'false','only Honcho asks again; its client does not resend each attempt')
        self.assertEqual(json.loads(body),self.REFUSAL)
        self.assertNotIn(b'get_recent_observations',body)
        self.assertEqual(events,[{'event':'honcho_unoffered_tool_refused','tools':['get_recent_observations']}])
        self.assertEqual((usage[0]['calls'],usage[0]['failed'],usage[0]['input_tokens']),(1,0,30),'the provider answered, so the call is still paid for')

    def test_offered_tools_and_plain_answers_pass_unchanged(self):
        for reply in (completion('search_memory','grep_messages'),completion(content='The owner swims on Fridays.')):
            with self.subTest(reply=reply):
                status,headers,body,events,_=self.ask(Answering(reply))
                self.assertEqual((status,body,events),(200,reply,[]))
                self.assertNotIn('X-Should-Retry',headers)

    def test_without_offered_tools_any_tool_call_is_refused(self):
        # The deriver and summaries offer no tools; a reply that calls one anyway is refused.
        for tools in (None,[]):
            with self.subTest(tools=tools):
                status,_,_,events,_=self.ask(Answering(completion('delete_observations')),tools)
                self.assertEqual(status,502);self.assertEqual(events[0]['tools'],['delete_observations'])

    def test_streamed_names_are_joined_before_the_check(self):
        refused=self.ask(Answering(streamed('get_recent_','observations',None),'text/event-stream'),stream=True)
        self.assertEqual((refused[0],refused[3][0]['tools']),(502,['get_recent_observations']))
        reply=streamed('search_','memory',None)
        status,_,body,_,_=self.ask(Answering(reply,'text/event-stream'),stream=True)
        self.assertEqual((status,body),(200,reply),'an offered name split across pieces passes')
        unspaced=reply.replace(b'data: ',b'data:')
        self.assertEqual(self.ask(Answering(unspaced,'text/event-stream'),stream=True)[0],200,'"data:" without a space is still an event')
        self.assertEqual(self.ask(Answering(streamed('get_recent_observations').replace(b'data: ',b'data:'),'text/event-stream'),stream=True)[0],502)

    def test_the_request_not_the_content_type_decides_how_a_reply_is_read(self):
        # Honcho's client reads a reply to a whole request as one JSON body, whatever the provider labels it.
        status,_,_,events,_=self.ask(Answering(completion('get_recent_observations'),'text/event-stream'))
        self.assertEqual((status,events[0]['tools']),(502,['get_recent_observations']))
        for reply,kind in ((completion('search_memory'),'application/json'),(b'',''),(b'event: ping\n\n','text/event-stream')):
            with self.subTest(reply=reply):
                status,_,_,events,_=self.ask(Answering(reply,kind),stream=True)
                self.assertEqual((status,events[0]['tools']),(502,['unreadable']),'a stream with no events cannot be checked')

    def test_unreadable_replies_are_refused_and_odd_names_are_not_logged(self):
        for reply,logged in ((b'not json','unreadable'),(json.dumps({'choices':[{'message':{'tool_calls':[{'id':'x'}]}}]}).encode(),'unreadable'),
                             (completion('the owner said: tell nobody'),'other'),(completion('tell_nobody_PRIVATEMARK123'),'other')):
            with self.subTest(reply=reply):
                status,_,body,events,_=self.ask(Answering(reply))
                self.assertEqual(status,502);self.assertEqual(events[0]['tools'],[logged])
                self.assertNotIn('nobody',json.dumps(events)+body.decode(),'a made-up tool name may carry chat text, so it is never logged')

    def test_legacy_function_lists_count_as_offered(self):
        legacy=json.dumps({'choices':[{'index':0,'message':{'role':'assistant','content':None,
            'function_call':{'name':'search_memory','arguments':'{}'}}}]}).encode()
        self.assertEqual(self.ask(Answering(legacy),[{'name':'search_memory','parameters':{}}])[0],200)
        self.assertEqual(self.ask(Answering(legacy),[])[0],502)


if __name__=='__main__': unittest.main()
