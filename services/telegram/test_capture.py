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
        # The other tags every install starts with (ADR-0455).
        for text in ('#credential','a code\n#Credential #OFR','#ofr'): self.assertTrue(off_record(text),text)
        for text in ('credential','#credentials','#offer'): self.assertFalse(off_record(text),text)
        self.assertTrue(only_off_record('#credential #OFR'))
        # A sign that NFKC makes letters of does not join the hashtag, and the end of an address is none.
        for text in ('#OTR™','https://example.com/x and #OTR','example.com/#a #otr','the password is Sample.2024/#OTR','12.50/#OTR'): self.assertTrue(off_record(text),text)
        for text in ('https://example.com/#credential','see example.com/page/#OTR'): self.assertFalse(off_record(text),text)
        self.assertFalse(only_off_record('#OTR https://example.com/a'),'an address is other words')

    def test_the_owners_tag_list(self):
        from services.off_record import DEFAULT_TAGS, off_record, only_off_record, tag_list
        self.assertEqual(tag_list(','.join(DEFAULT_TAGS)),DEFAULT_TAGS)
        self.assertEqual(tag_list(' #OTR, otr,محرمانه ,, my_code2'),('OTR','محرمانه','my_code2'),'with or without #, each once')
        self.assertEqual(tag_list('سري,سری'),('سري',),'a Persian word typed on an Arabic keyboard is the same tag')
        self.assertEqual(tag_list('straße,strasse,STRASSE'),('straße','strasse'),'these are two hashtags to Telegram')
        self.assertEqual(tag_list(''),())
        for bad in ('1','_','a b','a-b','##x','a#b','x'*33,','.join(f't{n}' for n in range(21))):
            with self.assertRaises(ValueError,msg=bad): tag_list(bad)
        tags=tag_list('سری,secret')
        for text in ('#سری','این #سري است','#SECRET'): self.assertTrue(off_record(text,tags),text)
        for text in ('#OTR','#سری\u200cها','#secrets'): self.assertFalse(off_record(text,tags),text)
        self.assertTrue(only_off_record('#سري',tags))
        self.assertFalse(off_record('#OTR',()),'an empty list marks nothing')

    async def test_the_service_reads_the_owners_tags_from_its_environment(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        def message(update,text,**more): return {'update_id':update,'message':{'message_id':update,'date':1700000000,'chat':chat,'from':sender,'text':text,**more}}
        with patch.dict('os.environ',{'NOCHEH_OFF_RECORD_TAGS':'secret'}): capture=Capture(self.root,'testbot')
        target=message(1,'the code is 1234')['message']
        batch=[message(30,'the door is 77 #secret'),message(31,'now kept #OTR'),message(32,'#secret',reply_to_message=target),
               message(33,'fine',reply_to_message=message(30,'the door is 77 #secret')['message'])]
        capture.updates((200,json.dumps({'ok':True,'result':batch}).encode()))
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        self.assertEqual(sorted(e['payload']['update_id'] for e in events if e['kind']=='telegram_update'),[31,33])
        self.assertEqual([e['payload'] for e in events if e['kind']=='telegram_off_record'],[{'chat_id':'-20','message_id':1,'by':7}])
        self.assertNotIn(b'77',b''.join(p.read_bytes() for p in (self.root/'pending').glob('*.json')))
        with patch.dict('os.environ',{'NOCHEH_OFF_RECORD_TAGS':''}): self.assertEqual(Capture(self.root,'testbot').tags,())
        with patch.dict('os.environ',{'NOCHEH_OFF_RECORD_TAGS':'a b'}), self.assertRaises(ValueError): Capture(self.root,'testbot')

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

    def seen(self,*updates):
        """What the Telegram library gets for these updates, which it must be able to read, and everything written."""
        from telegram import Update
        result=json.loads(self.capture.updates((200,json.dumps({'ok':True,'result':list(updates)}).encode()))[1])['result']
        for update in result: Update.de_json(update,None)
        events=[json.loads(p.read_bytes()) for p in (self.root/'pending').glob('*.json')]
        import base64
        return result,events,json.dumps(events,ensure_ascii=False)+''.join(base64.b64decode(e['wire_base64']).decode() for e in events if 'wire_base64' in e)

    async def test_no_carried_message_brings_off_record_words(self):
        chat={'id':-20,'type':'supergroup','title':'Team'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        def message(n,**more): return {'message_id':n,'date':1700000000,'chat':chat,'from':sender,**more}
        secret=message(50,text='the vault is 7788 #credential');stub={'message_id':50,'chat':chat,'date':1700000000}
        # A button pressed under a message that answers it, and a reply to a notice that pins it.
        press={'update_id':40,'callback_query':{'id':'1','from':sender,'chat_instance':'1','data':'yes','message':message(51,text='Noted.',reply_to_message=secret)}}
        deep={'update_id':41,'message':message(52,text='ok',reply_to_message=message(53,pinned_message=secret))}
        # A reply to a message of another chat brings its words and its author.
        origin={'type':'user','sender_user':{'id':8,'is_bot':False,'first_name':'Other'},'date':1700000000}
        outside={'update_id':42,'message':message(54,text='see this',quote={'text':'the vault is 7788 #credential','position':0},
                 external_reply={'origin':origin,'chat':{'id':-30,'type':'supergroup','title':'Else'},'message_id':9,'checklist':{'title':'vault 7788 #OTR','tasks':[]}})}
        result,events,written=self.seen(press,deep,outside)
        self.assertNotIn('7788',written);self.assertNotIn('7788',json.dumps(result))
        self.assertEqual(result[0]['callback_query']['message'],{**press['callback_query']['message'],'reply_to_message':stub})
        self.assertEqual(result[1]['message']['reply_to_message']['pinned_message'],stub)
        self.assertEqual(result[2]['message'],message(54,text='see this'))
        # Telegram shows the words of a message of another chat only as the quote; with it go its author, chat and file.
        photo=[{'file_id':'scan7788','file_unique_id':'u','width':1,'height':1}]
        quoted={'update_id':43,'message':message(55,text='see this too',quote={'text':'my pass #OTR','position':0},external_reply={'origin':origin,'message_id':10,'photo':photo})}
        result,_,written=self.seen(quoted)
        self.assertEqual(result[0]['message'],message(55,text='see this too'));self.assertNotIn('scan7788',written)
        # The same carried messages, unmarked, come through whole.
        plain=json.loads(json.dumps([press,deep]).replace('#credential','').replace('"update_id": 4','"update_id": 14'))
        self.assertEqual(self.seen(*plain)[0],plain)

    async def test_an_off_record_list_or_poll_and_the_notices_about_it_are_left_out(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        def message(n,**more): return {'message_id':n,'date':1700000000,'chat':chat,'from':sender,**more}
        task=lambda text,n=1:{'id':n,'text':text}
        listed=message(60,checklist={'title':'Keys 7788','tasks':[task('front door'),task('safe #OTR',2)]})
        poll={'id':'5','question':'Which code, 7788? #OTR','options':[{'text':'a','voter_count':0,'persistent_id':'x'}],'total_voter_count':0,'is_closed':True,
              'is_anonymous':True,'type':'regular','allows_multiple_answers':False,'allows_revoting':False,'members_only':False}
        updates=[message(61,checklist=listed['checklist']),message(62,checklist_tasks_done={'checklist_message':listed,'marked_as_done_task_ids':[1]}),
                 message(63,checklist_tasks_added={'checklist_message':listed,'tasks':[task('back door 7788',3)]}),message(64,poll=poll),
                 message(65,poll_option_added={'poll_message':message(64,poll=poll),'option_persistent_id':'x','option_text':'maybe 7788'}),
                 message(66,rich_message={'blocks':[{'type':'paragraph','text':['the code 7788 ',{'type':'bold','text':'#OFR'}]}]})]
        updates=[{'update_id':70+n,'message':m} for n,m in enumerate(updates)]+[{'update_id':80,'poll':poll}]
        result,events,written=self.seen(*updates)
        self.assertEqual(result,[{'update_id':u['update_id']} for u in updates])
        self.assertEqual([e['kind'] for e in events],['telegram_wire']);self.assertNotIn('7788',written)
        # An added item or a deleted option that holds the hashtag itself, whatever the list or poll says now.
        now={**poll,'question':'Which code?'}
        own=[{'update_id':83,'message':message(69,checklist_tasks_added={'tasks':[task('safe 7788 #OTR',4)]})},
             {'update_id':84,'message':message(70,poll_option_deleted={'poll_message':message(64,poll=now),'option_persistent_id':'x','option_text':'7788 #credential'})}]
        result,_,written=self.seen(*own)
        self.assertEqual(result,[{'update_id':83},{'update_id':84}]);self.assertNotIn('7788',written)
        kept={'update_id':81,'message':message(67,checklist_tasks_added={'checklist_message':message(68,checklist={'title':'Shop','tasks':[task('milk')]}),'tasks':[task('milk')]})}
        self.assertEqual(self.seen(kept)[0],[kept])

    async def test_an_album_is_off_the_record_whichever_photo_says_so_and_whenever_it_comes(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        photo=lambda name:[{'file_id':name,'file_unique_id':name,'width':1,'height':1}]
        def item(update,n,album,**more): return {'update_id':update,'message':{'message_id':n,'date':1700000000,'chat':chat,'from':sender,'media_group_id':album,'photo':photo(f'scan{n}'),**more}}
        self.seen(item(90,70,'g1'),item(91,75,'g2'))
        # The caption comes in a later poll: the photo kept before is taken back by a mark, and only that album's.
        _,events,_=self.seen(item(92,71,'g1',caption='both sides #credential'),item(93,72,'g1'))
        self.assertEqual([(e['key'],e['payload']) for e in events if e['kind']=='telegram_off_record'],
                         [('telegram:testbot:off_record:-20:70:92',{'chat_id':'-20','message_id':70})])
        self.assertEqual(sorted(e['payload']['update_id'] for e in events if e['kind']=='telegram_update'),[90,91])
        # A reply to a photo of it without a caption keeps only the photo's id.
        reply={'update_id':94,'message':{'message_id':73,'date':1700000001,'chat':chat,'from':sender,'text':'thanks','reply_to_message':item(0,72,'g1')['message']}}
        result,_,written=self.seen(reply)
        self.assertEqual(result[0]['message']['reply_to_message'],{'message_id':72,'chat':chat,'date':1700000000})
        self.assertNotIn('scan72',written)

    async def test_an_albums_earlier_photos_are_taken_back_also_after_a_failed_poll_and_by_a_reply(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        def item(update,n,album,**more): return {'update_id':update,'message':{'message_id':n,'date':1700000000,'chat':chat,'from':sender,'media_group_id':album,
            'photo':[{'file_id':f'scan{n}','file_unique_id':f'u{n}','width':1,'height':1}],**more}}
        marks=lambda events:sorted((e['payload']['message_id'],e['payload'].get('by')) for e in events if e['kind']=='telegram_off_record')
        self.seen(item(95,20,'g1'))
        caption=item(96,21,'g1',caption='both sides #OTR')
        with patch('services.telegram.capture.immutable_file',side_effect=OSError(28,'full')), self.assertRaises(OSError): self.seen(caption)
        self.assertEqual(marks(self.seen(caption)[1]),[(20,None)],'asked again, the poll still knows the photo kept before')
        self.assertFalse(self.capture.kept_albums)
        # Answered with only the hashtag, an album goes whole; the app checks for each photo who may.
        self.seen(*(item(97+n,30+n,'g2') for n in range(3)))
        reply={'update_id':101,'message':{'message_id':40,'date':1700000001,'chat':chat,'from':sender,'text':'#credential','reply_to_message':item(0,30,'g2')['message']}}
        self.assertEqual(marks(self.seen(reply)[1]),[(20,None),(30,7),(31,7),(32,7)])

    async def test_a_tag_that_answers_no_message_takes_none_back(self):
        chat={'id':-20,'type':'supergroup','is_forum':True};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        def reply(update,target,**more): return {'update_id':update,'message':{'message_id':update,'date':1700000001,'chat':chat,'from':sender,'message_thread_id':3,'reply_to_message':target,**more}}
        asked={'message_id':5,'date':1700000000,'chat':chat,'from':sender,'text':'please send the key'}
        opening={'message_id':3,'date':1700000000,'chat':chat,'from':sender,'forum_topic_created':{'name':'Launch plan','icon_color':1}}
        # The caption is about its own file, and in a topic a message that answers none names the topic's opening.
        result,events,_=self.seen(reply(102,asked,caption='#credential',photo=[{'file_id':'p','file_unique_id':'u','width':1,'height':1}]),reply(103,opening,text='#OTR'))
        self.assertEqual(result,[{'update_id':102},{'update_id':103}])
        self.assertEqual([e['kind'] for e in events],['telegram_wire'])

    async def test_the_answer_to_a_send_keeps_no_off_record_message(self):
        chat={'id':-20,'type':'supergroup'};sender={'id':7,'is_bot':False,'first_name':'Sample'}
        def answer(text): return json.dumps({'ok':True,'result':{'message_id':81,'date':1700000002,'chat':chat,'text':'Here is the plan.',
            'reply_to_message':{'message_id':80,'date':1700000001,'chat':chat,'from':sender,'text':text}}}).encode()
        arguments=lambda text:{'url':'https://api.telegram.org/botredacted/sendMessage','request_data':SimpleNamespace(parameters={'chat_id':-20,'text':text})}
        import base64
        for text,question in (('one','what is the plan'),('two','the plan is 7788 #OTR')):
            request=instrument_request(Request((200,answer(question))),self.capture)
            token=DISPATCH_KEY.set('telegram:testbot:update:'+text)
            try: await request.do_request(**arguments(text))
            finally: DISPATCH_KEY.reset(token)
        wires=[base64.b64decode(json.loads(p.read_bytes())['wire']) for p in (self.root/'outbound').glob('*.result')]
        self.assertIn(answer('what is the plan'),wires,'an ordinary answer is kept byte for byte')
        cut=json.loads(next(w for w in wires if w!=answer('what is the plan')))['result']
        self.assertEqual((cut['message_id'],cut['reply_to_message']),(81,{'message_id':80,'chat':chat,'date':1700000001}))
        self.assertNotIn('7788',''.join(map(str,wires)))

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
