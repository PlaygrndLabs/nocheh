import asyncio
import base64
import hashlib
import hmac
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from .async_runs import CLOSED,identity
from .agent_turns import AgentTurns
from services.durable import canonical,digest,immutable_file
from .scopes import Scope,Scopes
from .key_fixture import keyed
from . import daily_session
from datetime import timezone
from .subscription import ProviderNotConfigured

SECRET='synthetic-service-token-123456789'
BOT='123456'
CITED='e'*64
LEADER='ab'*32
REPO=Path(__file__).resolve().parents[2]


def credential(chat,event,topic=None,secret=SECRET,kind=None):
    # Every pass is a one-time key (ADR-0305): its id, person, kind and agent.
    claims=keyed({'scope':chat,'event_id':event,'expires':time.time()*1000+600000,'audience':'nocheh-assistant',
                  **({'space':chat+'/topic/'+str(topic),'revision':1} if topic else {})},kind)
    body=base64.urlsafe_b64encode(canonical(claims)).decode().rstrip('=')
    signature=base64.urlsafe_b64encode(hmac.new(secret.encode(),body.encode(),hashlib.sha256).digest()).decode().rstrip('=')
    return 'turn.'+body+'.'+signature


def turn_body(update,chat='-20',text='synthetic question',topic=None,bot=BOT,secret=SECRET,**changes):
    # The Telegram run body storage sends today, without `asynchronous`.
    key=f'telegram:{bot}:update:{update}';event=digest(key)
    message={'message_id':update,'date':1700000000,'chat':{'id':int(chat),**({'type':'supergroup','is_forum':True} if topic else {'type':'group'})},
             'from':{'id':456,'is_bot':False,'first_name':'Participant'},'text':text,
             **({'message_thread_id':topic,'is_topic_message':True} if topic else {})}
    value={'channel':'telegram','event_id':event,'attempt':1,'source_key':key,'scope':chat,'payload':{'update_id':update,'message':message},
           'text':text,'transcripts':[],'files':[],'control_reply':None,'guard_mode':'on',
           'archive_credential':credential(chat,event,topic,secret,'follow_up' if changes.get('continuation') is not None else None),'prompts':{}}
    value.update(changes)
    return value


def observe(body):return {'channel':'telegram','event_id':body['event_id'],'attempt':body['attempt'],'observe_only':True}


def resolve(body,claims):
    chat=body['scope'];message=body['payload']['message'];topic=message.get('message_thread_id')
    return Scope(chat,str(message['from']['id']),False,Scopes.profile(chat),chat if topic is None else chat+'/topic/'+str(topic))


class AgentTurnTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory();self.addCleanup(folder.cleanup);self.root=Path(folder.name)
        environment=patch.dict(os.environ,{'AGENT_KEY':SECRET,'HERMES_HOME':os.environ.get('HERMES_HOME') or str(self.root/'home')})
        environment.start();self.addCleanup(environment.stop)
        self.folder=self.root/'spool'/'agent-turns';self.calls=[]

    def agent(self,turn,capacity=3,resolve=resolve,credentials=lambda:'synthetic-credentials',opened=True):
        agent=AgentTurns(self.root,self.root/'spool',SimpleNamespace(enabled=True,resolve=resolve),'synthetic-model',credentials,turn=turn,capacity=capacity)
        if opened:agent.open();self.addCleanup(agent.stop)
        return agent

    def replying(self,text='Synthetic answer',session='nocheh-synthetic',**extra):
        async def turn(root,scope,body,model,credentials,cancelled=None,step=None):
            self.calls.append((scope,body['attempt'],model,credentials))
            return {'state':'done','text':text,'session_id':session,**extra}
        return turn

    def wait(self,agent,body):
        for _ in range(500):
            state=agent.resume(observe(body))
            if state['state'] in CLOSED:return state
            time.sleep(.01)
        self.fail('turn did not close')

    def until(self,condition):
        for _ in range(500):
            if condition():return
            time.sleep(.005)
        self.fail('condition not reached')

    def content_free(self,*phrases,kept=('.request','.outcome')):
        # Only the request and the outcome may hold content.
        for path in self.folder.iterdir():
            if path.suffix in kept:continue
            for phrase in phrases:self.assertNotIn(phrase,path.read_text(),path.name)

    def test_the_reply_comes_back_with_citations_rendered_and_only_its_outcome_holds_it(self):
        text=f'Synthetic answer 【nocheh:event:{CITED}】 from nocheh:event:{CITED}.'
        agent=self.agent(self.replying(text,timings={'conversation':{'ms':40,'calls':1},'private phrase':{'ms':1,'calls':1}}))
        # Nocheh decides group addressing before it starts a turn.
        body=turn_body(41,group_addressing={'direct':False,'handles':[]})
        self.assertIn(agent.start(body)['state'],('queued','running','done'))
        result=self.wait(agent,body)
        self.assertEqual(result['reply'],{'text':'Synthetic answer from the Archive.','session_id':'nocheh-synthetic'})
        self.assertEqual(result['timings'],{'conversation':{'ms':40,'calls':1}})
        self.assertEqual(set(result['window']),{'queued','assistant','finished'})
        scope,attempt,model,credentials=self.calls[0]
        self.assertEqual((scope.chat_id,scope.space,attempt,model,credentials),('-20','-20',1,'synthetic-model','synthetic-credentials'))
        run=result['run_id'];outcome=self.folder/(run+'.outcome')
        self.assertEqual(outcome.stat().st_mode&0o777,0o600)
        self.assertEqual(json.loads(outcome.read_bytes())['reply']['text'],'Synthetic answer from the Archive.')
        self.assertNotIn('reply',json.loads((self.folder/(run+'.result')).read_bytes()))
        self.content_free('Synthetic answer','the Archive','nocheh:event','private')
        self.assertEqual(agent.start({**body,'archive_credential':credential('-20',body['event_id'])}),result,'a repeated start answers from the receipt')
        self.assertEqual(agent.cancel(body),result,'a closed turn keeps its reply')
        events=agent.events({**observe(body),'after':0})['events']
        self.assertEqual([(event['state'],event['stage']) for event in events],[('queued','admission'),('running','assistant'),('done','delivery')])
        self.assertEqual(len(self.calls),1)

    def test_a_running_turn_says_its_latest_step_and_a_closed_one_does_not(self):
        # ADR-0343: the kind of tool the turn started last, for the chat's live preview; held in memory while it runs.
        go=threading.Event()
        async def turn(root,scope,body,model,credentials,cancelled=None,step=None):
            step('messages');step('web')
            await asyncio.to_thread(go.wait,5)
            return {'state':'done','text':'Synthetic answer','session_id':'nocheh-synthetic'}
        agent=self.agent(turn);body=turn_body(41);agent.start(body)
        self.until(lambda:agent.resume(observe(body)).get('step')=='web')
        self.assertEqual(agent.resume(observe(body))['state'],'running')
        go.set();done=self.wait(agent,body)
        self.assertNotIn('step',done);self.assertEqual(agent.steps,{})
        self.content_free('web','messages')

    def test_silence_closes_suppressed_without_a_reply(self):
        for update,text in ((41,''),(42,f' 【nocheh:event:{CITED}】'),(43,'  \n')):
            with self.subTest(text=text):
                agent=self.agent(self.replying(text));body=turn_body(update);agent.start(body)
                state=self.wait(agent,body)
                self.assertEqual((state['state'],state.get('error_code')),('suppressed','intentional_silence'));self.assertNotIn('reply',state)

    def test_a_restart_answers_from_the_outcome_without_running_the_turn_again(self):
        agent=self.agent(self.replying());body=turn_body(41);agent.start(body);done=self.wait(agent,body)
        # The process stopped after the outcome was kept, before the receipt closed the run.
        (self.folder/(done['run_id']+'.result')).unlink();agent.stop();self.calls.clear()
        restarted=self.agent(self.replying())
        observed=restarted.resume(observe(body))
        self.assertEqual((observed['state'],observed['reply']),('done',done['reply']))
        self.assertEqual(restarted.start(body)['reply'],done['reply'])
        # Without an outcome the effect is unknown: the run closes uncertain and never runs again.
        other=turn_body(42);run=identity(other)
        immutable_file(self.folder,run+'.request',canonical(other));immutable_file(self.folder,run+'.started',canonical({'run_id':run}))
        state=restarted.resume(observe(other))
        self.assertEqual((state['state'],state.get('error_code')),('ambiguous','runtime_execution_interrupted'));self.assertNotIn('reply',state)
        self.assertEqual(restarted.start(other)['state'],'ambiguous')
        self.assertEqual(self.calls,[])

    def test_observation_never_starts_a_turn(self):
        agent=self.agent(self.replying());body=turn_body(41)
        self.assertEqual(agent.resume(observe(body))['state'],'not_found')
        self.assertEqual(list(self.folder.iterdir()),[])
        # The request is kept, but the process stops before its worker starts.
        with patch('threading.Thread.start'):self.assertEqual(agent.start(body)['state'],'running')
        agent.runs.active.clear()
        closed=self.agent(self.replying(),opened=False)
        self.assertEqual(closed.resume(observe(body))['state'],'queued','observation needs no running loop')
        with self.assertRaisesRegex(RuntimeError,'agent_not_ready'):closed.resume({**observe(body),'observe_only':False})
        with self.assertRaisesRegex(RuntimeError,'agent_not_ready'):closed.start(body)
        restarted=self.agent(self.replying())
        self.assertEqual(restarted.resume(observe(body))['state'],'queued')
        time.sleep(.05);self.assertEqual(self.calls,[],'observation cannot launch a queued turn')
        resumed={key:value for key,value in observe(body).items() if key!='observe_only'}
        # The request on disk holds no pass (ADR-0305): a resume that would launch brings a fresh one, or launches nothing.
        self.assertNotIn('archive_credential',json.loads((self.folder/(identity(body)+'.request')).read_bytes()))
        with self.assertRaisesRegex(ValueError,'archive_credential_required'):restarted.resume(resumed)
        time.sleep(.05);self.assertEqual(self.calls,[],'a resume without a fresh pass launches nothing')
        self.assertIn(restarted.resume({**resumed,'archive_credential':credential('-20',body['event_id'])})['state'],('running','done'))
        self.assertEqual(self.wait(restarted,body)['reply']['text'],'Synthetic answer');self.assertEqual(len(self.calls),1)

    def test_cancel_stops_a_running_turn_withdraws_a_late_answer_and_skips_a_queued_one(self):
        entered=threading.Event();answer=['cancelled']
        async def turn(root,scope,body,model,credentials,cancelled=None,step=None):
            entered.set()
            while not cancelled.is_set():await asyncio.sleep(.005)
            return {'state':answer[0],'text':'Withdrawn synthetic answer','session_id':'nocheh-synthetic'}
        agent=self.agent(turn)
        for update,result in ((41,'cancelled'),(42,'done')):
            with self.subTest(result=result):
                entered.clear();answer[0]=result;body=turn_body(update);agent.start(body);self.assertTrue(entered.wait(2))
                self.assertTrue(agent.cancel(body)['cancel_requested'])
                state=self.wait(agent,body)
                self.assertEqual(state['state'],'cancelled');self.assertNotIn('reply',state)
                self.assertEqual(agent.cancel(body)['state'],'cancelled')
        self.content_free('Withdrawn',kept=('.request',))
        gate=threading.Event();started=[]
        async def ordered(root,scope,body,model,credentials,cancelled=None,step=None):
            started.append(body['text'])
            while body['text']=='first' and not gate.is_set():await asyncio.sleep(.005)
            return {'state':'done','text':'Reply to '+body['text'],'session_id':'nocheh-synthetic'}
        agent=self.agent(ordered);first=turn_body(51,text='first');second=turn_body(52,text='second')
        agent.start(first);self.until(lambda:started==['first'])
        agent.start(second);self.assertTrue(agent.cancel(second)['cancel_requested'])
        gate.set()
        self.assertEqual(self.wait(agent,first)['reply']['text'],'Reply to first')
        self.assertEqual(self.wait(agent,second)['state'],'cancelled')
        self.assertEqual(started,['first'],'a turn cancelled in its lane never runs')

    def test_a_shutdown_is_not_a_cancel(self):
        # Nocheh never retries a cancelled turn, so a stop leaves unfinished turns to the restart.
        gate=threading.Event();started=[]
        async def turn(root,scope,body,model,credentials,cancelled=None,step=None):
            started.append(body['text'])
            while not cancelled.is_set() and not (body['text']=='quick' and gate.is_set()):await asyncio.sleep(.005)
            return {'state':'cancelled' if cancelled.is_set() else 'done','text':'Reply to '+body['text'],'session_id':'nocheh-synthetic'}
        agent=self.agent(turn)
        slow,later,quick=turn_body(1,'-20','slow'),turn_body(2,'-20','later'),turn_body(3,'-30','quick')
        for body in (slow,later,quick):agent.start(body)
        self.until(lambda:sorted(started)==['quick','slow'])
        timer=threading.Timer(.1,gate.set);timer.start();self.addCleanup(timer.cancel)
        agent.stop(wait=.5)
        self.assertEqual(agent.resume(observe(quick))['reply']['text'],'Reply to quick','a turn that ends before the deadline keeps its reply')
        for body in (slow,later):self.assertFalse((self.folder/(identity(body)+'.result')).exists())
        restarted=self.agent(turn)
        for body in (slow,later):
            with self.subTest(text=body['text']):
                state=restarted.resume(observe(body))
                self.assertEqual((state['state'],state.get('error_code')),('ambiguous','runtime_execution_interrupted'))
                self.assertFalse((self.folder/(state['run_id']+'.outcome')).exists())
        # A journal that ran the assistant and never reached delivery is one Nocheh reopens.
        events=restarted.events({**observe(slow),'after':0})['events']
        self.assertEqual([(event['state'],event['stage']) for event in events],[('queued','admission'),('running','assistant'),('ambiguous','assistant')])
        self.assertEqual(sorted(started),['quick','slow'],'the restart runs nothing again')

    def test_one_conversation_keeps_its_order_and_capacity_bounds_the_rest(self):
        names=('slow','later','other','topic','held','third');gates={name:threading.Event() for name in names};started=[]
        async def turn(root,scope,body,model,credentials,cancelled=None,step=None):
            text=body['text'];started.append(text)
            while not gates[text].is_set():await asyncio.sleep(.005)
            return {'state':'done','text':'Reply to '+text,'session_id':'nocheh-'+text}
        agent=self.agent(turn,capacity=2)
        slow,later,other=turn_body(1,'-20','slow'),turn_body(2,'-20','later'),turn_body(3,'-30','other')
        topic,held,third=turn_body(6,'-20','topic',topic=7),turn_body(4,'-30','held'),turn_body(5,'-40','third')
        agent.start(slow);self.until(lambda:'slow' in started)
        agent.start(later)
        gates['other'].set();agent.start(other)
        self.assertEqual(self.wait(agent,other)['reply']['text'],'Reply to other','another chat does not wait for a running turn')
        gates['topic'].set();agent.start(topic)
        # A topic shares its group's one profile, which runs one turn at a time, so it waits in the group's lane, where it
        # holds no reply slot: another chat's turn still starts beside the running one (ADR-0330).
        agent.start(held);self.until(lambda:'held' in started)
        self.assertNotIn('topic',started,"a topic waits for its group's running turn")
        agent.start(third);time.sleep(.05)
        self.assertNotIn('later',started,'the same chat keeps its order')
        self.assertNotIn('third',started,'a third chat waits for a free slot before its turn starts')
        gates['held'].set();self.assertEqual(self.wait(agent,held)['state'],'done')
        gates['third'].set();self.assertEqual(self.wait(agent,third)['state'],'done')
        self.assertNotIn('later',started,'a free slot does not reorder one chat')
        gates['later'].set();gates['slow'].set()
        self.assertEqual(self.wait(agent,slow)['reply']['text'],'Reply to slow')
        self.assertEqual(self.wait(agent,later)['reply']['text'],'Reply to later')
        self.assertEqual(self.wait(agent,topic)['reply']['text'],'Reply to topic')
        self.assertLess(started.index('slow'),started.index('later'))
        self.assertLess(started.index('later'),started.index('topic'),'the group and its topics keep their arrival order')
        self.assertEqual(sorted(started),sorted(names),'every turn ran exactly once')
        self.assertEqual(agent.lanes,{},'idle chats leave no lane behind')

    def recording(self,started):
        async def turn(root,scope,body,model,credentials,cancelled=None,step=None):
            started.append(body['text'])
            return {'state':'done','text':'Reply to '+body['text'],'session_id':'nocheh-synthetic'}
        return turn

    def test_a_later_turn_waits_for_an_earlier_turns_scope_read(self):
        # The first turn's scope read is slow and the second's quick: the second still joins its chat's lane second.
        gate=threading.Event();started=[]
        def slow(body,claims):
            if body['text']=='first':gate.wait(5)
            return resolve(body,claims)
        agent=self.agent(self.recording(started),resolve=slow)
        first,second,other=turn_body(1,'-20','first'),turn_body(2,'-20','second'),turn_body(3,'-30','other')
        agent.start(first);agent.start(second);agent.start(other)
        self.assertEqual(self.wait(agent,other)['state'],'done','another chat does not wait for a slow scope read')
        self.assertEqual(started,['other'],'the second turn waits for the first one to join its lane')
        gate.set()
        for body in (first,second):self.assertEqual(self.wait(agent,body)['state'],'done')
        self.assertEqual(started,['other','first','second'])
        self.assertEqual((agent.lanes,agent.order.lines),({},{}),'idle chats leave no lane or place behind')

    def test_a_later_turn_waits_for_an_earlier_turns_worker_to_start(self):
        # The first turn's worker thread starts late: the second's, already running, still waits for it.
        started,held=[],[];original=threading.Thread.start
        def start(thread):
            if thread.name.startswith('nocheh-runtime-') and not held:held.append(thread)
            else:original(thread)
        agent=self.agent(self.recording(started))
        first,second=turn_body(1,'-20','first'),turn_body(2,'-20','second')
        with patch.object(threading.Thread,'start',start):agent.start(first);agent.start(second)
        time.sleep(.05)
        self.assertEqual(started,[],'the second turn waits for the first one to join its lane')
        original(held[0])
        for body in (first,second):self.assertEqual(self.wait(agent,body)['state'],'done')
        self.assertEqual(started,['first','second'])

    def test_many_turns_in_a_few_chats_each_keep_their_arrival_order(self):
        # Scope reads that finish in the reverse of arrival order, across chats and topics, reorder no conversation.
        started=[]
        def shuffled(body,claims):
            time.sleep((3-body['payload']['update_id']%4)*.004)
            return resolve(body,claims)
        agent=self.agent(self.recording(started),capacity=2,resolve=shuffled)
        places=(('-20',None),('-30',None),('-20',7))
        bodies=[turn_body(update,places[update%3][0],f'{update%3}:{update:02}',topic=places[update%3][1]) for update in range(1,31)]
        for body in bodies:agent.start(body)
        for body in bodies:self.assertEqual(self.wait(agent,body)['state'],'done')
        for place in ('0','1','2'):
            with self.subTest(place=place):
                ran=[text for text in started if text.startswith(place+':')]
                self.assertEqual(ran,sorted(ran));self.assertEqual(len(ran),10)
        self.assertEqual(agent.lanes,{},'idle chats leave no lane behind')

    def test_a_turn_that_ends_before_its_lanes_holds_no_one_up(self):
        # Each ends before its turn joins a lane; another chat's turn started after it still runs, and so does a retry.
        from . import async_runs
        written=async_runs.immutable_file
        def failing(*suffixes):
            left=list(suffixes)
            def write(directory,name,value):
                for suffix in left:
                    if name.endswith(suffix):left.remove(suffix);raise OSError('synthetic disk error')
                return written(directory,name,value)
            return write
        def refusing(body,claims):
            if body['text']=='refused':raise ValueError('archive_capability_scope_mismatch')
            if body['text']=='unserved':return None
            return resolve(body,claims)
        started=[];agent=self.agent(self.recording(started),resolve=refusing)
        cases=(('refused',(),'ambiguous'),('unserved',(),'suppressed'),('unstarted',('.started',),'ambiguous'),
               ('unrecorded',('.started','.result'),None))
        for update,(text,suffixes,state) in enumerate(cases,1):
            with self.subTest(text=text):
                body,other=turn_body(update,'-20',text),turn_body(100+update,'-30','other '+text)
                with patch.object(async_runs,'immutable_file',failing(*suffixes)),patch.object(threading,'excepthook',lambda _:None):
                    agent.start(body);self.until(lambda:identity(body) not in agent.runs.active)
                    for thread in threading.enumerate():
                        if thread.name=='nocheh-runtime-'+identity(body)[:12]:thread.join(2)
                agent.start(other);self.assertEqual(self.wait(agent,other)['state'],'done')
                if state:self.assertEqual(agent.start(body)['state'],state)
                else:
                    # Its run never closed, so a retry launches it again in a new place.
                    agent.start(body);state=self.wait(agent,body);self.assertEqual(state["state"],"done",state)
                    self.assertIn(text,started)
        self.assertEqual(agent.lanes,{},'idle chats leave no lane behind')

    def test_a_turn_runs_only_with_a_one_time_key_of_its_own_kind(self):
        # ADR-0305: a message's turn takes a turn key, a follow-up a follow_up key, for this agent; nothing else runs.
        agent=self.agent(self.replying());attempt='c1-'+LEADER[:40]
        for update,changes,kind,extra in ((51,{},'follow_up',{}),(52,{'attempt':attempt,'continuation':LEADER},'turn',{}),(53,{},'turn',{'agent':'another-agent'}),
                                          (54,{},'turn',{'jti':None}),(55,{},'turn',{'person':None}),(56,{},'turn',{})):
            body=turn_body(update,**changes)
            claims=keyed({'scope':'-20','event_id':body['event_id'],'expires':time.time()*1000+600000,'audience':'nocheh-assistant'},kind,**extra)
            body['archive_credential']='turn.'+base64.urlsafe_b64encode(canonical(claims)).decode().rstrip('=')+'.unchecked'
            agent.start(body)
            with self.subTest(update=update):self.assertEqual(self.wait(agent,body)['state'],'done' if update==56 else 'ambiguous')
        self.assertEqual(len(self.calls),1,'only the turn with its own key ran')

    def test_a_continuation_attempt_is_its_own_run(self):
        agent=self.agent(self.replying());attempt='c1-'+LEADER[:40]
        follow=turn_body(41,attempt=attempt,continuation=LEADER);agent.start(follow)
        self.assertEqual(self.wait(agent,follow)['reply']['text'],'Synthetic answer')
        message=turn_body(41)
        self.assertEqual(agent.resume(observe(message))['state'],'not_found','the message turn is another run')
        agent.start(message);self.assertEqual(self.wait(agent,message)['state'],'done')
        self.assertEqual([call[1] for call in self.calls],[attempt,1])
        files=sorted(self.folder.iterdir())
        for body in (turn_body(41,attempt='c1-'+'f'*40,continuation=LEADER),turn_body(41,attempt=1,continuation=LEADER),
                     turn_body(41,attempt='c0-'+LEADER[:40],continuation=LEADER),turn_body(41,attempt='c2-'+LEADER[:40],continuation=LEADER,control_reply='Fixed'),
                     turn_body(41,attempt=attempt)):
            with self.subTest(attempt=body['attempt']),self.assertRaises(ValueError):agent.start(body)
        self.assertEqual(sorted(self.folder.iterdir()),files,'a refused continuation writes nothing')

    def test_a_malformed_turn_is_refused_before_anything_is_written(self):
        agent=self.agent(self.replying());other='telegram:654321:update:41'
        for body in (turn_body(41,control_reply='Fixed reply'),turn_body(41,channel='browser'),turn_body(41,channel='scheduler'),
                     turn_body(41,source_key=f'telegram:{BOT}:update:42'),
                     turn_body(41,source_key=f'telegram:{BOT}:update:42',event_id=digest(f'telegram:{BOT}:update:42')),
                     turn_body(41,source_key=f'telegram:{BOT}:update:041',event_id=digest(f'telegram:{BOT}:update:041')),
                     turn_body(41,payload={'update_id':'41','message':{}}),turn_body(41,attempt=True),turn_body(41,attempt='1'),turn_body(41,event_id='A'*64)):
            with self.subTest(body={key:body[key] for key in ('channel','attempt','source_key','control_reply')}),self.assertRaises(ValueError):agent.start(body)
        for route in (agent.resume,agent.cancel,agent.events):
            with self.subTest(route=route.__name__),self.assertRaisesRegex(ValueError,'runtime_channel_unavailable'):route({**observe(turn_body(41)),'channel':'browser'})
        self.assertEqual(list(self.folder.iterdir()),[]);self.assertEqual(self.calls,[])
        # No bot id is compared: the source key's shape and digest, and the signed pass, bind the turn.
        body=turn_body(41,bot='654321');self.assertEqual(other,body['source_key']);agent.start(body)
        self.assertEqual(self.wait(agent,body)['state'],'done')

    def test_failures_keep_the_gateways_bounded_codes(self):
        names=['web_search','private name!',7]+['tool_'+str(n) for n in range(20)]
        cases=[({'state':'failed','error_code':'assistant_runtime_unavailable','error_type':'TimeoutError','error_stage':'collect','text':'private answer'},
                {'state':'failed','error_code':'assistant_runtime_unavailable','error_type':'TimeoutError','error_stage':'collect'}),
               ({'state':'failed','error_code':'assistant_runtime_unavailable','error_type':'private text here','text':''},
                {'state':'failed','error_code':'assistant_runtime_unavailable'}),
               ({'state':'failed','error_code':'unexpected_profile_tool','unexpected_tool_names':names},
                {'state':'failed','error_code':'unexpected_profile_tool','unexpected_tool_names':['web_search']+['tool_'+str(n) for n in range(13)]}),
               ({'state':'failed'},{'state':'failed','error_code':'model_unavailable'}),
               ({'state':'failed','error_code':'space_policy_changed'},{'state':'failed','error_code':'space_policy_changed'}),
               (RuntimeError('private provider response'),{'state':'failed','error_code':'assistant_runtime_unavailable','error_type':'RuntimeError','error_stage':'turn'})]
        async def turn(root,scope,body,model,credentials,cancelled=None,step=None):
            value=cases[int(body['text'])][0]
            if isinstance(value,Exception):raise value
            return value
        agent=self.agent(turn)
        for index,(_,expected) in enumerate(cases):
            with self.subTest(expected=expected):
                body=turn_body(60+index,text=str(index));agent.start(body);state=self.wait(agent,body)
                self.assertEqual({key:value for key,value in state.items() if key not in ('run_id','timings','window')},expected)
        def unconfigured():raise ProviderNotConfigured()
        agent=self.agent(self.replying(),credentials=unconfigured);body=turn_body(70);agent.start(body)
        self.assertEqual({key:value for key,value in self.wait(agent,body).items() if key!='run_id'},{'state':'failed','error_code':'provider_not_configured'})
        silent=self.agent(self.replying(),resolve=lambda body,claims:None);body=turn_body(71);silent.start(body)
        self.assertEqual({key:value for key,value in self.wait(silent,body).items() if key!='run_id'},{'state':'suppressed'})
        # A pass whose claims bind another turn (here another event's) is refused before the turn starts.
        mismatched=turn_body(72);mismatched['archive_credential']=credential('-20','f'*64)
        agent.start(mismatched);state=self.wait(agent,mismatched)
        self.assertEqual((state['state'],state.get('error_code')),('ambiguous','runtime_execution_interrupted'),'a refused pass never reaches the turn')
        self.assertFalse((self.folder/(state['run_id']+'.outcome')).exists())
        self.assertEqual(self.calls,[])
        self.content_free('private',kept=('.request',))

    def test_messages_sent_while_the_agent_works_wait_and_each_get_their_own_reply(self):
        # As Hermes's own queue mode (ADR-0321): nothing joins a running turn; each message runs after it, in order.
        gate=threading.Event()
        async def turn(root,scope,body,model,credentials,cancelled=None,step=None):
            self.calls.append(body['text'])
            while not gate.is_set():await asyncio.sleep(.005)
            return {'state':'done','text':'Reply to '+body['text'],'session_id':'nocheh-synthetic'}
        agent=self.agent(turn)
        first,second,third=turn_body(1,'-20','first'),turn_body(2,'-20','second'),turn_body(3,'-20','third')
        agent.start(first);self.until(lambda:self.calls==['first'])
        agent.start(second);agent.start(third);time.sleep(.05)
        self.assertEqual(self.calls,['first'],'the later ones wait for the running turn')
        gate.set()
        for body in (first,second,third):self.assertEqual(self.wait(agent,body)['reply']['text'],'Reply to '+body['text'])
        self.assertEqual(self.calls,['first','second','third'])
        self.assertEqual(agent.lanes,{},'nothing is left behind')

    def test_a_pass_is_read_by_its_claims_not_its_signature(self):
        # Hermes does not check the signature: Nocheh's own services check the signature on every call the pass makes. A pass
        # signed with another key but carrying this turn's claims runs; one for another chat does not.
        agent=self.agent(self.replying())
        body=turn_body(74,secret='another-synthetic-secret-123456');agent.start(body)
        self.assertEqual(self.wait(agent,body)['reply']['text'],'Synthetic answer')
        self.assertEqual(len(self.calls),1)
        other=turn_body(75);other['archive_credential']=credential('-30',other['event_id']);agent.start(other)
        self.assertEqual(self.wait(agent,other)['state'],'ambiguous');self.assertEqual(len(self.calls),1)

    def test_a_private_answer_runs_as_the_owners_private_chat_never_as_the_owner(self):
        def signed(event,**extra):
            claims={'scope':'123','space':'123','event_id':event,'expires':time.time()*1000+600000,'audience':'nocheh-assistant',
                    'generation':'11111111-1111-1111-1111-111111111111','guard_epoch':5,'revision':1,**extra}
            data=base64.urlsafe_b64encode(canonical(keyed(claims))).decode().rstrip('=')
            return 'turn.'+data+'.'+base64.urlsafe_b64encode(hmac.new(SECRET.encode(),data.encode(),hashlib.sha256).digest()).decode().rstrip('=')
        owner=lambda body,claims:Scope(body['scope'],'123',True,Scopes.profile(body['scope']),body['scope'])
        agent=self.agent(self.replying(),resolve=owner)
        framed={'frame':'[Private answer] Asked in a Telegram group.','question_event':'c'*64}
        body=turn_body(80,chat='123',private_answer=framed);body['archive_credential']=signed(body['event_id'],answer='a'*32)
        agent.start(body);self.assertEqual(self.wait(agent,body)['state'],'done')
        scope=self.calls[0][0]
        self.assertEqual((scope.chat_id,scope.space,scope.owner,scope.answer),('123','123',False,'a'*32))
        # The pass and the framed question come together, or nothing runs.
        for update,changes,extra in ((81,{},{'answer':'a'*32}),(82,{'private_answer':framed},{'scope':None})):
            body=turn_body(update,chat='123',**changes);body['archive_credential']=signed(body['event_id'],**extra)
            agent.start(body);state=self.wait(agent,body)
            self.assertNotEqual(state['state'],'done',update)
        self.assertEqual(len(self.calls),1)

    def test_an_ask_about_a_member_runs_as_the_owners_private_chat_never_as_the_owner(self):
        # Step 4b: the ask's pass names it, reads as the owner's private chat and never as the owner, under its own attempt.
        def signed(event,**extra):
            claims={'scope':'123','space':'123','event_id':event,'expires':time.time()*1000+600000,'audience':'nocheh-assistant',
                    'generation':'11111111-1111-1111-1111-111111111111','guard_epoch':5,'revision':1,**extra}
            data=base64.urlsafe_b64encode(canonical(keyed(claims))).decode().rstrip('=')
            return 'turn.'+data+'.'+base64.urlsafe_b64encode(hmac.new(SECRET.encode(),data.encode(),hashlib.sha256).digest()).decode().rstrip('=')
        owner=lambda body,claims:Scope(body['scope'],'123',True,Scopes.profile(body['scope']),body['scope'])
        agent=self.agent(self.replying(),resolve=owner);ask='d'*32
        asked={'ask':ask,'member':'"Synthetic Member"'}
        body=turn_body(90,chat='123',attempt='m1-'+ask,member_read=asked);body['archive_credential']=signed(body['event_id'],member_read=ask)
        agent.start(body);self.assertEqual(self.wait(agent,body)['state'],'done')
        scope=self.calls[0][0]
        self.assertEqual((scope.chat_id,scope.space,scope.owner,scope.member_read,scope.answer),('123','123',False,ask,''))
        # The pass and its ask come together, for the same ask, or nothing runs.
        for update,changes,extra in ((91,{'attempt':'m1-'+ask},{'member_read':ask}),(92,{'attempt':'m1-'+ask,'member_read':asked},{}),
                                     (93,{'attempt':'m1-'+ask,'member_read':asked},{'member_read':'e'*32})):
            body=turn_body(update,chat='123',**changes);body['archive_credential']=signed(body['event_id'],**extra)
            try:agent.start(body)
            except ValueError:continue
            self.assertNotEqual(self.wait(agent,body)['state'],'done',update)
        # Its attempt names its ask: a plain attempt, another ask's or a continuation's is refused before anything runs.
        for attempt in (1,'m1-'+'e'*32,'c1-'+'e'*40):
            body=turn_body(94,chat='123',attempt=attempt,member_read=asked);body['archive_credential']=signed(body['event_id'],member_read=ask)
            with self.subTest(attempt=attempt),self.assertRaisesRegex(ValueError,'invalid_member_read'):agent.start(body)
        self.assertEqual(len(self.calls),1)

    def test_the_real_native_turn_returns_its_reply(self):
        from .assistant_gateway import native_turn
        child={'state':'done','text':f'Synthetic native answer 【nocheh:event:{CITED}】','session_id':'nocheh-native-session','timings':{'total':{'ms':9,'calls':1}}}
        def prepare(root,scope,model):
            profile=Path(root)/'profiles'/scope.profile;profile.mkdir(parents=True,exist_ok=True)
            return profile
        with patch('services.hermes.assistant_gateway.prepare_profile',side_effect=prepare),\
             patch('services.hermes.turn_process._run_process',new_callable=AsyncMock,return_value=child) as run,\
             patch('services.hermes.assistant_gateway.check_delivery_policy',return_value=True),\
             patch('services.hermes.assistant_gateway.title_session') as title:
            agent=self.agent(native_turn);body=turn_body(41);agent.start(body);state=self.wait(agent,body)
        self.assertEqual(state['reply'],{'text':'Synthetic native answer','session_id':'nocheh-native-session'})
        self.assertEqual(state['timings'],{'total':{'ms':9,'calls':1}})
        logical=digest('-20:main');profile=self.root/'profiles'/Scopes.profile('-20')
        self.assertEqual(run.await_args.args[5],'nocheh-'+logical)
        saved=json.loads((profile/('active-'+logical+'.json')).read_text())
        self.assertEqual((saved['session_id'],saved['day']),('nocheh-native-session',daily_session.day_of(saved['last_active'],timezone.utc)))
        title.assert_called_once()

    def test_a_group_and_its_topic_share_one_profile_and_keep_their_own_sessions(self):
        # One profile per group (ADR-0330): its main chat and each topic run there, each in its own daily session.
        from .assistant_gateway import native_turn
        def signed(event,topic=None):
            claims={'scope':'-20','event_id':event,'expires':time.time()*1000+600000,'audience':'nocheh-assistant',
                    'generation':'11111111-1111-1111-1111-111111111111','guard_epoch':5,'revision':1,
                    **({'space':'-20/topic/'+str(topic)} if topic else {})}
            data=base64.urlsafe_b64encode(canonical(keyed(claims))).decode().rstrip('=')
            return 'turn.'+data+'.'+base64.urlsafe_b64encode(hmac.new(SECRET.encode(),data.encode(),hashlib.sha256).digest()).decode().rstrip('=')
        def prepare(root,scope,model):
            profile=Path(root)/'profiles'/scope.profile;profile.mkdir(parents=True,exist_ok=True)
            return profile
        async def run(profile,scope,body,model,credentials,session_id,*rest,**options):
            return {'state':'done','text':'Synthetic answer','session_id':session_id,'timings':{}}
        with patch('services.hermes.assistant_gateway.prepare_profile',side_effect=prepare),\
             patch('services.hermes.turn_process._run_process',side_effect=run) as process,\
             patch('services.hermes.assistant_gateway.check_delivery_policy',return_value=True),\
             patch('services.hermes.retired_history.withhold_retired'),\
             patch('services.hermes.assistant_gateway.title_session'):
            agent=self.agent(native_turn)
            for update,topic in ((44,None),(45,7)):
                body=turn_body(update,topic=topic);body['archive_credential']=signed(body['event_id'],topic)
                agent.start(body);state=self.wait(agent,body);self.assertEqual(state["state"],"done",state)
        main,topic=[call.args[0] for call in process.await_args_list]
        self.assertEqual(main,topic,"the topic runs in its group's profile")
        self.assertEqual([call.args[1].space for call in process.await_args_list],['-20','-20/topic/7'])
        self.assertEqual([call.args[5] for call in process.await_args_list],['nocheh-'+digest('-20:main'),'nocheh-'+digest('-20:7')])
        self.assertEqual(sorted(path.name for path in main.glob('active-*.json')),
                         sorted('active-'+digest('-20:'+thread)+'.json' for thread in ('main','7')))

    def test_a_new_day_moves_the_chat_to_a_new_session_that_starts_from_the_last(self):
        from .assistant_gateway import native_turn
        logical=digest('-20:main');profile=self.root/'profiles'/Scopes.profile('-20');profile.mkdir(parents=True)
        cursor=profile/('active-'+logical+'.json')
        cursor.write_text(json.dumps({'session_id':'nocheh-yesterday','day':'2000-01-01','last_active':946684800}))
        child={'state':'done','text':'Synthetic native answer','session_id':'','timings':{}}
        async def run(profile,scope,body,model,credentials,session_id,*rest):return {**child,'session_id':session_id}
        with patch('services.hermes.assistant_gateway.prepare_profile',return_value=profile),\
             patch('services.hermes.turn_process._run_process',side_effect=run) as process,\
             patch('services.hermes.assistant_gateway.check_delivery_policy',return_value=True),\
             patch('services.hermes.assistant_gateway.title_session'),\
             patch('services.hermes.daily_session.start') as start,\
             patch('services.hermes.retired_history.withhold_retired'),\
             patch('services.hermes.profile_config.preferences',return_value={'nocheh.carry_messages':20}):
            agent=self.agent(native_turn);body=turn_body(42,day_zone='Asia/Tokyo');agent.start(body);self.wait(agent,body)
            # A follow-up after an approval stays in the session that asked, whatever the day.
            cursor.write_text(json.dumps({'session_id':'nocheh-yesterday','day':'2000-01-01','last_active':946684800}))
            body=turn_body(43,attempt='c1-'+'e'*40,continuation='e'*64);agent.start(body);self.wait(agent,body)
        today=daily_session.day_of(time.time(),daily_session.zone('Asia/Tokyo'))
        fresh='nocheh-'+logical+'-'+today.replace('-','')
        self.assertEqual(process.await_args_list[0].args[5],fresh)
        self.assertEqual(start.call_args.args[1:4],(fresh,'nocheh-yesterday',20))
        self.assertEqual(process.await_args_list[1].args[5],'nocheh-yesterday')
        self.assertEqual(start.call_count,1)

    def test_turns_run_with_telegram_unavailable(self):
        # A first turn loads what the loop imports lazily, so only the blocked turn runs under the patch.
        agent=self.agent(self.replying());body=turn_body(40);agent.start(body);self.wait(agent,body)
        with patch.dict(sys.modules,{'telegram':None,'telegram.ext':None}):
            body=turn_body(41);agent.start(body)
            self.assertEqual(self.wait(agent,body)['reply']['text'],'Synthetic answer')
        code=('import sys;sys.modules["telegram"]=None;sys.modules["telegram.ext"]=None\n'
              'import services.hermes.agent_turns,services.hermes.runtime\n'
              'assert not [name for name,module in sys.modules.items() if module is not None and name.split(".")[0]=="telegram"]')
        environment={**os.environ,'PYTHONPATH':os.pathsep.join([str(REPO),os.environ.get('PYTHONPATH','')]),'HERMES_HOME':str(self.root/'home')}
        done=subprocess.run([sys.executable,'-c',code],cwd=REPO,env=environment,capture_output=True,text=True,timeout=120)
        self.assertEqual(done.returncode,0,done.stderr[-2000:])

    def test_runtime_routes_reach_the_agent(self):
        from . import runtime
        handler=object.__new__(runtime.Handler);body=turn_body(41)
        with patch.object(runtime,'AGENT',None):
            handler.path='/internal/turn/start'
            with self.assertRaisesRegex(RuntimeError,'agent_not_started'):handler.dispatch(body)
        agent=self.agent(self.replying())
        with patch.object(runtime,'AGENT',agent),patch.object(runtime,'MANAGED',None):
            handler.path='/internal/turn/start';self.assertIn(handler.dispatch(body)['state'],('queued','running','done'))
            handler.path='/internal/turn/resume'
            for _ in range(500):
                state=handler.dispatch(observe(body))
                if state['state'] in CLOSED:break
                time.sleep(.01)
            self.assertEqual(state['reply']['text'],'Synthetic answer')
            handler.path='/internal/turn/events'
            self.assertEqual(handler.dispatch({**observe(body),'after':2})['events'][-1]['state'],'done')
            handler.path='/internal/turn/cancel';self.assertEqual(handler.dispatch(observe(body)),state)
            # A Telegram turn has only the turn routes; the run routes refuse it, with or without a channel. The
            # dashboard chat page is off, so a browser run is refused too.
            for route in ('start','resume','events','cancel'):
                handler.path='/internal/run/'+route
                for value in (body,{key:item for key,item in body.items() if key!='channel'},{**body,'channel':'browser'}):
                    with self.assertRaisesRegex(ValueError,'runtime_channel_unavailable'):handler.dispatch(value)

    def test_the_service_answers_turn_routes_and_reports_active_turns(self):
        from . import runtime
        server=ThreadingHTTPServer(('127.0.0.1',0),runtime.Handler)
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        def call(route,body=None):
            request=urllib.request.Request(f'http://127.0.0.1:{server.server_port}'+route,data=None if body is None else canonical(body),
                                           headers={'Authorization':'Bearer '+runtime.TOKEN})
            try:
                with urllib.request.urlopen(request,timeout=5) as response:return response.status,json.load(response)
            except urllib.error.HTTPError as error:
                with error:return error.code,json.load(error)
        try:
            with patch.object(runtime,'AGENT',None):
                self.assertEqual(call('/internal/turn/start',turn_body(41))[0],503)
                self.assertEqual(call('/health')[1]['agent_turns'],0)
            with patch.object(runtime,'AGENT',self.agent(self.replying())):
                self.assertEqual(call('/internal/turn/start',turn_body(41,control_reply='Fixed reply')),(400,{'error':'invalid_request'}))
                status,state=call('/internal/turn/start',turn_body(41));self.assertEqual(status,200)
                self.assertIn(state['state'],('queued','running','done'))
                health=call('/health')[1]
                self.assertIn('agent_turns',health)
                # Telegram's health is the bot's own; Hermes reports none.
                self.assertFalse({'telegram','telegram_details'}&set(health))
                # Nothing that reached Telegram is left: these are unknown routes.
                for route in ('/internal/dispatch','/internal/action','/internal/file','/internal/telegram/approval','/internal/telegram/refusal',
                              '/internal/telegram/notice','/internal/telegram/chat','/internal/browser/events','/internal/browser-credentials'):
                    self.assertEqual(call(route,{'chat_id':'-20'}),(400,{'error':'invalid_request'}),route)
                self.assertEqual(call('/internal/run/start',turn_body(42)),(400,{'error':'invalid_request'}))
        finally:server.shutdown();server.server_close();thread.join()

    def test_journal_retention_prunes_finished_agent_turns(self):
        from .journal_retention import DAY,prune
        def write(name,value,age):
            path=self.folder/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(value)
            stamp=time.time()-age*DAY;os.utime(path,(stamp,stamp))
        for stem,age,closed in (('old',40,True),('recent',5,True),('live',40,False)):
            for suffix in ('.request','.events','.started','.outcome'):write(stem+suffix,b'{}',age)
            if closed:write(stem+'.result',canonical({'state':'done'}),age)
        self.assertEqual(prune(self.root/'spool',self.root/'managed',30),1)
        self.assertEqual(sorted(path.name for path in self.folder.iterdir()),sorted(
            [stem+suffix for stem in ('recent','live') for suffix in ('.request','.events','.started','.outcome')]+['recent.result']))


if __name__=='__main__':unittest.main()
