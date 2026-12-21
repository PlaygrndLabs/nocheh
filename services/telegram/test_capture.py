import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from services.durable import canonical, digest
from .capture import Capture, DISPATCH_KEY, SEND_ANSWERS, SEND_CLASS, GROUP_COMMANDS, instrument_request, set_command_menu


class Request:
    def __init__(self, response=None, error=None):
        self.response, self.error, self.calls = response, error, 0

    async def do_request(self, *args, **kwargs):
        self.calls += 1
        if self.error:
            raise self.error
        return self.response


class CaptureTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        self.capture = Capture(self.root, 'testbot')

    async def asyncTearDown(self):
        await self.capture.sends.settle()
        self.directory.cleanup()

    async def test_capture_before_return_and_duplicate_batches_preserve_originals(self):
        update = {'update_id':1,'message':{'message_id':5,'date':1700000000,'chat':{'id':-20,'type':'supergroup'},'text':'Aws pass: 123456\r\n😃  '}}
        raw = json.dumps({'ok':True,'result':[update]}).encode()
        request = instrument_request(Request((200,raw)), self.capture, polling=True)
        self.assertEqual(await request.do_request(url='https://api.telegram.org/botredacted/getUpdates'),(200,raw))
        files = list((self.root/'pending').glob('*.json'))
        self.assertEqual(len(files),2)
        events = [json.loads(p.read_bytes()) for p in files]
        self.assertEqual(next(e for e in events if e['kind']=='telegram_update')['text'],update['message']['text'])
        self.assertEqual(next(e for e in events if e['kind']=='telegram_wire')['origin'],'live')
        await request.do_request(url='https://api.telegram.org/botredacted/getUpdates')
        self.assertEqual(len(list((self.root/'pending').glob('*.json'))),2)

    async def test_an_unparseable_update_is_captured_whole_and_cannot_wedge_polling(self):
        broken={'update_id':4,'message':{'message_id':6,'date':1700000000,'chat':{'id':-20,'type':'supergroup'},'text':'Topic root',
                'reply_to_message':{'message_id':9,'date':1,'chat':{'id':-20,'type':'supergroup'},'forum_topic_created':{'name':'No icon colour'}}}}
        ordinary={'update_id':5,'message':{'message_id':7,'date':1700000000,'chat':{'id':-20,'type':'supergroup'},'text':'Next'}}
        raw=json.dumps({'ok':True,'result':[broken,ordinary]}).encode()
        request=instrument_request(Request((200,raw)),self.capture,polling=True)
        status,returned=await request.do_request(url='https://api.telegram.org/botredacted/getUpdates')
        sent=json.loads(returned)['result']
        self.assertEqual(sent[0],{'update_id':4},'the SDK receives only the update ID for the unparseable update')
        self.assertEqual(sent[1],ordinary)
        from telegram import Update
        self.assertEqual([Update.de_json(item,None).update_id for item in sent],[4,5],'the batch now parses, so the offset advances')
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        captured=next(e for e in events if e['kind']=='telegram_update' and e['payload']['update_id']==4)
        self.assertEqual(captured['payload'],broken,'the original keeps every field')
        self.assertEqual(self.capture.polling['unparseable_updates'],1)

    async def test_reaction_timestamps_and_unknown_fields_are_captured_without_message_context(self):
        changes=[{'update_id':2,'message_reaction':{'chat':{'id':-20},'message_id':5,'date':1700000001,
                  'user':{'id':7},'old_reaction':[],'new_reaction':[{'type':'emoji','emoji':'✅'}],'future_field':'exact'}},
                 {'update_id':3,'message_reaction_count':{'chat':{'id':-20},'message_id':5,'date':1700000002,'reactions':[]}}]
        self.capture.updates((200,json.dumps({'ok':True,'result':changes}).encode()))
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        updates=sorted((e for e in events if e['kind']=='telegram_update'),key=lambda e:e['revision'])
        self.assertEqual([e['occurred_at'] for e in updates],['1700000001','1700000002'])
        self.assertEqual([e['payload'] for e in updates],changes)
        self.assertTrue(all(e['text'] is None for e in updates))

    async def test_a_checklist_and_its_edits_carry_its_title_and_tasks_as_text(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        checklist={'title':'Weekly plan','tasks':[{'id':1,'text':'Write the draft'},{'id':2,'text':'Send the invoice'}],'others_can_mark_tasks_as_done':True}
        ticked={**checklist,'tasks':[{'id':1,'text':'Write the draft','completed_by_user':sender,'completion_date':1700000060},
                                     {'id':2,'text':'Send the invoice','completion_date':0}]}
        changes=[{'update_id':6,'message':{'message_id':8,'date':1700000000,'chat':chat,'from':sender,'checklist':checklist}},
                 {'update_id':7,'edited_message':{'message_id':8,'date':1700000000,'edit_date':1700000060,'chat':chat,'from':sender,'checklist':ticked}},
                 {'update_id':8,'message':{'message_id':9,'date':1700000060,'chat':chat,'from':sender,
                  'checklist_tasks_done':{'checklist_message':{'message_id':8,'date':1700000000,'chat':chat,'checklist':ticked},'marked_as_done_task_ids':[1]}}},
                 {'update_id':9,'message':{'message_id':10,'date':1700000061,'chat':chat,'from':sender,'caption':'',
                  'photo':[{'file_id':'p','file_unique_id':'u','width':1,'height':1}]}}]
        self.capture.updates((200,json.dumps({'ok':True,'result':changes}).encode()))
        events=sorted((json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')),key=lambda e:e['key'])
        texts={e['payload']['update_id']:e['text'] for e in events if e['kind']=='telegram_update'}
        self.assertEqual(texts[6],'Weekly plan\n☐ Write the draft\n☐ Send the invoice')
        self.assertEqual(texts[7],'Weekly plan\n☑ Write the draft\n☐ Send the invoice','an edit shows which tasks are done')
        self.assertIsNone(texts[8],'a tick notice keeps no text: the list it shows may hold someone else\'s words')
        self.assertEqual(texts[9],'','a caption, even an empty one, stays the text')
        self.assertEqual([e['payload'] for e in events if e['kind']=='telegram_update' and e['payload']['update_id']==6],[changes[0]])

    async def test_an_off_record_message_is_never_kept_and_the_library_sees_only_its_id(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        secret={'update_id':11,'message':{'message_id':30,'date':1700000000,'chat':chat,'from':sender,'text':'between us #otr the price is 40'}}
        ordinary={'update_id':12,'message':{'message_id':31,'date':1700000001,'chat':chat,'from':sender,'text':'lunch at noon'}}
        raw=json.dumps({'ok':True,'result':[secret,ordinary]}).encode()
        request=instrument_request(Request((200,raw)),self.capture,polling=True)
        status,returned=await request.do_request(url='https://api.telegram.org/botredacted/getUpdates')
        self.assertEqual(json.loads(returned)['result'],[{'update_id':11},ordinary],'the library gets only the id, so the offset advances')
        stored=b''.join(p.read_bytes() for p in (self.root/'pending').glob('*.json'))
        self.assertNotIn(b'price',stored);self.assertNotIn(b'between',stored)
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        self.assertEqual([e['payload']['update_id'] for e in events if e['kind']=='telegram_update'],[12])
        self.assertEqual(self.capture.polling['off_record_skipped'],1)

    def test_off_record_spellings(self):
        from services.off_record import off_record
        for text in ('#OTR','#otr please','note #Otr','#OTR.','(#OTR)','＃ＯＴＲ','این #OTR است','first line\n#OTR'):
            self.assertTrue(off_record(text),text)
        for text in ('OTR','#OTRs','x#OTR','##OTR','#notr','#OTR_note','#خفق','',None):
            self.assertFalse(off_record(text),text)
        from services.off_record import only_off_record
        self.assertEqual([only_off_record(t) for t in ('#OTR',' #otr! ','#OTR #OTR','#OTR ok','#OTR 1','ok')],[True,True,True,False,False,False])

    async def test_an_album_with_an_off_record_caption_is_skipped_whole_also_in_a_later_poll(self):
        chat={'id':-20,'type':'supergroup'};photo=[{'file_id':'p','file_unique_id':'u','width':1,'height':1}]
        first={'update_id':13,'message':{'message_id':40,'date':1700000000,'chat':chat,'media_group_id':'g1','photo':photo}}
        captioned={'update_id':14,'message':{'message_id':41,'date':1700000000,'chat':chat,'media_group_id':'g1','photo':photo,'caption':'#OTR'}}
        later={'update_id':15,'message':{'message_id':42,'date':1700000000,'chat':chat,'media_group_id':'g1','photo':photo}}
        other={'update_id':16,'message':{'message_id':43,'date':1700000000,'chat':chat,'media_group_id':'g2','photo':photo}}
        self.capture.updates((200,json.dumps({'ok':True,'result':[first,captioned]}).encode()))
        self.capture.updates((200,json.dumps({'ok':True,'result':[later,other]}).encode()))
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        self.assertEqual([e['payload']['update_id'] for e in events if e['kind']=='telegram_update'],[16])

    async def test_a_reply_or_pin_keeps_only_the_id_of_an_off_record_message(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        quoted={'message_id':50,'date':1700000000,'chat':chat,'from':sender,'text':'salary is 90 #OTR'}
        reply={'update_id':17,'message':{'message_id':51,'date':1700000001,'chat':chat,'from':sender,'text':'ok noted',
               'reply_to_message':quoted,'quote':{'text':'salary is 90','position':0}}}
        pin={'update_id':18,'message':{'message_id':52,'date':1700000002,'chat':chat,'from':sender,'pinned_message':quoted}}
        plain={'update_id':19,'message':{'message_id':53,'date':1700000003,'chat':chat,'from':sender,'text':'sure',
               'reply_to_message':{**quoted,'message_id':49,'text':'see you'}}}
        result=self.capture.updates((200,json.dumps({'ok':True,'result':[reply,pin,plain]}).encode()))
        stub={'message_id':50,'chat':chat,'date':1700000000}
        sent=json.loads(result[1])['result']
        self.assertEqual(sent[0]['message'],{**{k:v for k,v in reply['message'].items() if k!='quote'},'reply_to_message':stub})
        self.assertEqual(sent[1]['message']['pinned_message'],stub)
        self.assertEqual(sent[2],plain,'a reply to an ordinary message is unchanged')
        stored=b''.join(p.read_bytes() for p in (self.root/'pending').glob('*.json'))
        self.assertNotIn(b'salary',stored)
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        self.assertEqual(sorted(e['payload']['update_id'] for e in events if e['kind']=='telegram_update'),[17,18,19])

    async def test_an_edit_that_adds_off_record_leaves_only_a_mark_of_which_message(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        edit={'update_id':20,'edited_message':{'message_id':60,'date':1700000000,'edit_date':1700000100,'chat':chat,'from':sender,'text':'the code is 1234 #OTR'}}
        self.capture.updates((200,json.dumps({'ok':True,'result':[edit]}).encode()))
        self.capture.updates((200,json.dumps({'ok':True,'result':[edit]}).encode()))
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        self.assertFalse([e for e in events if e['kind']=='telegram_update'])
        marks=[e for e in events if e['kind']=='telegram_off_record']
        self.assertEqual(len(marks),1,'a repeated poll leaves no second mark')
        self.assertEqual((marks[0]['origin'],marks[0]['key'],marks[0]['scope'],marks[0]['text'],marks[0]['payload']),
                         ('generated','telegram:testbot:off_record:-20:60:20','-20',None,{'chat_id':'-20','message_id':60}))
        self.assertNotIn(b'1234',b''.join(p.read_bytes() for p in (self.root/'pending').glob('*.json')))

    async def test_a_reply_that_is_only_the_tag_marks_the_message_it_answers(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        target={'message_id':70,'date':1700000000,'chat':chat,'from':sender,'text':'the address is 5 Main St'}
        bare={'update_id':21,'message':{'message_id':71,'date':1700000001,'chat':chat,'from':sender,'text':' #OTR ','reply_to_message':target}}
        worded={'update_id':22,'message':{'message_id':72,'date':1700000002,'chat':chat,'from':sender,'text':'mine too #OTR','reply_to_message':{**target,'message_id':69}}}
        self.capture.updates((200,json.dumps({'ok':True,'result':[bare,worded]}).encode()))
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        self.assertFalse([e for e in events if e['kind']=='telegram_update'])
        self.assertEqual([(e['key'],e['payload']) for e in events if e['kind']=='telegram_off_record'],
                         [('telegram:testbot:off_record:-20:70:21:7',{'chat_id':'-20','message_id':70,'by':7})],
                         'a reply with other words keeps only itself out')
        self.assertNotIn(b'Main St',b''.join(p.read_bytes() for p in (self.root/'pending').glob('*.json')))

    async def test_disk_failure_never_returns_an_acknowledgeable_update(self):
        request=instrument_request(Request((200,b'{"ok":true,"result":[{"update_id":1}]}')),self.capture,polling=True)
        with patch.object(self.capture,'enqueue',side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                await request.do_request(url='https://api.telegram.org/botredacted/getUpdates')

    async def test_ambiguous_send_survives_restart_without_resending(self):
        request=instrument_request(Request(error=TimeoutError()),self.capture)
        token=DISPATCH_KEY.set('telegram:testbot:update:1')
        arguments={'url':'https://api.telegram.org/botredacted/sendMessage','request_data':SimpleNamespace(parameters={'chat_id':-20,'text':'hello 😃'})}
        try:
            with self.assertRaises(TimeoutError): await request.do_request(**arguments)
            restarted=instrument_request(Request((200,b'{"ok":true}')),Capture(self.root,'testbot'))
            with self.assertRaisesRegex(RuntimeError,'ambiguous'): await restarted.do_request(**arguments)
            self.assertEqual(request.calls,1); self.assertEqual(restarted.calls,0)
            results=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
            self.assertEqual(next(e for e in results if e['kind']=='outbound_result')['payload']['state'],'ambiguous')
        finally: DISPATCH_KEY.reset(token)

    async def test_delivered_send_reuses_recorded_result_on_retry(self):
        request=instrument_request(Request((200,b'{"ok":true,"result":{"message_id":8}}')),self.capture)
        token=DISPATCH_KEY.set('telegram:testbot:update:2')
        try:
            args={'url':'https://api.telegram.org/botredacted/sendMessage','request_data':SimpleNamespace(parameters={'chat_id':20,'text':'hello'})}
            first=await request.do_request(**args)
            self.assertEqual(await request.do_request(**args),first)
            self.assertEqual(request.calls,1)
        finally: DISPATCH_KEY.reset(token)

    async def test_a_delivered_result_carries_its_send_class_and_answer_but_its_key_does_not(self):
        def results():
            events = [json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
            return {e['payload']['intent_key']: e['payload'] for e in events if e['kind'] == 'outbound_result'}
        request = instrument_request(Request((200, b'{"ok":true,"result":{"message_id":8,"chat":{"id":20},"date":1}}')), self.capture)
        args = lambda text: {'url': 'https://api.telegram.org/botredacted/sendMessage', 'request_data': SimpleNamespace(parameters={'chat_id': 20, 'text': text})}
        answered = digest('telegram:testbot:update:3')
        tokens = DISPATCH_KEY.set('telegram:testbot:update:3'), SEND_CLASS.set('follow_up'), SEND_ANSWERS.set(answered)
        try:
            # The send runs its journal and result off the event loop; the class still reaches it.
            await request.do_request(**args('declared'))
        finally:
            for variable, token in zip((DISPATCH_KEY, SEND_CLASS, SEND_ANSWERS), tokens): variable.reset(token)
        tokens = DISPATCH_KEY.set('notice:' + 'a' * 64), SEND_ANSWERS.set('not an event id')
        try: await request.do_request(**args('by its key'))
        finally: DISPATCH_KEY.reset(tokens[0]); SEND_ANSWERS.reset(tokens[1])
        tokens = DISPATCH_KEY.set('something-new:1'), SEND_CLASS.set('unknown')
        try: await request.do_request(**args('unknown'))
        finally: DISPATCH_KEY.reset(tokens[0]); SEND_CLASS.reset(tokens[1])
        found = results()
        key = lambda dispatch, text: f"outbound:testbot:{dispatch}:sendMessage:{digest(canonical({'chat_id': 20, 'text': text}))}:intent"
        declared = found[key('telegram:testbot:update:3', 'declared')]
        self.assertEqual((declared['send_class'], declared['answers'], declared['state']), ('follow_up', answered, 'delivered'))
        self.assertEqual((found[key('notice:' + 'a' * 64, 'by its key')]['send_class'], 'answers' in found[key('notice:' + 'a' * 64, 'by its key')]),
                         ('notice', False), 'the dispatch key decides when the route names no class; only an event id is an answer')
        self.assertEqual(set(found[key('something-new:1', 'unknown')]), {'intent_key', 'method', 'state', 'status', 'wire_base64'},
                         'with no class known the result is as it always was')
        # A retry finds the saved result by the same key whatever class it now runs under, and sends nothing again.
        token = DISPATCH_KEY.set('telegram:testbot:update:3'), SEND_CLASS.set('card')
        try: await request.do_request(**args('declared'))
        finally: DISPATCH_KEY.reset(token[0]); SEND_CLASS.reset(token[1])
        self.assertEqual(request.calls, 3)
        self.assertEqual(results()[key('telegram:testbot:update:3', 'declared')]['send_class'], 'follow_up', 'a replayed result keeps what it had')

    async def test_orphan_intent_is_recorded_as_ambiguous_at_restart(self):
        self.capture.outbound('sendMessage',{'chat_id':20,'text':'hello'},'crashed-dispatch')
        Capture(self.root,'testbot')
        results=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        self.assertEqual(next(e for e in results if e['kind']=='outbound_result')['payload']['state'],'ambiguous')
        # A restart has no route to ask, so the class comes from the dispatch key.
        self.capture.outbound('sendMessage',{'chat_id':20,'text':'reminder'},'notice:'+'b'*64)
        Capture(self.root,'testbot')
        results=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        self.assertIn('notice',[e['payload'].get('send_class') for e in results if e['kind']=='outbound_result'])

    async def test_rate_limit_wait_survives_restart_then_success_is_reused(self):
        parameters={'chat_id':20,'text':'synthetic rate limit'}
        rejected=(429,canonical({'ok':False,'error_code':429,'parameters':{'retry_after':10}}))
        key,_=self.capture.outbound('sendMessage',parameters,'limited')
        self.capture.complete(key,'sendMessage',parameters,rejected)
        original=self.root/'outbound'/(digest(key)+'.result')
        original_bytes=original.read_bytes();completed_at=original.stat().st_mtime
        restarted=Capture(self.root,'testbot')
        with patch('services.telegram.capture.time.time',return_value=completed_at+9):
            self.assertEqual(restarted.outbound('sendMessage',parameters,'limited'),(key,rejected))
        with patch('services.telegram.capture.time.time',return_value=completed_at+10):
            retry,saved=restarted.outbound('sendMessage',parameters,'limited')
        self.assertNotEqual(retry,key);self.assertIsNone(saved)
        delivered=(200,b'{"ok":true,"result":{"message_id":8}}')
        restarted.complete(retry,'sendMessage',parameters,delivered)
        with patch('services.telegram.capture.time.time',return_value=completed_at+20):
            self.assertEqual(Capture(self.root,'testbot').outbound('sendMessage',parameters,'limited'),(retry,delivered))
        self.assertEqual(original.read_bytes(),original_bytes,'a retry must preserve the original rejection receipt')
        self.assertEqual(len(list((self.root/'outbound').glob('*.intent'))),2)

    async def test_rate_limit_retries_are_bounded_across_restart(self):
        parameters={'chat_id':20,'text':'bounded synthetic retry'}
        rejected=(429,canonical({'ok':False,'error_code':429,'parameters':{'retry_after':0}}))
        keys=[]
        for _ in range(3):
            key,saved=Capture(self.root,'testbot').outbound('sendMessage',parameters,'bounded')
            self.assertIsNone(saved);keys.append(key)
            self.capture.complete(key,'sendMessage',parameters,rejected)
        self.assertEqual(len(set(keys)),3)
        for _ in range(3):
            self.assertEqual(Capture(self.root,'testbot').outbound('sendMessage',parameters,'bounded'),(keys[-1],rejected))
        self.assertEqual(len(list((self.root/'outbound').glob('*.intent'))),3)

    async def test_only_documented_rate_limit_rejections_allow_another_attempt(self):
        responses=[(429,b'not json'),(429,b'[]'),(429,b'{"ok":false,"error_code":429}'),
                   (429,canonical({'ok':False,'error_code':400,'parameters':{'retry_after':0}})),
                   (400,canonical({'ok':False,'error_code':429,'parameters':{'retry_after':0}}))]
        responses += [(429,canonical({'ok':False,'error_code':429,'parameters':{'retry_after':delay}}))
                      for delay in (-1,False,'0',0.5,None)]
        for index,response in enumerate(responses):
            with self.subTest(response=response):
                parameters={'chat_id':20,'text':'invalid synthetic retry'};dispatch='invalid-'+str(index)
                key,_=self.capture.outbound('sendMessage',parameters,dispatch)
                self.capture.complete(key,'sendMessage',parameters,response)
                self.assertEqual(Capture(self.root,'testbot').outbound('sendMessage',parameters,dispatch),(key,response))

    async def test_crashed_or_uncertain_rate_limit_retry_is_never_repeated(self):
        parameters={'chat_id':20,'text':'uncertain synthetic retry'}
        rejected=(429,canonical({'ok':False,'error_code':429,'parameters':{'retry_after':0}}))
        for index,response in enumerate((None,(500,b'{"ok":false,"error_code":500}'))):
            with self.subTest(response=response):
                dispatch='uncertain-'+str(index)
                first,_=self.capture.outbound('sendMessage',parameters,dispatch)
                self.capture.complete(first,'sendMessage',parameters,rejected)
                retry,saved=self.capture.outbound('sendMessage',parameters,dispatch)
                self.assertIsNone(saved)
                if response is not None:self.capture.complete(retry,'sendMessage',parameters,response)
                with self.assertRaisesRegex(RuntimeError,'outbound_delivery_ambiguous'):
                    Capture(self.root,'testbot').outbound('sendMessage',parameters,dispatch)
                receipt=json.loads((self.root/'outbound'/(digest(retry)+'.result')).read_bytes())
                self.assertEqual(receipt['state'],'ambiguous')

    async def test_groups_get_the_to_do_commands_every_other_menu_is_cleared_and_both_are_set_again_if_they_change(self):
        from types import SimpleNamespace
        from telegram.error import BadRequest, RetryAfter
        old=[SimpleNamespace(command='status',description='Show status')]
        menus={'default':old,'all_private_chats':old,'all_group_chats':old,'-100':old,'-200':[]}
        failures={'all_group_chats':[RetryAfter(5)]}
        def name(scope): return str(scope.chat_id) if scope.type=='chat' else scope.type
        class Bot:
            async def get_my_commands(self,scope):
                if name(scope)=='-300': raise BadRequest('Chat not found')
                return menus[name(scope)]
            async def delete_my_commands(self,scope):
                if failures.get(name(scope)): raise failures[name(scope)].pop()
                menus[name(scope)]=[]
            async def set_my_commands(self,commands,scope):
                if failures.get(name(scope)): raise failures[name(scope)].pop()
                menus[name(scope)]=list(commands)
        waits=[]
        async def sleep(seconds):
            waits.append(seconds)
            # A process still shutting down writes its menus again.
            if len(waits)==2: menus['default']=old;menus['all_group_chats']=old
        with self.assertLogs('services.telegram.capture',level='WARNING'):
            await set_command_menu(Bot(),['-100','-200','-300'],sleep=sleep)
        shown={key:[(item.command,item.description) for item in value] for key,value in menus.items()}
        self.assertEqual(shown,{'default':[],'all_private_chats':[],'all_group_chats':list(GROUP_COMMANDS),'-100':[],'-200':[]})
        self.assertEqual([command for command,_ in GROUP_COMMANDS],['list','todo'])
        self.assertEqual(waits,[0,60])

    async def test_discovery_never_settles_the_services_unfinished_sends(self):
        self.capture.outbound('sendMessage',{'chat_id':20,'text':'hello'},'in-flight')
        Capture(self.root,'testbot',recover=False)
        self.assertEqual(list((self.root/'outbound').glob('*.result')),[])


if __name__ == '__main__':
    unittest.main()
