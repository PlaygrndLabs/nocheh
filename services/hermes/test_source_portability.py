import base64,json,tempfile,unittest
from pathlib import Path
from tools.operations.archive.archive import digest,export_archive,import_archive

NONE={'removed':False,'waiting':False,'held':False,'memory_waiting':False,'revision':'0::0','events':[]}


class SourcePortabilityTests(unittest.TestCase):
    def test_source_only_roundtrip_and_preflight_before_any_import(self):
        data=b'original\x00\xff\r\n';checksum=digest(data)
        record={'id':'a'*64,'event':{'origin':'live','text':'Original'},'artifacts':[
            {'id':'b'*64,'state':'ready','file_hash':checksum,'byte_size':len(data)}]}
        class API:
            def __init__(self):self.writes=[]
            def call(self,path,body=None,binary=False):
                if body is not None:self.writes.append((path,body));return {}
                if binary:return data
                if path=='/v1/exports/removals':return NONE
                assert path.startswith('/v1/exports/sources?')
                return {'format':'nocheh-sources-v1','records':[record],'next':None}
        api=API()
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'sources';manifest=export_archive(api,folder,True)
            self.assertTrue(manifest['complete']);self.assertFalse(manifest['derivatives_included'])
            self.assertEqual((folder/'files'/checksum).read_bytes(),data)
            self.assertEqual((folder/'events.ndjson').stat().st_mode&0o777,0o600)
            self.assertEqual(import_archive(api,folder),{'imported':1,'left_out':0,'telegram_replies':0})
            self.assertEqual(api.writes[0],('/v1/imports/sources',record))
            self.assertEqual(api.writes[1][0],'/v1/original-files/'+'b'*64+'/bytes')
            self.assertEqual(base64.b64decode(api.writes[1][1]['bytes_base64']),data)
            api.writes.clear();(folder/'files'/checksum).write_bytes(b'corrupted')
            with self.assertRaisesRegex(ValueError,'artifact_integrity_failed'):import_archive(api,folder)
            self.assertEqual(api.writes,[])
            (folder/'files'/checksum).write_bytes(data)
            (folder/'events.ndjson').write_text('{}\n')
            with self.assertRaisesRegex(ValueError,'source_records_integrity_failed'):import_archive(api,folder)
            self.assertEqual(api.writes,[])

    def test_generated_or_guarded_data_cannot_be_published_as_source_only(self):
        class API:
            def call(self,path,**kwargs):return NONE if path=='/v1/exports/removals' else {'format':'nocheh-sources-v1','records':[{'event':{'origin':'live'},'guarded':{}}],'next':None}
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'sources'
            with self.assertRaisesRegex(ValueError,'original_source_required'):export_archive(API(),folder,True)
            self.assertFalse(json.loads((folder/'manifest.json').read_text())['complete'])

    def test_file_integrity_failure_leaves_export_incomplete(self):
        class API:
            def call(self,path,body=None,binary=False):
                if binary:return b'wrong'
                if path=='/v1/exports/removals':return NONE
                return {'format':'nocheh-sources-v1','records':[{'event':{'origin':'import'},'artifacts':[
                    {'id':'a'*64,'state':'ready','file_hash':digest(b'original'),'byte_size':8}]}],'next':None}
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'sources'
            with self.assertRaisesRegex(ValueError,'artifact_integrity_failed'):export_archive(API(),folder,True)
            self.assertFalse(json.loads((folder/'manifest.json').read_text())['complete'])

    def test_an_export_stops_for_a_removal_and_leaves_no_folder(self):
        class API:
            storage_layout='original-only-v1'
            def __init__(self,*answers):self.answers=list(answers)
            def call(self,path,body=None,binary=False):
                if path=='/v1/exports/removals':
                    answer=self.answers.pop(0)
                    if isinstance(answer,Exception):raise answer
                    return {**NONE,**answer}
                return {'format':'nocheh-sources-v1','records':[],'next':None}
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'sources'
            for answers,error in ((({'waiting':True},),'removal_in_progress'),(({},{'waiting':True}),'removal_in_progress'),
                    (({},{'revision':'1:now:1'}),'removal_in_progress'),(({},OSError('storage stopped')),'storage stopped')):
                with self.assertRaisesRegex((ValueError,OSError),error):export_archive(API(*answers),folder,True)
                self.assertFalse(folder.exists(),answers)
            # Memory that still forgets a message holds up only an export that takes memory along.
            self.assertTrue(export_archive(API({'memory_waiting':True},{'memory_waiting':True}),folder,True)['complete'])
            # A folder that was there before is never this export's to delete.
            with self.assertRaisesRegex(ValueError,'removal_in_progress'):export_archive(API({},{'waiting':True}),folder,True)
            self.assertTrue(json.loads((folder/'manifest.json').read_text())['complete'])

    def test_an_export_leaves_out_a_removed_message_that_is_back(self):
        record=lambda letter:{'id':letter*64,'event':{'origin':'live','text':letter},'artifacts':[
            {'id':letter*64,'kind':'document','state':'ready','file_hash':digest(letter.encode()),'byte_size':1}]}
        class API:
            def call(self,path,body=None,binary=False):
                if path=='/v1/exports/removals':return {**NONE,'removed':True,'events':['a'*64]}
                if binary:return path.split('/')[3][:1].encode()
                return {'format':'nocheh-sources-v1','records':[record('a'),record('b')],'next':None}
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'sources';manifest=export_archive(API(),folder,True)
            self.assertEqual((manifest['events'],manifest['files']),(1,1))
            self.assertEqual([json.loads(line)['id'] for line in (folder/'events.ndjson').read_text().splitlines()],['b'*64])
            self.assertEqual([path.name for path in (folder/'files').iterdir()],[digest(b'b')])

    def test_the_export_file_an_import_kept_stays_out_with_a_removed_message(self):
        """It has everyone's messages in it, the removed one too, and a removal does not open it."""
        file={'id':'f'*64,'source_ref':'original-export','kind':'telegram_export','state':'ready','file_hash':digest(b'export'),'byte_size':6}
        records=[{'id':'1'*64,'event':{'origin':'import','kind':'import_manifest'},'artifacts':[file]},{'id':'a'*64,'event':{'origin':'live'},'artifacts':[]}]
        class API:
            storage_layout='original-only-v1'
            def __init__(self,gone=()):self.gone=list(gone);self.saved=[]
            def call(self,path,body=None,binary=False):
                if path=='/v1/exports/removals':return {**NONE,'removed':bool(self.gone),'events':self.gone}
                if binary:return b'export'
                if body is not None:self.saved.append((path,body));return {}
                return {'format':'nocheh-sources-v1','records':json.loads(json.dumps(records)),'next':None}
        away={**file,'state':'failed','file_hash':None,'byte_size':None}
        with tempfile.TemporaryDirectory() as root:
            whole,cut=Path(root)/'whole',Path(root)/'cut'
            self.assertNotIn('chat_export_files_left_out',export_archive(API(),whole,True));self.assertEqual((whole/'files'/file['file_hash']).read_bytes(),b'export')
            manifest=export_archive(API(['c'*64]),cut,True)
            self.assertEqual((manifest['events'],manifest['files'],manifest['chat_export_files_left_out'],list((cut/'files').iterdir())),(2,0,[file['id']],[]))
            self.assertEqual(json.loads((cut/'events.ndjson').read_text().splitlines()[0])['artifacts'],[away])
            # An export from before the removal brings neither the message nor that file back; one that never had the message is taken whole.
            for gone,left,artifact,calls in ((['a'*64],1,away,1),(['c'*64],0,file,3)):
                target=API(gone);self.assertEqual(import_archive(target,whole)['left_out'],left)
                self.assertEqual((target.saved[0][1]['artifacts'],len(target.saved)),([artifact],calls))

    def test_an_import_leaves_out_a_message_removed_here(self):
        records=[{'id':letter*64,'event':{'origin':'live','text':letter},'artifacts':[]} for letter in 'ab']
        class API:
            storage_layout='original-only-v1'
            def __init__(self,gone):self.gone=gone;self.saved=[]
            def call(self,path,body=None,binary=False):
                if path=='/v1/exports/removals':return {**NONE,'removed':bool(self.gone),'events':self.gone}
                if body is not None:self.saved.append(body['id']);return {}
                return {'format':'nocheh-sources-v1','records':records,'next':None}
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'sources';export_archive(API([]),folder,True);target=API(['a'*64])
            self.assertEqual(import_archive(target,folder),{'imported':1,'left_out':1,'telegram_replies':0})
            self.assertEqual(target.saved,['b'*64])


if __name__=='__main__':unittest.main()
