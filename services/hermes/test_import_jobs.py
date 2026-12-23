import contextlib
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock
from tools.operations.archive import import_job
from tools.operations.archive.import_job import inspect, run


class FakeArchive:
    def __init__(self): self.records = {}; self.files = {}; self.fail = False; self.reviews=[]
    def call(self, path, body):
        if path == '/v1/memory/reviews': self.reviews.extend(body['event_ids']);return {}
        if path == '/v1/import':
            key = body['event']['key']
            duplicate = key in self.records
            self.records[key] = body
            return {'duplicate': duplicate}
        if self.fail:
            self.fail = False
            raise RuntimeError('simulated_disconnect')
        self.files[path] = body
        return {}


class ImportJobTests(unittest.TestCase):
    def prepare(self, folder):
        root=Path(folder); upload=root/'upload'; upload.mkdir()
        document={'id':42,'type':'private_group','name':'Fixture', 'messages':[
            {'id':1,'type':'message','date':'2021-03-03T09:00:00','date_unixtime':'1614765600','text':'Original  متن\r\n  ','file':'photo.bin'},
            {'id':2,'type':'message','date':'2026-10-09T09:00:00','date_unixtime':'1791536400','text':'Second','file':'not supplied'}]}
        original=json.dumps(document,ensure_ascii=False,indent=2).encode()
        (upload/'result.json').write_bytes(original); (upload/'photo.bin').write_bytes(b'\x00\xffphoto')
        preview=inspect(root); (root/'job.json').write_text(json.dumps({'preview':preview}))
        return root,original

    def test_preview_missing_files_retry_and_exact_original_export(self):
        with tempfile.TemporaryDirectory() as folder:
            root,original=self.prepare(folder); preview=inspect(root)
            self.assertEqual(preview['missing_files'],1)
            self.assertEqual(preview['supplied_files'],1)
            self.assertEqual(preview['chats'][0]['scope'],'desktop:private_group:42')
            # The range is in UTC.
            self.assertEqual((preview['first_at'],preview['last_at']),('2021-03-03T10:00:00Z','2026-10-09T09:00:00Z'))
            self.assertEqual(preview['chats'][0]['first_at'],preview['first_at'])
            api=FakeArchive();api.fail=True
            with self.assertRaises(RuntimeError): run(root,{},api=api)
            with contextlib.redirect_stdout(io.StringIO()): result=run(root,{},api=api)
            self.assertEqual(result['telegram_replies'],0)
            self.assertEqual(len(api.records),3)  # Batch manifest + two originals.
            with contextlib.redirect_stdout(io.StringIO()): result=run(root,{},api=api)
            self.assertEqual(result['duplicates'],2)
            import base64
            self.assertIn(original,[base64.b64decode(v['bytes_base64']) for v in api.files.values()])
            texts=[r['event']['text'] for r in api.records.values()]
            self.assertIn('Original  متن\r\n  ',texts)

    def test_preview_counts_voice_notes_videos_their_minutes_and_images(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder); upload=root/'upload'; (upload/'voice_messages').mkdir(parents=True)
            (upload/'voice_messages/audio_1.ogg').write_bytes(b'OggS synthetic')
            document={'id':42,'type':'private_group','name':'Fixture','messages':[
                {'id':1,'type':'message','date':'2026-10-09T09:00:00','text':'','file':'voice_messages/audio_1.ogg',
                 'media_type':'voice_message','mime_type':'audio/ogg','duration_seconds':75},
                {'id':2,'type':'message','date':'2026-10-09T09:01:00','text':'','file':'(File not included. Change data exporting settings to download.)',
                 'media_type':'voice_message','duration_seconds':40},
                {'id':3,'type':'message','date':'2026-10-09T09:02:00','text':'Synthetic text','photo':'photos/a.jpg'},
                {'id':4,'type':'message','date':'2026-10-09T09:03:00','text':'','file':'stickers/s.webp','media_type':'sticker','mime_type':'image/webp'},
                {'id':5,'type':'message','date':'2026-10-09T09:04:00','text':'','file':'files/scan.png','mime_type':'image/png',
                 'thumbnail':'files/scan.png_thumb.jpg'},
                {'id':6,'type':'message','date':'2026-10-09T09:05:00','text':'Synthetic talk','file':'video_files/clip.mp4',
                 'media_type':'video_file','mime_type':'video/mp4','duration_seconds':130,'thumbnail':'video_files/clip.mp4_thumb.jpg'},
                {'id':7,'type':'message','date':'2026-10-09T09:06:00','text':'','file':'(File not included. Change data exporting settings to download.)',
                 'media_type':'video_file','mime_type':'video/mp4','duration_seconds':600},
                # Audio and pictures sent as plain files are read as what they are; a preview picture never is (ADR-0420).
                {'id':8,'type':'message','date':'2026-10-09T09:07:00','text':'','file':'files/talk.m4a','mime_type':'audio/mp4','duration_seconds':20},
                {'id':9,'type':'message','date':'2026-10-09T09:08:00','text':'','file':'files/IMG_0001.HEIC'},
                {'id':10,'type':'message','date':'2026-10-09T09:09:00','text':'','file':'files/report.txt','mime_type':'text/plain'}]}
            for name in ('photos/a.jpg','stickers/s.webp','files/scan.png','files/scan.png_thumb.jpg','video_files/clip.mp4',
                         'files/talk.m4a','files/IMG_0001.HEIC','files/report.txt'):
                (upload/name).parent.mkdir(parents=True,exist_ok=True); (upload/name).write_bytes(b'synthetic image')
            (upload/'result.json').write_text(json.dumps(document))
            preview=inspect(root)
            self.assertEqual((preview['voice_notes'],preview['voice_seconds']),(2,95),'a voice note without its file is not transcribed')
            self.assertEqual(preview['image_files'],3,'a photo and two image files are read; a sticker, a video and a preview picture are not')
            self.assertEqual((preview['videos'],preview['video_seconds']),(1,130),'a video’s speech is transcribed when its file is included')
            self.assertEqual(preview['summary_files'],3,'a document, an audio file and a video may get a summary; voice notes and pictures never do')

    def test_zip_paths_symlinks_and_duplicate_members_are_rejected(self):
        for name,symlink in [('../escape.json',False),('/absolute.json',False),('symlink',True)]:
            with self.subTest(name=name),tempfile.TemporaryDirectory() as folder:
                root=Path(folder);(root/'upload').mkdir()
                with zipfile.ZipFile(root/'upload/export.zip','w') as archive:
                    member=zipfile.ZipInfo(name)
                    if symlink:member.external_attr=0o120777<<16
                    archive.writestr(member,'{}')
                with self.assertRaises(ValueError):inspect(root)

    def test_export_edit_after_preview_is_rejected_before_archive_calls(self):
        with tempfile.TemporaryDirectory() as folder:
            root,_=self.prepare(folder);(root/'upload/result.json').write_text('{}')
            api=FakeArchive()
            with self.assertRaisesRegex(ValueError,'integrity'):run(root,{},api=api)
            self.assertFalse(api.records)

    def test_bounded_batches_resume_same_sources_and_learning_waits_for_all_bytes(self):
        with tempfile.TemporaryDirectory() as folder,contextlib.redirect_stdout(io.StringIO()):
            root,_=self.prepare(folder);metadata=json.loads((root/'job.json').read_text())
            metadata['review_approved']=True;(root/'job.json').write_text(json.dumps(metadata))
            api=FakeArchive()
            first=run(root,{},api=api,limit=1)
            self.assertEqual(first['completed'],1);self.assertFalse(first['complete']);self.assertEqual(api.reviews,[])
            # A lost checkpoint can replay capture; its source identities do not change.
            replay=run(root,{},api=api,limit=1)
            self.assertEqual(replay['duplicates'],1);self.assertEqual(len(api.records),2)
            second=run(root,{},after=1,api=api,limit=1,duplicates=replay['duplicates'])
            self.assertEqual(second['completed'],2);self.assertEqual(second['learning_after'],1);self.assertFalse(second['complete'])
            final=run(root,{},after=2,api=api,limit=1,duplicates=second['duplicates'],learning_after=1)
            self.assertTrue(final['complete']);self.assertEqual(final['telegram_replies'],0)
            self.assertEqual(len(set(api.reviews)),2);self.assertEqual(len(api.records),3)
            for kwargs in ({'limit':101},{'after':3},{'learning_after':-1},{'duplicates':-1}):
                clean=FakeArchive()
                with self.assertRaises(ValueError):run(root,{},api=clean,**kwargs)
                self.assertFalse(clean.records)

    def test_a_message_the_archive_holds_counts_as_a_duplicate_and_takes_no_files(self):
        with tempfile.TemporaryDirectory() as folder,contextlib.redirect_stdout(io.StringIO()):
            root,_=self.prepare(folder);api=FakeArchive();store=api.call
            def held(path,body):
                result=store(path,body)
                return {**result,'duplicate':True,'held':True,'live_copy':True} if path=='/v1/import' and body['event'].get('source_id')=='1' else result
            api.call=held;result=run(root,{},api=api)
            self.assertEqual((result['completed'],result['duplicates']),(2,1))
            supplied=[a['id'] for record in api.records.values() for a in record['artifacts'] if a['kind']!='telegram_export' and a['state']=='pending']
            self.assertEqual(len(supplied),1);self.assertNotIn(f'/v1/artifacts/{supplied[0]}/bytes',api.files)

    def test_export_is_parsed_once_and_sent_once_in_parts(self):
        with tempfile.TemporaryDirectory() as folder,contextlib.redirect_stdout(io.StringIO()):
            root,original=self.prepare(folder);api=FakeArchive()
            parsed=mock.Mock(wraps=import_job.desktop_records)
            with mock.patch.object(import_job,'EXPORT_PART',100),mock.patch.object(import_job,'desktop_records',parsed):
                first=run(root,{},api=api,limit=1)
                sent=dict(api.files)
                second=run(root,{},after=1,api=api,limit=1,duplicates=first['duplicates'])
            self.assertTrue(second['complete']);self.assertEqual(parsed.call_count,1)
            manifest=next(r for r in api.records.values() if r['event']['kind']=='import_manifest')
            parts=[a for a in manifest['artifacts'] if a['kind']=='telegram_export']
            self.assertEqual(len(parts),-(-len(original)//100))
            self.assertEqual([a['metadata']['part'] for a in parts],list(range(1,len(parts)+1)))
            import base64
            self.assertEqual(b''.join(base64.b64decode(sent[f"/v1/artifacts/{a['id']}/bytes"]['bytes_base64']) for a in parts),original)
            # The second batch sends only its own message's files.
            self.assertFalse([path for path in api.files if path not in sent])
            self.assertTrue(all(api.files[path] is sent[path] for path in sent))

    def test_an_off_record_message_is_in_nothing_the_import_keeps(self):
        import base64
        with tempfile.TemporaryDirectory() as folder,contextlib.redirect_stdout(io.StringIO()):
            root=Path(folder);upload=root/'upload';upload.mkdir()
            message=lambda n,text,**more:{'id':n,'type':'message','date':'2026-10-09T09:00:00','date_unixtime':str(1791536400+n),'text':text,**more}
            document={'chats':{'list':[{'id':42,'type':'private_group','name':'Fixture','messages':[
                message(1,'First'),message(2,['door code 7788 ',{'type':'hashtag','text':'#credential'}],file='door.txt'),message(3,'Last #plain')]}]},
                'left_chats':{'list':[{'id':43,'type':'private_group','name':'Left','messages':[message(4,'old code 5566 #OFR'),message(5,'Bye')]}]}}
            raw=json.dumps(document).encode()
            (upload/'result.json').write_bytes(raw);(upload/'door.txt').write_bytes(b'door notes')
            preview=inspect(root)
            self.assertEqual((preview['messages'],preview['off_record_messages'],preview['off_record_tags']),(2,1,['OTR','OFR','credential']),
                'a chat the owner left is not imported, so it counts for nothing')
            self.assertEqual((preview['supplied_files'],preview['chats'][0]['messages'],preview['last_at']),(0,2,'2026-10-09T09:00:03Z'))
            (root/'job.json').write_text(json.dumps({'preview':preview}))
            api=FakeArchive();result=run(root,{},api=api)
            self.assertEqual(result['completed'],2)
            stored=b''.join(base64.b64decode(v['bytes_base64']) for v in api.files.values())
            for words in (b'7788',b'5566',b'door notes'): self.assertNotIn(words,stored+json.dumps(api.records).encode())
            kept=json.loads(stored)
            self.assertEqual([m['id'] for m in kept['chats']['list'][0]['messages']+kept['left_chats']['list'][0]['messages']],[1,3,5])
            manifest=next(r for r in api.records.values() if r['event']['kind']=='import_manifest')
            import hashlib
            self.assertEqual(manifest['artifacts'][0]['metadata']['sha256'],hashlib.sha256(stored).hexdigest(),'the hash is of the kept export')
            # Marked messages of a left chat alone cut the kept export too.
            (root/'records.jsonl').unlink();left=inspect(root,tags=('OFR',));(root/'job.json').write_text(json.dumps({'preview':left}))
            self.assertEqual((left['messages'],left['off_record_messages'],left['export_cut']),(3,0,True))
            part=FakeArchive();run(root,{},api=part)
            self.assertNotIn(b'5566',b''.join(base64.b64decode(v['bytes_base64']) for v in part.files.values()))
            # The same file under other tags is another import, whose kept export never clashes with the first one's.
            (root/'records.jsonl').unlink()
            everything=inspect(root,tags=());(root/'job.json').write_text(json.dumps({'preview':everything}))
            self.assertEqual((everything['messages'],everything['off_record_messages']),(3,0))
            again=FakeArchive();run(root,{},api=again)
            second=next(r for r in again.records.values() if r['event']['kind']=='import_manifest')
            self.assertNotEqual(second['event']['key'],manifest['event']['key'])
            self.assertIn(raw,[base64.b64decode(v['bytes_base64']) for v in again.files.values()],'with nothing marked, the export is kept as it is')

    def test_a_message_that_was_removed_is_in_nothing_a_later_import_keeps(self):
        import base64
        from tools.operations.archive.archive import desktop_objects
        with tempfile.TemporaryDirectory() as folder,contextlib.redirect_stdout(io.StringIO()):
            root=Path(folder);upload=root/'upload';upload.mkdir()
            message=lambda n,text,**more:{'id':n,'type':'message','date':'2026-10-09T09:00:00','date_unixtime':str(1791536400+n),'text':text,**more}
            (upload/'result.json').write_text(json.dumps({'id':42,'type':'private_group','name':'Fixture','messages':[
                message(1,'First'),message(2,'key 7788',file='key.txt'),message(3,'Last')]}))
            (upload/'key.txt').write_bytes(b'key notes')
            gone=desktop_objects('private_group','42',{'id':2})
            preview=inspect(root,gone=gone|{'e'*64})
            self.assertEqual((preview['messages'],preview['off_record_messages'],preview['export_cut'],preview['supplied_files'],len(preview['removed'])),(2,1,True,0,1))
            self.assertNotIn('removed',inspect(root,gone={'e'*64}),'an import names only what its own export holds')
            (root/'job.json').write_text(json.dumps({'preview':preview}))
            api=FakeArchive();self.assertEqual(run(root,{},api=api)['completed'],2)
            stored=b''.join(base64.b64decode(v['bytes_base64']) for v in api.files.values())
            for words in (b'7788',b'key notes'): self.assertNotIn(words,stored+json.dumps(api.records).encode())
            self.assertEqual([m['id'] for m in json.loads(stored)['messages']],[1,3])

    def test_an_import_begun_before_the_tags_were_a_setting_goes_on_as_it_began(self):
        with tempfile.TemporaryDirectory() as folder,contextlib.redirect_stdout(io.StringIO()):
            root=Path(folder);upload=root/'upload';upload.mkdir()
            message=lambda n,text:{'id':n,'type':'message','date':'2026-10-09T09:00:00','date_unixtime':str(1791536400+n),'text':text}
            (upload/'result.json').write_text(json.dumps({'id':42,'type':'private_group','name':'Fixture','messages':[message(1,'a #OTR'),message(2,'b #credential')]}))
            old={k:v for k,v in inspect(root,tags=('OTR',)).items() if not k.startswith('off_record')}
            (root/'job.json').write_text(json.dumps({'preview':old}))
            api=FakeArchive();run(root,{},api=api)
            self.assertEqual([r['event']['source_id'] for r in api.records.values() if r['event']['kind']=='telegram_desktop_message'],['2'])
            manifest=next(r for r in api.records.values() if r['event']['kind']=='import_manifest')
            from services.durable import canonical, digest
            self.assertIn(digest(canonical({'sha256':old['sha256'],'mapping':{}})),manifest['event']['key'],'the batch it began')

    def oversized(self):
        """Files over the per-file limit, at 64 bytes here: one in the folder, one left out of the upload."""
        from tools.operations.archive import archive
        return mock.patch.multiple(archive, MAX_FILE=64), mock.patch.multiple(import_job, MAX_FILE=64, EXPORT_PART=64)

    def big_export(self, upload):
        document = {'id': 42, 'type': 'private_group', 'name': 'Fixture', 'messages': [
            {'id': 1, 'type': 'message', 'date': '2026-10-09T09:00:00', 'text': 'Small', 'file': 'files/small.bin'},
            {'id': 2, 'type': 'message', 'date': '2026-10-09T09:01:00', 'text': 'Long video', 'file': 'video_files/long.mp4',
             'media_type': 'video_file'},
            {'id': 3, 'type': 'message', 'date': '2026-10-09T09:02:00', 'text': 'Left out', 'file': 'video_files/huge.mp4',
             'media_type': 'video_file'},
            {'id': 4, 'type': 'message', 'date': '2026-10-09T09:03:00', 'text': 'Not exported',
             'file': '(File exceeds maximum size. Change data exporting settings to download.)'}]}
        return {'Export/result.json': json.dumps(document).encode(), 'Export/files/small.bin': b'small',
                'Export/video_files/long.mp4': b'v' * 100}

    def test_a_file_over_the_limit_is_left_out_and_its_message_imported(self):
        first, second = self.oversized()
        with tempfile.TemporaryDirectory() as folder, first, second, contextlib.redirect_stdout(io.StringIO()):
            root = Path(folder); upload = root / 'upload'
            for name, data in self.big_export(upload).items():
                (upload / name).parent.mkdir(parents=True, exist_ok=True); (upload / name).write_bytes(data)
            # The dashboard did not upload huge.mp4 and said so.
            (root / 'job.json').write_text(json.dumps({'left_out': [{'name': 'Export/video_files/huge.mp4', 'size': 900}]}))
            preview = inspect(root)
            self.assertEqual((preview['messages'], preview['supplied_files'], preview['missing_files'], preview['too_large_files']), (4, 1, 1, 2))
            self.assertEqual(preview['too_large'], [{'name': 'video_files/huge.mp4', 'size': 900}, {'name': 'video_files/long.mp4', 'size': 100}])
            (root / 'job.json').write_text(json.dumps({'preview': preview}))
            api = FakeArchive(); result = run(root, {}, api=api)
            self.assertEqual(result['completed'], 4)
            states = {r['event']['source_id']: [a['state'] for a in r['artifacts']] for r in api.records.values() if r['event']['kind'] != 'import_manifest'}
            self.assertEqual(states, {'1': ['pending'], '2': ['failed'], '3': ['failed'], '4': ['failed']})
            parts = -(-(root / preview['file']).stat().st_size // 64)
            self.assertEqual(len(api.files), parts + 1, 'the export in parts and the small file, never the big ones')

    def test_a_zip_member_over_the_limit_is_not_unpacked(self):
        first, second = self.oversized()
        with tempfile.TemporaryDirectory() as folder, first, second:
            root = Path(folder); (root / 'upload').mkdir()
            with zipfile.ZipFile(root / 'upload/export.zip', 'w') as archive:
                for name, data in self.big_export(root).items(): archive.writestr(name, data)
            preview = inspect(root)
            self.assertFalse((root / 'unpacked/Export/video_files/long.mp4').exists())
            self.assertTrue((root / 'unpacked/Export/files/small.bin').exists())
            self.assertEqual((preview['supplied_files'], preview['missing_files'], preview['too_large_files']), (1, 2, 1))
            self.assertEqual(preview['too_large'], [{'name': 'video_files/long.mp4', 'size': 100}])

    def test_an_import_that_would_leave_the_disk_nearly_full_is_refused(self):
        from collections import namedtuple
        usage = namedtuple('usage', 'total used free')
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); (root / 'upload').mkdir()
            with zipfile.ZipFile(root / 'upload/export.zip', 'w') as archive:
                for name, data in self.big_export(root).items(): archive.writestr(name, data)
            # 100 GiB disk: 10 GiB must stay free.
            with mock.patch.object(import_job.shutil, 'disk_usage', return_value=usage(100 << 30, 0, (10 << 30) + 100)):
                with self.assertRaisesRegex(ValueError, 'not_enough_disk_space'): inspect(root)
            self.assertFalse(any((root / 'unpacked').rglob('*.*')), 'nothing is unpacked')
            with mock.patch.object(import_job.shutil, 'disk_usage', return_value=usage(100 << 30, 0, 11 << 30)):
                self.assertEqual(inspect(root)['messages'], 4)

    def test_messages_file_limit(self):
        with tempfile.TemporaryDirectory() as folder:
            root,_=self.prepare(folder)
            with mock.patch.object(import_job,'MAX_EXPORT',10),self.assertRaisesRegex(ValueError,'export_json_exceeds_128_mib'):inspect(root)

    def test_an_export_joins_only_the_owners_chat_or_a_group_nocheh_serves_now(self):
        # Groups are served once the owner adds Nocheh there (ADR-0253): the app's served list names them, by every
        # Telegram ID they have had, and it is read only when a mapping names a group.
        served = {'epoch': 3, 'owner_chat': '42', 'owner_accounts': [{'app': 'telegram', 'external': '42'}], 'chats': [
            {'id': '42', 'app': 'telegram', 'kind': 'private', 'parent_id': None, 'topic_key': None, 'state': 'active',
             'app_ids': [{'external': '42', 'state': 'current'}]},
            {'id': 'a' * 64, 'app': 'telegram', 'kind': 'group', 'parent_id': None, 'topic_key': None, 'state': 'active',
             'app_ids': [{'external': '-1002000000001', 'state': 'current'}, {'external': '-4000000000001', 'state': 'old'}]},
            {'id': 'b' * 64, 'app': 'telegram', 'kind': 'group', 'parent_id': None, 'topic_key': None, 'state': 'off',
             'app_ids': [{'external': '-1003000000001', 'state': 'current'}]}]}
        reads = []

        class App:
            def call(self, path, body=None):
                reads.append(path); return served
        import_job.check_mapping({'desktop': '42'}, '42', App())
        self.assertEqual(reads, [], 'the owner\'s own chat needs no list')
        import_job.check_mapping({'one': '-4000000000001', 'two': '-1002000000001', 'desktop': '42'}, '42', App())
        self.assertEqual(reads, ['/internal/chats'])
        for mapping, owner in (({'one': '-1003000000001'}, '42'), ({'one': '-1009000000001'}, '42'), ({'one': '42'}, ''),
                               ({'one': ''}, ''), ({'one': -1002000000001}, '42'), ([], '42')):
            with self.subTest(mapping=mapping, owner=owner), self.assertRaisesRegex(ValueError, '^scope_mapping_denied$'):
                import_job.check_mapping(mapping, owner, App())
