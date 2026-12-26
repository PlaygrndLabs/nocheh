import base64,io,json,tempfile,unittest,urllib.error
from pathlib import Path
from urllib.parse import parse_qs,urlsplit
from tools.operations.archive.archive import digest,file_digest
from tools.operations.archive.derivative_transfer import export_derivatives,import_derivatives,validate_derivatives,validate_references


def record(key,parent=None):
    value={'id':key,'provenance':{'parents':[{'id':parent}] if parent else []}}
    return {'format':'nocheh-derivative-record-v1','type':'derived_artifacts','key':key,'value':value,'sha256':digest(key)}


class DerivativeTransferTests(unittest.TestCase):
    def test_parent_order_history_dedup_and_complete_verification(self):
        child,parent=record('child','parent'),record('parent')
        class API:
            def __init__(self):self.saved=[];self.verified=[]
            def call(self,path,body=None):
                if path.endswith('/types'):return {'format':'nocheh-derivatives-v1','types':['derived_artifacts']}
                if path.startswith('/v1/exports/derivatives?'):return {'format':'nocheh-derivatives-v1','records':[child,parent],'next':None}
                if path.startswith('/v1/exports/derivative-history?'):return {'format':'nocheh-derivative-history-v1','records':[parent],'next':None}
                item=body['records'][0]
                if path.endswith('/verify'):self.verified.append(item['key']);return {}
                if item['key']=='child' and 'parent' not in self.saved:
                    raise urllib.error.HTTPError(path,409,'parent pending',{},io.BytesIO(b'{"error":"portable_parent_pending"}'))
                self.saved.append(item['key']);return {}
        api=API()
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'derivatives';manifest=export_derivatives(api,folder)
            self.assertTrue(manifest['complete']);self.assertEqual(manifest['records'],3)
            self.assertEqual(import_derivatives(api,folder),{'imported':2,'automatic_activation':False})
            self.assertEqual(api.saved,['parent','child']);self.assertEqual(set(api.verified),{'parent','child'})
            (folder/'records.ndjson').write_text('{}\n');before=list(api.saved)
            with self.assertRaisesRegex(ValueError,'derivative_records_integrity_failed'):import_derivatives(api,folder)
            self.assertEqual(api.saved,before)

    def test_missing_parents_never_turn_into_a_successful_import(self):
        class API:
            def call(self,path,body=None):
                if path.endswith('/types'):return {'format':'nocheh-derivatives-v1','types':['derived_artifacts']}
                if path.startswith('/v1/exports/derivative-history?'):return {'format':'nocheh-derivative-history-v1','records':[],'next':None}
                if path.startswith('/v1/exports/derivatives?'):return {'format':'nocheh-derivatives-v1','records':[record('orphan','missing')],'next':None}
                raise urllib.error.HTTPError(path,409,'pending',{},io.BytesIO(b'{"error":"portable_parent_pending"}'))
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root)/'derivatives';api=API();export_derivatives(api,folder)
            with self.assertRaisesRegex(ValueError,'derivative_parents_missing_or_cyclic'):import_derivatives(api,folder)

    def test_record_counts_and_non_data_schema_are_checked(self):
        with tempfile.TemporaryDirectory() as root:
            folder=Path(root);(folder/'records.ndjson').write_text(json.dumps(record('one'))+'\n')
            manifest={'format':'nocheh-derivatives-v1','complete':True,'types':['derived_artifacts'],'records':2,'records_sha256':file_digest(folder/'records.ndjson')}
            (folder/'manifest.json').write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError,'derivative_record_count_mismatch'):validate_derivatives(folder)
            manifest.update(records=1,types=['derived_artifacts;DROP TABLE'])
            (folder/'manifest.json').write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError,'derivative_types_invalid'):validate_derivatives(folder)


GONE,KEPT='a'*64,'b'*64


def row(kind,key,/,**value):
    return {'format':'nocheh-derivative-record-v1','type':kind,'key':key,'value':value,'sha256':digest(kind+key+json.dumps(value,sort_keys=True))}


def text(words):return {'content':base64.b64encode(words.encode()).decode(),'content_hash':digest(words)}


def made(key,event,words='said',parents=(),**more):
    return row('derived_artifacts',key,event_id=event,provenance={'parents':[{'id':parent} for parent in parents]} if parents else {},**{'artifact_id':None,**text(words),**more})


class RemovedMessageTests(unittest.TestCase):
    """What a removal for good leaves behind stays out of an export, with everything that needs it (ADR-0531)."""
    def export(self,root,records,history=(),removed=(GONE,),files=()):
        kinds=list(dict.fromkeys(record['type'] for record in records))
        class API:
            def call(self,path):
                if path.endswith('/types'):return {'format':'nocheh-derivatives-v1','types':kinds}
                if '/derivative-history?' in path:return {'format':'nocheh-derivative-history-v1','records':list(history),'next':None}
                kind=parse_qs(urlsplit(path).query)['type'][0]
                return {'format':'nocheh-derivatives-v1','records':[record for record in records if record['type']==kind],'next':None}
        folder=Path(root)/'derivatives';archive=Path(root)/'archive';archive.mkdir(exist_ok=True)
        (archive/'events.ndjson').write_text(json.dumps({'id':KEPT,'artifacts':[]})+'\n')
        manifest=export_derivatives(API(),folder,{'removed':bool(removed),'events':list(removed),'files':list(files)})
        self.assertEqual(validate_derivatives(folder),manifest);validate_references(folder,archive)
        found=[json.loads(line) for line in (folder/'records.ndjson').read_text().splitlines()]
        self.assertEqual(len(found),manifest['records'])
        return [record['key'] for record in found],manifest

    def test_a_record_leaves_with_the_message_it_rests_on_or_its_words_and_so_does_what_needs_it(self):
        emptied={'content':'','content_hash':digest('its words')}
        records=[row('guard_sources','events:'+KEPT,kind='events',source_id=KEPT,event_id=KEPT,active_revision=2,input='e30='),
            row('guard_sources','derived_artifacts:context',kind='derived_artifacts',source_id='context',event_id=KEPT,active_revision=None,input=''),
            row('guard_sources','events:'+GONE,kind='events',source_id=GONE,event_id=GONE,active_revision=1,input=''),
            row('guard_revisions','kept-2',source_id='events:'+KEPT,revision=2,operation_id='two',content='e30='),
            row('guard_revisions','gone-1',source_id='events:'+GONE,revision=1,operation_id='one',content=''),
            row('guard_activations','one',operation_id='one'),row('guard_activations','two',operation_id='two'),
            # Parents may come after their children.
            made('answer',KEPT,parents=['result']),made('context',KEPT,**emptied),made('empty by nature',KEPT,words=''),
            made('fine',KEPT),made('its own',GONE),made('result',KEPT,parents=['fine','context']),
            row('memory_entity_suggestions','card',source_reference={'id':GONE},merged_into=None),
            row('memory_entity_suggestions','folded',source_reference={'id':KEPT},merged_into='card'),
            row('guard_fragments','part',source_id='elsewhere',content='e30='),row('runtime_prepared_values','value',content='e30='),row('runtime_prepared_inputs','input')]
        with tempfile.TemporaryDirectory() as root:
            keys,manifest=self.export(root,records)
            self.assertEqual(keys,['events:'+KEPT,'kept-2','two','empty by nature','fine']);self.assertEqual(manifest['left_out'],10)

    def test_a_fact_whose_current_version_goes_leaves_with_all_its_versions_and_one_that_was_relearned_stays(self):
        def fact(name,active,*evidence):
            return [row('learned_entries',name,active_revision=active),*(item for number,source in enumerate(evidence,1) for item in
                (row('learned_versions',f'{name}-{number}',operation_id=f'{name}-{number}',entry_id=name,revision=number,derived_id=f'{name}-text-{number}',evidence=[{'id':source}]),
                 made(f'{name}-text-{number}',KEPT),row('learned_activations',f'{name}-{number}',operation_id=f'{name}-{number}')))]
        claim=lambda name,words,source:[row('entity_claims',name,active_revision=1),
            row('entity_claim_versions',name+'-1',operation_id=name+'-1',claim_id=name,revision=1,content=words,evidence=[{'id':source}])]
        records=[*fact('rests on it',2,KEPT,GONE),*fact('relearned',2,GONE,KEPT),*claim('withdrawn','',KEPT),*claim('from it','x',GONE),*claim('other','x',KEPT)]
        with tempfile.TemporaryDirectory() as root:
            keys,_=self.export(root,records)
            self.assertEqual(sorted(key for key in keys if '-text-' not in key),['other','other-1','relearned','relearned-2','relearned-2'])

    def test_a_copy_that_an_import_kept_goes_by_what_is_left_out_and_takes_nothing_with_it(self):
        head=lambda active:row('guard_sources','events:'+KEPT,kind='events',source_id=KEPT,event_id=KEPT,active_revision=active,input='e30=')
        records=[head(2),row('guard_revisions','first',source_id='events:'+KEPT,revision=1,operation_id='one',content=''),
            row('guard_revisions','second',source_id='events:'+KEPT,revision=2,operation_id='two',content='e30='),made('own',GONE),row('guard_fragments','part')]
        with tempfile.TemporaryDirectory() as root:
            keys,_=self.export(root,records,history=[head(1),made('own',GONE,words='older'),made('own',KEPT),records[2],records[4]])
            self.assertEqual(keys,['events:'+KEPT,'second','second'])

    def test_a_kept_copy_of_what_is_nowhere_any_more_stays_out_with_the_copies_that_need_it(self):
        # Old work the daily clean-up took out of the tables: the removal deleted the copies that held its words, and the
        # one that only names them is left.
        history=[row('guard_activations','cleaned',operation_id='cleaned',source_id='derived_artifacts:context',revision=1),made('second',KEPT,parents=['first']),
            made('first',KEPT,parents=['context']),made('whole',KEPT,parents=['part of it']),made('part of it',KEPT,parents=['fine'])]
        with tempfile.TemporaryDirectory() as root:
            keys,manifest=self.export(root,[made('fine',KEPT),row('guard_activations','never',operation_id='kept'),row('guard_revisions','kept',source_id='events:'+KEPT,revision=1,operation_id='kept',content='e30='),
                row('guard_sources','events:'+KEPT,kind='events',source_id=KEPT,event_id=KEPT,active_revision=1,input='e30=')],history=history)
            self.assertEqual(sorted(keys),['events:'+KEPT,'fine','kept','never','part of it','whole']);self.assertEqual(manifest['left_out'],3)
        with tempfile.TemporaryDirectory() as root,self.assertRaisesRegex(ValueError,'portable_reference_incomplete'):self.export(root,[made('fine',KEPT),history[0]])

    def test_what_was_read_from_a_file_that_stays_out_stays_out(self):
        records=[row('guard_sources','artifacts:file',kind='artifacts',source_id='file',event_id=KEPT,active_revision=None,input='e30='),made('reading',KEPT,artifact_id='file'),made('fine',KEPT)]
        with tempfile.TemporaryDirectory() as root:
            keys,manifest=self.export(root,records,files=['file']);self.assertEqual((keys,manifest['left_out']),(['fine'],2))

    def test_nothing_is_left_out_where_nothing_was_removed_and_what_is_simply_missing_still_stops_the_export(self):
        caches=[row('guard_fragments','part',source_id='elsewhere',content='e30='),made('fine',KEPT)]
        with tempfile.TemporaryDirectory() as root:
            keys,manifest=self.export(root,caches,removed=());self.assertEqual((keys,'left_out' in manifest),(['part','fine'],False))
        for records,code in (([made('orphan',KEPT,parents=['never exported'])],'portable_reference_incomplete'),([made('later','c'*64)],'portable_reference_incomplete'),
                ([row('learned_entries','head',active_revision=3)],'portable_history_incomplete')):
            with tempfile.TemporaryDirectory() as root,self.assertRaisesRegex(ValueError,code):self.export(root,records)


if __name__=='__main__':unittest.main()
