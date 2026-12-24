import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch


class RuntimeConcurrencyTests(unittest.TestCase):
    def test_native_review_route_hands_off_and_observation_does_not_resolve_credentials(self):
        from . import runtime
        handler=object.__new__(runtime.Handler);handler.path='/internal/memory/review'
        body={'id':'a'*64,'scope':'42'}
        with patch('services.hermes.review_worker.start',return_value={'state':'running'}) as start,\
             patch('services.hermes.review_worker.observe',return_value={'state':'done'}) as observe,\
             patch('services.hermes.scopes.Scopes.load',return_value='synthetic-policy'),\
             patch.object(runtime,'resolve_credentials',return_value='synthetic-credentials') as credentials:
            self.assertEqual(handler.dispatch(body),{'state':'running'})
            start.assert_called_once_with(runtime.PROFILE_HOME,'synthetic-policy',runtime.MODEL,'synthetic-credentials',body)
            credentials.assert_called_once();credentials.reset_mock()
            self.assertEqual(handler.dispatch({**body,'observe_only':True}),{'state':'done'})
            credentials.assert_not_called();observe.assert_called_once()

    def test_extraction_and_detector_requests_progress_while_chat_is_waiting(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{'HERMES_HOME':folder,'AGENT_KEY':'synthetic-agent-key-0123456789abcdef'}):
            from . import runtime
            entered=threading.Event();release=threading.Event()
            class Fixture(runtime.Handler):
                def dispatch(self,body):
                    if self.path=='/internal/chat':
                        entered.set()
                        if not release.wait(5):raise RuntimeError('fixture_timeout')
                    return {'route':self.path}
            server=ThreadingHTTPServer(('127.0.0.1',0),Fixture)
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            def request(route):
                req=urllib.request.Request(f'http://127.0.0.1:{server.server_port}'+route,data=b'{}',headers={'Authorization':'Bearer '+runtime.TOKEN})
                with urllib.request.urlopen(req,timeout=2) as response:return json.load(response)
            try:
                with ThreadPoolExecutor(max_workers=3) as workers:
                    chat=workers.submit(request,'/internal/chat')
                    try:
                        self.assertTrue(entered.wait(1))
                        self.assertEqual(request('/internal/extract')['route'],'/internal/extract')
                        self.assertEqual(request('/internal/detect')['route'],'/internal/detect')
                        self.assertFalse(chat.done())
                    finally:release.set()
                    self.assertEqual(chat.result()['route'],'/internal/chat')
            finally:release.set();server.shutdown();server.server_close();thread.join()

    def test_detector_requests_run_side_by_side_up_to_the_guard_check_setting(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{'HERMES_HOME':folder,'AGENT_KEY':'synthetic-agent-key-0123456789abcdef'}):
            from . import runtime
            lock=threading.Lock();state={'active':0,'peak':0};release=threading.Event()
            class Fixture(runtime.Handler):
                def dispatch(self,body):
                    with lock:state['active']+=1;state['peak']=max(state['peak'],state['active'])
                    try:release.wait(2)
                    finally:
                        with lock:state['active']-=1
                    return {'route':self.path}
            server=ThreadingHTTPServer(('127.0.0.1',0),Fixture)
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            def request():
                req=urllib.request.Request(f'http://127.0.0.1:{server.server_port}/internal/detect',data=b'{}',headers={'Authorization':'Bearer '+runtime.TOKEN})
                with urllib.request.urlopen(req,timeout=5) as response:return json.load(response)
            try:
                with patch.object(runtime,'DETECTOR_SLOTS',runtime.DetectorSlots(2)),ThreadPoolExecutor(max_workers=3) as workers:
                    calls=[workers.submit(request) for _ in range(3)]
                    for _ in range(50):
                        with lock:
                            if state['active']==2:break
                        threading.Event().wait(.02)
                    threading.Event().wait(.2)
                    with lock:self.assertEqual(state['active'],2,'two checks run at once and the third waits')
                    release.set()
                    self.assertEqual([call.result()['route'] for call in calls],['/internal/detect']*3)
                self.assertEqual(state['peak'],2)
            finally:release.set();server.shutdown();server.server_close();thread.join()

    def test_reply_checks_go_before_background_learning_checks(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{'HERMES_HOME':folder,'AGENT_KEY':'synthetic-agent-key-0123456789abcdef'}):
            from . import runtime
            slots=runtime.DetectorSlots(2);order=[];held=threading.Event()
            def check(name,background):
                with slots.slot(background):
                    order.append(name);held.wait(2)
            def started(count):
                for _ in range(100):
                    with slots.changed:
                        if slots.used+slots.waiting>=count:return
                    threading.Event().wait(.01)
            first=threading.Thread(target=check,args=('learning-1',True));first.start();started(1)
            # Background learning leaves the second slot free for a reply.
            waiting=threading.Thread(target=check,args=('learning-2',True));waiting.start();threading.Event().wait(.1)
            self.assertEqual(order,['learning-1'])
            reply=threading.Thread(target=check,args=('reply-1',False));reply.start();started(2)
            for _ in range(100):
                if 'reply-1' in order:break
                threading.Event().wait(.01)
            self.assertEqual(order,['learning-1','reply-1'])
            # With both slots busy, a waiting reply takes the next free slot.
            late=threading.Thread(target=check,args=('reply-2',False));late.start()
            for _ in range(100):
                with slots.changed:
                    if slots.waiting:break
                threading.Event().wait(.01)
            held.set()
            for thread in (first,waiting,reply,late):thread.join(3)
            self.assertLess(order.index('reply-2'),order.index('learning-2'))
            self.assertEqual((slots.used,slots.background,slots.waiting),(0,0,0))

    def test_unconfigured_provider_answers_provider_not_configured(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{'HERMES_HOME':folder,'AGENT_KEY':'synthetic-agent-key-0123456789abcdef',
                                                                              'NOCHEH_REPLY_ROUTE_URL':'','NOCHEH_GUARD_ROUTE_URL':''}):
            from . import runtime
            server=ThreadingHTTPServer(('127.0.0.1',0),runtime.Handler)
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            try:
                for route in ('/internal/detect','/internal/security/transport'):
                    req=urllib.request.Request(f'http://127.0.0.1:{server.server_port}'+route,data=b'{"text":"synthetic"}',
                                               headers={'Authorization':'Bearer '+runtime.TOKEN})
                    with self.subTest(route=route),self.assertRaises(urllib.error.HTTPError) as raised:
                        urllib.request.urlopen(req,timeout=5)
                    self.assertEqual((raised.exception.code,json.load(raised.exception)),(503,{'error':'provider_not_configured'}))
            finally:server.shutdown();server.server_close();thread.join()

    def test_an_account_out_of_credit_answers_with_a_code_of_its_own(self):
        import httpx
        from openai import OpenAI
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{'HERMES_HOME':folder,'AGENT_KEY':'synthetic-agent-key-0123456789abcdef'}):
            from . import runtime,subscription
            refusal={}
            provider=OpenAI(api_key='synthetic-key',base_url='https://provider.invalid/v1',max_retries=0,http_client=httpx.Client(
                transport=httpx.MockTransport(lambda request:httpx.Response(refusal['status'],json={'error':{'message':refusal['message']}}))))
            server=ThreadingHTTPServer(('127.0.0.1',0),runtime.Handler)
            thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
            def ask(route,body):
                req=urllib.request.Request(f'http://127.0.0.1:{server.server_port}'+route,data=json.dumps(body).encode(),
                                           headers={'Authorization':'Bearer '+runtime.TOKEN})
                with self.assertRaises(urllib.error.HTTPError) as raised:urllib.request.urlopen(req,timeout=5)
                return raised.exception.code,json.load(raised.exception)
            credentials=subscription.SubscriptionCredentials('synthetic-key')
            routes=[('/internal/detect',{'text':'synthetic'}),
                    ('/internal/file/summarize',{'parts':[{'from':0,'text':'synthetic'}],'name':'note.txt','characters':9})]
            try:
                with patch.object(runtime,'resolve_credentials',return_value=credentials), \
                        patch.object(subscription,'_client',return_value=provider),patch('services.hermes.usage.record'):
                    for route,body in routes:
                        with self.subTest(route=route):
                            for status,message in ((400,'Your credit balance is too low'),(402,'Payment needed'),(403,'Usage limit reached')):
                                refusal.update(status=status,message=message)
                                self.assertEqual(ask(route,body),(503,{'error':'provider_out_of_credit'}))
                            refusal.update(status=400,message='Unknown parameter')
                            self.assertNotEqual(ask(route,body)[1],{'error':'provider_out_of_credit'},'an ordinary bad request stays one')
            finally:server.shutdown();server.server_close();thread.join();provider.close()

    def test_chat_route_reaches_the_chat_function(self):
        # A local named chat elsewhere in dispatch() once shadowed the function.
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{'HERMES_HOME':folder,'AGENT_KEY':'synthetic-agent-key-0123456789abcdef'}):
            from . import runtime
            handler=object.__new__(runtime.Handler);handler.path='/internal/chat'
            with patch.object(runtime,'chat',return_value={'text':'synthetic reply'}) as called:
                self.assertEqual(handler.dispatch({'text':'synthetic'}),{'text':'synthetic reply'})
            called.assert_called_once_with('synthetic')

    def test_price_route_gives_the_reply_models_rates_as_replies_use_it(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{'HERMES_HOME':folder,'AGENT_KEY':'synthetic-agent-key-0123456789abcdef',
                                                                            'NOCHEH_REPLY_ROUTE_PROVIDER':'anthropic','NOCHEH_REPLY_ROUTE_URL':'https://api.anthropic.com/v1'}):
            from . import runtime
            handler=object.__new__(runtime.Handler);handler.path='/internal/usage/price'
            with patch.object(runtime,'MODEL','claude-sonnet-5-5'):
                self.assertEqual(handler.dispatch({'rates':'reply'}),{'rates':{'input':2.0,'output':10.0,'cache_read':0.1,'cache_write':2.5,'request':0.0}})
            with patch.object(runtime,'MODEL','claude-sonnet-5-5'),patch('services.hermes.usage.reply_rates',return_value={}) as rates:
                handler.dispatch({'rates':'reply'})
            rates.assert_called_once_with('claude-sonnet-5-5','anthropic','https://api.anthropic.com/v1')

    def test_new_profile_never_transcribes_voice_notes(self):
        from . import runtime
        with tempfile.TemporaryDirectory() as folder,patch.object(runtime,'PROFILE_HOME',Path(folder)):
            runtime.configure()
            config=(Path(folder)/'config.yaml').read_text()
        self.assertIn('provider: openai\n',config);self.assertIn('stt:\n  enabled: false\n',config)


class StartupKeyTests(unittest.TestCase):
    """Hermes's processes hold the agent login and refuse Nocheh's master key (ADR-0295)."""
    KEY,SESSION='synthetic-agent-key-0123456789abcdef','synthetic-session-token-0123456789abcd'

    def refused(self,start,environment):
        from . import environment as keys
        with tempfile.TemporaryDirectory() as folder,patch.dict(os.environ,{'HERMES_HOME':folder,**environment},clear=False),\
             patch.object(keys,'_AGENT_KEY',None):
            for name in ('SERVICE_TOKEN','SERVICE_TOKEN_FILE','AGENT_KEY','AGENT_KEY_FILE','NOCHEH_HERMES_SESSION_TOKEN'):
                if name not in environment:os.environ.pop(name,None)
            with self.assertRaises(SystemExit) as raised:start()
        return str(raised.exception.code)

    def test_every_hermes_process_refuses_the_master_key_and_weak_keys(self):
        with patch.dict(os.environ,{'AGENT_KEY':self.KEY}):from . import runtime,native_admin,security_launcher
        good={'AGENT_KEY':self.KEY,'NOCHEH_HERMES_SESSION_TOKEN':self.SESSION}
        for start in (runtime.main,native_admin.main):
            with self.subTest(start=start.__module__):
                self.assertIn('SERVICE_TOKEN must not reach Hermes',self.refused(start,{**good,'SERVICE_TOKEN':'s'*40}))
                self.assertIn('SERVICE_TOKEN must not reach Hermes',self.refused(start,{**good,'SERVICE_TOKEN_FILE':'/nowhere'}))
                self.assertIn('Missing AGENT_KEY',self.refused(start,{'NOCHEH_HERMES_SESSION_TOKEN':self.SESSION}))
                self.assertIn('at least 32',self.refused(start,{**good,'AGENT_KEY':'k'*31}))
                for session in ('', 't'*31, self.KEY):
                    reason=self.refused(start,{**good,'NOCHEH_HERMES_SESSION_TOKEN':session})
                    self.assertIn('NOCHEH_HERMES_SESSION_TOKEN',reason);self.assertNotIn(self.KEY,reason)
        self.assertIn('SERVICE_TOKEN must not reach Hermes',self.refused(security_launcher.main,{'AGENT_KEY':self.KEY,'SERVICE_TOKEN':'s'*40}))
        self.assertIn('at least 32',self.refused(security_launcher.main,{'AGENT_KEY':'k'*31}))

    def test_the_agent_login_outlives_its_environment_entry(self):
        from . import environment as keys
        with patch.object(keys,'_AGENT_KEY',None),patch.dict(os.environ,{'AGENT_KEY':self.KEY}):
            self.assertEqual(keys.agent_key(),self.KEY)
            os.environ.pop('AGENT_KEY')
            self.assertEqual(keys.agent_key(),self.KEY)
        with patch.object(keys,'_AGENT_KEY',None),patch.dict(os.environ,{},clear=False):
            os.environ.pop('AGENT_KEY',None);os.environ.pop('AGENT_KEY_FILE',None)
            with self.assertRaisesRegex(ValueError,'Missing AGENT_KEY'):keys.agent_key()
