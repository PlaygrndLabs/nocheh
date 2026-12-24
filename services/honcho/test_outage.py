import contextlib
import unittest
from types import SimpleNamespace

from services.honcho import provenance
from services.honcho.outage import (AGAIN_EVERY,AGAIN_LIMIT,AGAIN_SQL,FAILED,LONGEST,MARK_SQL,RESTS,SEEN,TRIES,UNMARK_SQL,NotReady,Pause,bind_claims,
                                    bind_failures,bind_learning,bind_told,outage,refused)


class Answer(Exception):
    """An SDK's status error: the provider or the gateway answered."""
    def __init__(self,status,message='',**headers):
        super().__init__(f"Error code: {status} - {{'error': {{'message': '{message}'}}}}")
        self.status_code=status
        self.response=SimpleNamespace(headers={name.replace('_','-'):value for name,value in headers.items()})


class Wrapped(Exception):
    """Honcho's own error: it carries a status and no answer."""
    status_code=503


def wrapped(cause):
    try: raise Wrapped() from cause
    except Wrapped as error: return error


lost=lambda error:isinstance(error,ConnectionError)


class OutageTests(unittest.TestCase):
    def test_which_errors_are_an_outage_and_how_long_it_asks_to_wait(self):
        self.assertEqual(outage(Answer(502),lost),(None,True))
        self.assertEqual(outage(wrapped(Answer(529)),lost),(None,True),'Honcho wraps the answer in an error of its own')
        self.assertEqual(outage(Answer(429,Retry_After='20'),lost),(20,True))
        self.assertEqual(outage(ConnectionError(),lost),(None,True))
        self.assertEqual(outage(Answer(503,'embedding_route_cooling_down',Retry_After='41'),lost),(41,True),'the thinking before it was paid')
        self.assertEqual(outage(Answer(403,'monthly_thinking_limit_reached'),lost),(LONGEST,False),'a limit is no fault of the task')
        self.assertEqual(outage(wrapped(Answer(402,'provider_out_of_credit')),lost),(None,False),'nor is an account out of credit')
        self.assertEqual(outage(Answer(503,'memory_preparation_unavailable',Retry_After='15'),lost),(15,True))
        for error in (Answer(403,'memory_preparation_refused'),Answer(400),Answer(502,'honcho_unoffered_tool_refused',X_Should_Retry='false'),
                      Wrapped(),ValueError('a reply that is no JSON')):
            self.assertIsNone(outage(error,lost),error)

    def test_only_a_refused_request_is_never_asked_again(self):
        self.assertTrue(refused(Answer(403,'memory_preparation_refused')))
        self.assertTrue(refused(wrapped(Answer(400))))
        for error in (Answer(502),Answer(429),ValueError(),Wrapped()): self.assertFalse(refused(error),error)

    def test_failures_of_one_outage_start_one_wait_and_each_later_one_doubles_it(self):
        now=[0];pause=Pause(lambda:now[0])
        self.assertFalse(pause.active())
        for _ in range(7): pause.begin()
        self.assertEqual(pause.until,60,'seven that failed together wait a minute, not an hour')
        waits=[]
        for _ in range(8):
            now[0]=pause.until;self.assertFalse(pause.active());pause.begin();waits.append(pause.until-now[0])
        self.assertEqual(waits,[120,240,480,960,1920,3600,3600,3600])
        pause.worked();self.assertGreater(pause.streak,1,'work that ends during a wait began before it')
        now[0]=pause.until;pause.worked();pause.begin()
        self.assertEqual(pause.until-now[0],60,'learning worked since, so this is a new outage')
        pause.begin(300);self.assertEqual(pause.until-now[0],300,'the provider asks for longer')
        pause.begin(10**6);self.assertEqual(pause.until-now[0],LONGEST)


class BindingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.now,self.log,self.attempts=[0],[],{}
        test=self
        class Manager:
            async def _handle_processing_error(self,error,items,key,context): test.log.append(('failed',items[0].id));return False
            async def mark_queue_items_as_processed(self,items,key): test.log.append(('done',items[0].id))
            async def get_and_claim_work_units(self): test.log.append(('claim',));return {}
            async def _get_work_unit_retry_attempts(self,key): return test.attempts.get(key,0)
            async def _set_work_unit_retry_attempts(self,key,tries): test.attempts[key]=tries
        class Database:
            async def execute(self,sql,values):
                test.log.append(({MARK_SQL:'mark',UNMARK_SQL:'unmark',AGAIN_SQL:'again'}.get(sql,sql),values));return SimpleNamespace(rowcount=0)
            async def commit(self): pass
        @contextlib.asynccontextmanager
        async def service_db(name): yield Database()
        async def process_item(item): test.log.append(('process',item.payload))
        self.module=SimpleNamespace(QueueManager=Manager,service_db=service_db,process_item=process_item)
        self.pause=Pause(lambda:self.now[0])
        bind_failures(self.module,{'deletion'},self.pause,lost,lambda sql:sql,clock=lambda:self.now[0])
        self.manager=Manager()

    async def fail(self,error,identifier=1,task='representation'):
        return await self.manager._handle_processing_error(error,[SimpleNamespace(id=identifier,task_type=task)],'unit','learning')

    async def test_a_task_waits_through_an_outage_and_fails_only_after_several(self):
        for tries in range(1,TRIES):
            self.assertTrue(await self.fail(Answer(502)),'it goes back to the queue with no error')
            self.assertTrue(self.pause.active())
            self.assertEqual(self.attempts,{'unit':tries})
            self.now[0]=self.pause.until
        self.assertEqual(self.now[0],(2**(TRIES-1)-1)*60,'half an hour')
        self.assertEqual(self.log,[])
        self.assertFalse(await self.fail(Answer(502)))
        self.assertEqual(self.log,[('failed',1),('mark',{'id':1})],'Honcho records the failure, marked to run again by itself')

    async def test_a_wait_that_is_not_the_tasks_fault_never_fails_it(self):
        for _ in range(3*TRIES):
            self.assertTrue(await self.fail(Answer(403,'monthly_budget_exhausted')))
            self.now[0]=self.pause.until
        self.assertEqual((self.attempts,self.log),({},[]))

    async def test_an_account_out_of_credit_fails_no_task_and_is_asked_again_within_the_hour(self):
        waits=[]
        for _ in range(3*TRIES):
            self.assertTrue(await self.fail(Answer(402,'provider_out_of_credit')))
            waits.append(self.pause.until-self.now[0]);self.now[0]=self.pause.until
        self.assertEqual((waits[:3],max(waits)),([60,120,240],LONGEST))
        self.assertEqual((self.attempts,self.log),({},[]),'none is lost, and none waits for a Retry')

    async def test_learning_pays_for_no_thinking_while_embeddings_still_fail(self):
        met=[None];asked=[]
        async def embed(words):
            asked.append(words)
            if met[0]: raise met[0]
        async def learn(messages): asked.append(messages);return 'learned'
        module=SimpleNamespace(process_representation_tasks_batch=learn);bind_learning(module,embed,self.pause)
        self.assertEqual(await module.process_representation_tasks_batch(['m']),'learned')
        self.assertEqual(asked,[['m']],'nothing more is asked while all is well')
        # The first failure came after the thinking was paid, so it counts; those of the word before it do not.
        self.assertTrue(await self.fail(Answer(503,'embedding_route_cooling_down')))
        self.assertEqual(self.attempts,{'unit':1});asked.clear()
        for met[0] in 2*TRIES*[Answer(502),Answer(503,'embedding_route_cooling_down',Retry_After='90')]:
            self.now[0]=self.pause.until
            with self.assertRaises(NotReady) as caught: await module.process_representation_tasks_batch(['m'])
            self.assertTrue(await self.fail(caught.exception))
        self.assertEqual((self.attempts,self.log,asked),({'unit':1},[],4*TRIES*['ready']))
        met[0]=None;self.assertEqual(await module.process_representation_tasks_batch(['m']),'learned')
        self.assertEqual(asked[-2:],['ready',['m']])

    async def test_other_errors_stay_honchos_and_a_refusal_is_never_run_again(self):
        self.assertFalse(await self.fail(ValueError('no JSON'),1))
        self.assertFalse(await self.fail(Answer(403,'memory_preparation_refused'),2))
        self.assertFalse(await self.fail(Answer(502),3,task='deletion'),'a deletion asks no model')
        self.assertEqual([entry for entry in self.log if entry[0]!='failed'],[('mark',{'id':1}),('unmark',{'id':2}),('mark',{'id':3})],
                         'refused, it loses the mark of an earlier failure too')
        self.assertFalse(self.pause.active())
        for sql in (MARK_SQL,UNMARK_SQL): self.assertIn("task_type IN ('representation','summary')",sql)

    async def test_only_learning_that_works_ends_the_streak(self):
        await self.fail(Answer(502));self.now[0]=self.pause.until;await self.fail(Answer(502));self.now[0]=self.pause.until
        for identifier,task in enumerate(('deletion','dream','summary','scope_backfill'),4):
            await self.manager.mark_queue_items_as_processed([SimpleNamespace(id=identifier,task_type=task)],'unit')
        self.assertEqual(self.pause.streak,2,'none of these shows that the model answers')
        await self.manager.mark_queue_items_as_processed([SimpleNamespace(id=8,task_type='representation')],'unit')
        self.assertEqual((self.pause.streak,self.log),(0,[('done',number) for number in range(4,9)]))

    async def test_failed_learning_runs_again_in_small_groups_and_not_while_it_waits(self):
        await self.manager.get_and_claim_work_units()
        self.now[0]=AGAIN_EVERY
        await self.manager.get_and_claim_work_units();await self.manager.get_and_claim_work_units()
        self.assertEqual(self.log,[('claim',),('again',{'limit':AGAIN_LIMIT}),('claim',),('claim',)])
        self.now[0]*=2;self.pause.begin();self.log.clear()
        await self.manager.get_and_claim_work_units()
        self.assertEqual(self.log,[('claim',)])

    async def test_the_mark_never_reaches_honchos_payload_check(self):
        await self.module.process_item(SimpleNamespace(payload={'task_type':'summary',FAILED:{'times':1},SEEN:True}))
        self.assertEqual(self.log,[('process',{'task_type':'summary'})])

    async def test_nothing_that_asks_a_model_is_taken_while_it_waits(self):
        column=SimpleNamespace(in_=lambda kinds:('in',sorted(kinds)))
        module,other=SimpleNamespace(not_paused_clause=lambda tenant,task:None),SimpleNamespace(not_paused_clause=None)
        bind_claims((module,other),frozenset({'deletion','reconciler'}),self.pause,lambda:'nothing',lambda *parts:('and',*parts))
        self.assertIs(module.not_paused_clause,other.not_paused_clause)
        self.assertIsNone(module.not_paused_clause('tenant',column));self.assertIsNone(module.not_paused_clause('tenant','representation'))
        self.pause.begin()
        self.assertEqual(module.not_paused_clause('tenant',column),('in',['deletion','reconciler']))
        self.assertEqual(module.not_paused_clause('tenant','representation'),'nothing')
        self.assertIsNone(module.not_paused_clause('tenant','deletion'),'a removed message is still forgotten')

    async def test_a_summary_lost_to_an_outage_is_told_and_any_other_failure_stays_honchos(self):
        async def short(): raise self.met
        async def create(*args):
            try: await module.create_short_summary()
            except Exception: return 'nothing to save',True
        module=SimpleNamespace(create_short_summary=short,create_long_summary=short,_create_summary=create)
        bind_told(module,('create_short_summary','create_long_summary'),module,'_create_summary',lost)
        for self.met in (Answer(502),Answer(403,'monthly_thinking_limit_reached'),ConnectionError()):
            with self.assertRaises(type(self.met)): await module._create_summary()
        for self.met in (Answer(400),ValueError()): self.assertEqual(await module._create_summary(),('nothing to save',True))
        with self.assertRaises(ValueError): await module.create_short_summary()

    async def test_learning_that_could_not_be_saved_for_one_observer_in_an_outage_is_told(self):
        saved=[]
        class Manager:
            async def save_representation(self,observer):
                if observer in met: raise met[observer]
                saved.append(observer)
        async def learn(observers):
            for observer in observers:
                try: await Manager().save_representation(observer)
                except Exception: pass
            return 'learned'
        module=SimpleNamespace(process_representation_tasks_batch=learn)
        bind_told(Manager,('save_representation',),module,'process_representation_tasks_batch',lost)
        met={};self.assertEqual(await module.process_representation_tasks_batch(['ada','wall']),'learned')
        for met in ({'wall':Answer(502)},{'ada':ValueError(),'wall':Answer(403,'monthly_spend_limit_reached')}):
            with self.assertRaises(Answer): await module.process_representation_tasks_batch(['ada','wall'])
        met={'wall':ValueError()};self.assertEqual(await module.process_representation_tasks_batch(['ada','wall']),'learned')

    def test_the_count_of_tasks_that_run_again_is_the_workers_own(self):
        self.assertEqual(provenance.FAILED_AGAIN,f"task_type IN ('representation','summary') AND (payload->'{FAILED}'->>'times')::int<={len(RESTS)}")
        self.assertEqual(provenance.UNSEEN,f"NOT payload ? '{SEEN}'")
        for mark in (FAILED,SEEN): self.assertIn(f"- '{mark}'::text",__import__('inspect').getsource(provenance.retry_failed_learning),"the owner's Retry starts anew")
        self.assertIn(f"-'{SEEN}'::text",AGAIN_SQL,'a task that fails again counts again')


if __name__=='__main__': unittest.main()
