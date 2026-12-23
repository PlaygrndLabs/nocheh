import gzip
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from tools.operations.archive.archive import desktop_places, desktop_records, desktop_topics, digest, media_path, message_text
from . import archive_tools


class ArchiveTests(unittest.TestCase):
    def test_slow_context_reads_can_finish_without_extending_normal_archive_reads(self):
        def slow_read(request,timeout):
            if timeout < 30: raise TimeoutError()
            return io.BytesIO(b'{"text":"Synthetic context"}')
        token=archive_tools.ARCHIVE_CREDENTIAL.set('signed-synthetic-credential')
        try:
            with patch.object(archive_tools,'_PROCESS_CREDENTIAL',None),patch('urllib.request.urlopen',side_effect=slow_read) as network:
                self.assertEqual(archive_tools.request('/v1/context/prepare',{'text':'Synthetic context'}),{'text':'Synthetic context'})
                self.assertEqual(network.call_args.kwargs['timeout'],60)
                self.assertEqual(archive_tools.request('/v1/memory/longterm/context',{}),{'text':'Synthetic context'})
                self.assertEqual(network.call_args.kwargs['timeout'],60)
                with self.assertRaises(TimeoutError): archive_tools.request('/v1/search?q=synthetic')
                self.assertEqual(network.call_args.kwargs['timeout'],15)
        finally: archive_tools.ARCHIVE_CREDENTIAL.reset(token)

    def test_telegram_entities_and_supplied_media_roundtrip_without_rewriting(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'voice.ogg').write_bytes(b'OggS\x00\xff')
            document={'id':100,'type':'private_supergroup','name':'Example','messages':[
                {'id':1,'type':'message','date':'2026-09-06T12:00:00','text':['Aws ',{'type':'bold','text':'pass: 123456'},'\r\n😃  '],'file':'voice.ogg','media_type':'voice_message'},
                {'id':2,'type':'service','action':'join_group','actor':'Someone','text':''},
                {'id':3,'type':'message','text':'missing','file':'missing.ogg'},
            ]}
            records=list(desktop_records(document,root,scope='-100123'))
            self.assertEqual(records,list(desktop_records(document,root,scope='-100123')))
            self.assertEqual(records[0][0]['event']['text'],'Aws pass: 123456\r\n😃  ')
            self.assertEqual(records[0][0]['event']['payload']['message'],document['messages'][0])
            self.assertEqual(records[0][1][0][1].read_bytes(),b'OggS\x00\xff')
            self.assertEqual(records[1][0]['event']['payload']['message']['action'],'join_group')
            self.assertEqual(records[2][0]['artifacts'][0]['state'],'failed')
            self.assertEqual(list(desktop_records(document,root))[0][0]['event']['scope'],'desktop:private_supergroup:100')

    def test_an_exported_to_do_list_carries_its_title_and_items_as_text(self):
        todo={'title':['Weekly ',{'type':'bold','text':'plan'}],'others_can_append':True,'others_can_complete':True,
              'answers':[{'text':'Write the draft','id':1},{'text':'','id':2},{'text':'Send the invoice','id':3}]}
        messages=[
            {'id':1,'type':'message','text':'','todo_list':todo},
            {'id':2,'type':'service','action':'todo_completions','actor':'Someone','completed':[1],'incompleted':[],'text':''},
            {'id':3,'type':'message','text':'plain words','todo_list':todo},
            {'id':4,'type':'message','text':''},
        ]
        document={'id':100,'type':'private_supergroup','name':'Lists','messages':messages}
        events=[record['event'] for record,_ in desktop_records(document,Path('.'),scope='-100100')]
        self.assertEqual(events[0]['text'],'Weekly plan\n- Write the draft\n- Send the invoice','no box: an export does not say which items are done')
        self.assertEqual(events[0]['payload']['message'],messages[0],'the exported message itself is unchanged')
        self.assertEqual([event['text'] for event in events[1:]],['','plain words',''])

    def test_an_off_record_message_is_never_imported(self):
        messages=[
            {'id':1,'type':'message','text':'kept'},
            {'id':2,'type':'message','text':['between us ',{'type':'hashtag','text':'#OTR'}]},
            {'id':3,'type':'message','text':'#otr'},
            {'id':4,'type':'message','text':'#OTRs is a longer tag'},
        ]
        document={'id':100,'type':'private_supergroup','name':'Quiet','messages':messages}
        self.assertEqual([record['event']['source_id'] for record,_ in desktop_records(document,Path('.'),scope='-100100')],['1','4'])
        # The owner's own list decides (ADR-0455).
        self.assertEqual([record['event']['source_id'] for record,_ in desktop_records(document,Path('.'),scope='-100100',tags=('OTRs',))],['1','2','3'])

    def test_an_export_leaves_out_what_the_live_door_would(self):
        from tools.operations.archive.archive import off_record_messages
        row=lambda n,text='',at=100,sender='user1',**more:{'id':n,'type':'message','date':'d','date_unixtime':str(at),'from_id':sender,'text':text,**more}
        out=lambda *messages:[messages[i]['id'] for i in sorted(off_record_messages(list(messages),('OTR',)))]
        # An album is one sender's files of one moment side by side; its caption can be on any of them.
        self.assertEqual(out(row(1,photo='a'),row(2,'#OTR',photo='b'),row(3,file='c'),row(4,photo='d',at=101),row(5,photo='e')),[1,2,3])
        self.assertEqual(out(row(1,photo='a',sender='user2'),row(2,'#OTR',photo='b'),row(3,'its own words',photo='c'),row(4,photo='d')),[2])
        self.assertEqual(out(row(1,photo='a'),row(2,'#OTR')),[2],'words are no album')
        # A reply of nothing but the tag takes the message it answers with it.
        self.assertEqual(out(row(1,'code 12'),row(2,'fine'),row(3,'#otr',reply_to_message_id=1)),[1,3])
        self.assertEqual(out(row(1,'code 12'),row(2,'mine #OTR',reply_to_message_id=1),row(3,'#OTR',reply_to_message_id=1,reply_to_peer_id='channel5')),[2,3])
        # An answered photo goes with its album; a file is what its own caption is about; a topic's opening is no answer.
        self.assertEqual(out(row(1,photo='a'),row(2,photo='b'),row(3,photo='c',at=101),row(4,'#OTR',reply_to_message_id=1)),[1,2,4])
        self.assertEqual(out(row(1,'send the key'),row(2,'#OTR',reply_to_message_id=1,file='key.pem')),[2])
        opening={'id':3,'type':'service','action':'topic_created','title':'Launch plan','text':''}
        self.assertEqual(out(opening,row(4,'hello',reply_to_message_id=3),row(5,'#otr',reply_to_message_id=3)),[5])
        # The words of a poll or list count, and so do the notices of what was added to it.
        todo=lambda *items:{'title':'Plan','answers':[{'text':item,'id':n} for n,item in enumerate(items)]}
        added={'id':9,'type':'service','action':'todo_append_tasks','items':[{'text':'the code','id':3}],'text':''}
        self.assertEqual(out(row(1,todo_list=todo('call','x #OTR')),added,row(2,poll={'question':'q','answers':[{'text':'#OTR'}]})),[1,9,2])
        self.assertEqual(out(row(1,todo_list=todo('call')),added),[])
        gone={'id':10,'type':'service','action':'poll_delete_answer','option':'code 12 #OTR','text':''}
        self.assertEqual(out(row(1,todo_list=todo('call')),{**added,'items':[{'text':'code 12 #OTR','id':3}]},gone),[9,10],'the list or poll no longer holds it')
        self.assertEqual(off_record_messages(['not a message',row(1,'#OTR')],('OTR',)),{1})

    def test_forum_topics_follow_reply_chains_to_their_topic_created_message(self):
        messages=[
            {'id':1,'type':'service','action':'migrate_from_group'},
            {'id':3,'type':'service','action':'topic_created','title':'tests'},
            {'id':4,'type':'message','text':'in tests','reply_to_message_id':3},
            {'id':5,'type':'message','text':'General has no reply link'},
            {'id':6,'type':'message','text':'reply in General','reply_to_message_id':5},
            {'id':7,'type':'message','text':'reply in tests','reply_to_message_id':4},
            {'id':8,'type':'message','text':'target outside the export','reply_to_message_id':2},
            {'id':9,'type':'message','text':'loop','reply_to_message_id':10},
            {'id':10,'type':'message','text':'loop','reply_to_message_id':9},
            {'id':11,'type':'message','text':'odd link','reply_to_message_id':[3]},
        ]
        self.assertEqual(desktop_topics(messages),{3:3,4:3,7:3})
        self.assertEqual(desktop_topics([m for m in messages if m['id']!=3]),{},'no topics without a topic_created message')
        document={'id':100,'type':'private_supergroup','name':'Forum','messages':messages}
        records=[record['event'] for record,_ in desktop_records(document,Path('.'),scope='-100100')]
        self.assertEqual([event['payload'].get('topic_id') for event in records],[None,3,3,None,None,3,None,None,None,None])
        self.assertEqual(records[2]['payload']['message'],messages[2],'the exported message itself is unchanged')

    def test_a_message_says_what_its_sender_sent_around_it(self):
        def message(user,at,text,**fields): return {'type':'message','from_id':user,'date_unixtime':str(at),'text':text,**fields}
        messages=[message('user1',10,'Three beds'),message('user1',10,''),message('user1',10,''),message('user2',10,''),message('user1',11,'Caf\u00e9  is\nopen'),
            message('user1',11,['Cafe\u0301 ',{'type':'bold','text':'is'},' open']),{'type':'service','actor_id':'user1','date_unixtime':'12','action':'pin_message','text':''},{'type':'message','text':'no time'}]
        places=desktop_places(messages);words=[words for _,words in places[0]['row']]
        self.assertEqual([place['place'] for place in places],[0,1,2,0,3,4,5,0],'each in the row of its sender')
        self.assertEqual([sent for sent,_ in places[0]['row']],[10,10,10,11,11,12]);self.assertTrue(all(places[index]['row'] is places[0]['row'] for index in (1,2,4,5,6)))
        self.assertEqual([len(set(words)),words[1],words[3]],[3,words[2],words[4]],'the same words, however they are written')
        self.assertEqual([len(places[3]['row']),places[7]['row']],[1,[]],'and an old export gives no such time')
        # Further apart no two are taken for each other, and a row is never longer than the archive takes.
        self.assertEqual([place['place'] for place in desktop_places([message('user1',at,'Yes') for at in (10,16,24,23)])],[0,1,1,0],'a row is in the order of time')
        self.assertEqual([place['place'] for place in desktop_places([message('user1',10,'') for _ in range(101)])],[*range(100),0])
        # Nothing off the record is counted: its place would say that it was there.
        document={'id':100,'type':'private_group','name':'Garden club','messages':[{'id':1,**message('user1',10,'Water #OTR')},{'id':2,**message('user1',10,'Water')}]}
        self.assertEqual([record['export'] for record,_ in desktop_records(document,Path('.'),scope='-100')],[{'row':[[10,digest('Water')[:16]]],'place':0,'emojis':{}}])

    def test_a_custom_emoji_goes_by_the_plain_one_its_picture_stands_for(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'stickers').mkdir()
            def picture(name,title): (root/'stickers'/name).write_bytes(gzip.compress(json.dumps({'v':'5.5.7','nm':title,'layers':[]}).encode(),mtime=0))
            for name,title in (('leaf.tgs','Comp 1'),('leaf (1).tgs','Comp 1'),('tick.tgs','\u2705'),('heart.tgs','\u2764\ufe0f'),('words.tgs','\u2705 done'),('none.tgs',None)): picture(name,title)
            (root/'stickers'/'still.webp').write_bytes(b'RIFF\x00\x00\x00\x00WEBP')
            def on(*names): return [{'type':'custom_emoji','count':1,'document_id':name,'recent':[]} for name in names]
            messages=[{'id':1,'type':'message','text':['Planted ',{'type':'custom_emoji','text':'\U0001f331','document_id':'stickers/leaf.tgs'}],
                       'text_entities':[{'type':'plain','text':'Planted '},{'type':'custom_emoji','text':'\U0001f331','document_id':'stickers/leaf.tgs'}]},
                      {'id':2,'type':'message','text':'Watered','reactions':[{'type':'emoji','emoji':'\U0001f44d','count':1,'recent':[]},*on('stickers/leaf (1).tgs','stickers/tick.tgs','stickers/heart.tgs')]},
                      {'id':3,'type':'message','text':'Weeded','reactions':on('stickers/words.tgs','stickers/none.tgs','stickers/still.webp','stickers/lost.tgs','../outside.tgs','(File not included)',7)}]
            document={'id':100,'type':'private_group','name':'Garden club','messages':messages}
            emojis=[record['export']['emojis'] for record,_ in desktop_records(document,root,scope='-100')]
            self.assertEqual(emojis,[{},{'stickers/leaf (1).tgs':'\U0001f331','stickers/tick.tgs':'\u2705','stickers/heart.tgs':'\u2764\ufe0f'},{}],
                'by the message that uses the same picture, else by the name the picture has for itself')

    def test_import_media_cannot_escape_export_directory_through_paths_or_symlinks(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);(root/'escape').symlink_to('/etc')
            for path in ('../outside','/etc/passwd','escape/passwd'):
                with self.assertRaises(ValueError): media_path(root,path)

    def test_archive_requests_require_a_bound_scope(self):
        with patch.object(archive_tools,'_PROCESS_CREDENTIAL',None),patch('urllib.request.urlopen') as network:
            with self.assertRaisesRegex(RuntimeError,'archive_scope_not_bound'):archive_tools.request('/v1/memory/longterm/context',{})
            network.assert_not_called()


if __name__=='__main__': unittest.main()
