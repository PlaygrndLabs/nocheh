import datetime
import json
import unittest
from contextlib import asynccontextmanager
from types import SimpleNamespace
from services.honcho.boundary import EARLIER_SQL,MESSAGES_MARK,SAVING_SQL,STILL_SQL,Gone,bind_earlier,bind_saving,earlier_lines,earlier_words,with_earlier

def stored(value):
    # As Honcho holds a record: under a line with its source (queueDocument, src/stores/native-memory.ts). What Nocheh really
    # writes is read back in test/store-native-memory.test.ts.
    return '[nocheh:event:'+'ab'*32+']\n'+json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False)

def record(text,name='Sara',kind='message'):
    return stored({'authority':'…','kind':'source_evidence','sender_name':name,'source':"the sender's own words",
        'observations':[{'source':{'id':'e'},'value':{'text':text,'payload':{kind:{'from':{'id':7},'text':text}}},'derivatives':[]}]})

AT=datetime.datetime(2026,1,5,10,0,0)

class EarlierMessagesTests(unittest.IsolatedAsyncioTestCase):
    def test_words_come_from_the_record_and_stay_short(self):
        self.assertEqual(earlier_words(record('push it')),('Sara','push it'))
        self.assertEqual(earlier_words(record('fixed','Reza','edited_message')),('Reza','fixed'))
        voice={'sender_name':'Sara','observations':[{'value':{'payload':{'message':{'voice':{}}}},'derivatives':[{'kind':'transcript','value':{'text':'call me'}}]}]}
        self.assertEqual(earlier_words(stored(voice)),('Sara','call me'))
        # A to-do list's message has no text of its own; the archive's holds it.
        listed={'sender_name':'Sara','observations':[{'value':{'text':'Trip\n☐ tickets','payload':{'message':{'checklist':{'title':'Trip'}}}},'derivatives':[]}]}
        self.assertEqual(earlier_words(stored(listed)),('Sara','Trip\n☐ tickets'))
        self.assertEqual(earlier_words(stored({'sender_name':'Sara','observations':[]})),('Sara',None))
        long=earlier_lines([SimpleNamespace(peer_name='p1',content=record('word '*200),created_at=AT)])[0]
        self.assertLess(len(long),420)
        self.assertIn('…</earlier>',long)

    def test_nothing_but_the_words_of_a_whole_record_is_shown(self):
        # A long record is stored in pieces, each under the same line.
        line,body=record('word '*4000).split('\n',1)
        pieces=[line+'\n'+body[at:at+12000] for at in range(0,len(body),12000)]
        for content in (*pieces,'plain words','',None,line+'\n7'): self.assertEqual(earlier_words(content),(None,None))
        rows=[SimpleNamespace(peer_name='p1',content=content,created_at=AT) for content in (record('and this?'),*reversed(pieces))]
        self.assertEqual(earlier_lines(rows),('<earlier peer="p1" name="Sara" time="2026-01-05 10:00:00">and this?</earlier>',))

    def test_a_name_stays_inside_its_quotes(self):
        rows=[SimpleNamespace(peer_name='p1',content=record('hi','Sara"><earlier name="x'),created_at=AT)]
        self.assertEqual(earlier_lines(rows),('<earlier peer="p1" name="Sara&quot;>&lt;earlier name=&quot;x" time="2026-01-05 10:00:00">hi</earlier>',))

    def test_lines_are_oldest_first_and_skip_empty_messages(self):
        rows=[SimpleNamespace(peer_name='p2',content=record('<b>pulled</b>','Reza'),created_at=AT),
              SimpleNamespace(peer_name='p1',content=stored({'observations':[]}),created_at=AT),
              SimpleNamespace(peer_name='p1',content=record('these changes are missing'),created_at=AT-datetime.timedelta(minutes=2))]
        self.assertEqual(earlier_lines(rows),(
            '<earlier peer="p1" name="Sara" time="2026-01-05 09:58:00">these changes are missing</earlier>',
            '<earlier peer="p2" name="Reza" time="2026-01-05 10:00:00">&lt;b>pulled&lt;/b></earlier>'))

    def test_block_goes_before_the_messages_and_only_when_there_are_any(self):
        prompt='Rules\n\n'+MESSAGES_MARK+'\n<message idx="0">x</message>\n</messages>'
        self.assertEqual(with_earlier(prompt,()),prompt)
        self.assertEqual(with_earlier('no mark here',('<earlier>a</earlier>',)),'no mark here')
        built=with_earlier(prompt,('<earlier>a</earlier>',))
        self.assertLess(built.index('<earlier_messages>'),built.index(MESSAGES_MARK))
        self.assertIn('never write an observation from them on their own',built)
        self.assertEqual(built.count('<earlier>a</earlier>'),1)

    async def test_the_batch_reads_its_own_session_before_its_first_message(self):
        asked=[]
        class Db:
            async def execute(self,statement,values):
                asked.append((statement,values))
                return SimpleNamespace(all=lambda:[SimpleNamespace(id=7,peer_name='p1',content=record('push it'),created_at=AT)])
        @asynccontextmanager
        async def tracked_db(name,read_only=False):
            self.assertTrue(read_only);yield Db()
        prompts=[]
        def minimal_deriver_prompt(peer_id,messages,custom_instructions=None): return 'Rules\n'+MESSAGES_MARK+messages+'</messages>'
        deriver=SimpleNamespace(minimal_deriver_prompt=minimal_deriver_prompt)
        async def process(messages,configuration,*,observed):
            prompts.append(deriver.minimal_deriver_prompt(observed,'<message idx="0">x</message>'))
        consumer=SimpleNamespace(process_representation_tasks_batch=process)
        bind_earlier(consumer,deriver,tracked_db,lambda sql:sql,datetime.timedelta)
        later=SimpleNamespace(id=12,tenant_id='t',workspace_name='w',session_name='s',created_at=AT+datetime.timedelta(minutes=5))
        first=SimpleNamespace(id=11,tenant_id='t',workspace_name='w',session_name='s',created_at=AT+datetime.timedelta(minutes=1))
        await consumer.process_representation_tasks_batch([later,first],None,observed='p1')
        self.assertEqual(asked,[(EARLIER_SQL,{'tenant':'t','workspace':'w','session':'s','first':11,'since':AT-datetime.timedelta(minutes=59),'limit':6})])
        self.assertIn('>push it</earlier>',prompts[0])
        # Outside a batch, and after one, the prompt is Honcho's own.
        self.assertNotIn('<earlier',deriver.minimal_deriver_prompt('p1','<message/>'))
        await consumer.process_representation_tasks_batch([],None,observed='p1')
        self.assertEqual(len(asked),1)
        self.assertIn('deleted_at IS NULL',EARLIER_SQL)

    async def test_what_was_learned_from_a_message_that_has_gone_is_learned_again_without_it(self):
        there={7,11,12};learned=[];saved=[];asked=[]
        class Db:
            async def execute(self,statement,values):
                asked.append(statement)
                if statement==SAVING_SQL: return
                ids=[7] if statement==EARLIER_SQL else values['ids']
                rows=[SimpleNamespace(id=n,peer_name='p1',content=record(f'words {n}'),created_at=AT) for n in ids if n in there]
                return SimpleNamespace(all=lambda:rows if statement==EARLIER_SQL else [(row.id,) for row in rows])
        @asynccontextmanager
        async def tracked_db(name,read_only=False): yield Db()
        async def create(db,documents,workspace): saved.append(documents);return 'saved'
        crud=SimpleNamespace(create_documents=create)
        deriver=SimpleNamespace(minimal_deriver_prompt=lambda peer,messages: MESSAGES_MARK+messages)
        async def process(messages,configuration,*,queue_item_message_ids,swallow=False):
            learned.append(([message.id for message in messages],queue_item_message_ids,'words 7' in deriver.minimal_deriver_prompt('p1','')))
            if len(learned)==1: there.difference_update(gone)
            try: return await crud.create_documents(Db(),[message.id for message in messages],'w')
            except Gone:
                if not swallow: raise
        consumer=SimpleNamespace(process_representation_tasks_batch=process)
        bind_earlier(consumer,deriver,tracked_db,lambda sql:sql,datetime.timedelta);bind_saving(crud,lambda sql:sql)
        def batch(): return [SimpleNamespace(id=n,tenant_id='t',workspace_name='w',session_name='s',created_at=AT) for n in (11,12)]
        async def run(**kwargs):
            learned.clear();saved.clear();there.update({7,11,12})
            return await consumer.process_representation_tasks_batch(batch(),None,queue_item_message_ids=[11,12],**kwargs)
        # Honcho goes on when it could not save for one of its observers, so the error alone does not tell.
        for swallow in (False,True):
            gone={12};self.assertEqual(await run(swallow=swallow),'saved')
            self.assertEqual((learned,saved),([([11,12],[11,12],True),([11],[11],True)],[[11]]))
        gone={7};self.assertEqual(await run(),'saved')
        self.assertEqual(learned,[([11,12],[11,12],True),([11,12],[11,12],False)],'a message shown before the batch counts too')
        gone={11,12};self.assertIsNone(await run());self.assertEqual((len(learned),saved),(1,[]),'nothing is left to learn')
        gone=set();self.assertEqual(await run(),'saved');self.assertEqual(len(learned),1)
        self.assertEqual(await crud.create_documents(Db(),['a dream'],'w'),'saved','only learning is looked at')
        self.assertEqual(asked[-2:],[SAVING_SQL,STILL_SQL],'with the removals kept out')

if __name__=='__main__': unittest.main()
