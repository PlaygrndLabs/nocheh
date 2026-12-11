import datetime
import json
import unittest
from contextlib import asynccontextmanager
from types import SimpleNamespace
from services.honcho.boundary import EARLIER_SQL,MESSAGES_MARK,bind_earlier,earlier_lines,earlier_words,with_earlier

def record(text,name='Sara',kind='message'):
    return json.dumps({'authority':'…','kind':'source_evidence','sender_name':name,'source':"the sender's own words",
        'observations':[{'source':{'id':'e'},'value':{'payload':{kind:{'from':{'id':7},'text':text}}},'derivatives':[]}]})

AT=datetime.datetime(2026,1,5,10,0,0)

class EarlierMessagesTests(unittest.IsolatedAsyncioTestCase):
    def test_words_come_from_the_record_and_stay_short(self):
        self.assertEqual(earlier_words(record('push it')),('Sara','push it'))
        self.assertEqual(earlier_words(record('fixed','Reza','edited_message')),('Reza','fixed'))
        voice={'sender_name':'Sara','observations':[{'value':{'payload':{'message':{'voice':{}}}},'derivatives':[{'kind':'transcript','value':{'text':'call me'}}]}]}
        self.assertEqual(earlier_words(json.dumps(voice)),('Sara','call me'))
        self.assertEqual(earlier_words('plain words'),(None,'plain words'))
        self.assertEqual(earlier_words(json.dumps({'sender_name':'Sara','observations':[]})),('Sara',None))
        long=earlier_lines([SimpleNamespace(peer_name='p1',content=record('word '*200),created_at=AT)])[0]
        self.assertLess(len(long),420)
        self.assertIn('…</earlier>',long)

    def test_lines_are_oldest_first_and_skip_empty_messages(self):
        rows=[SimpleNamespace(peer_name='p2',content=record('<b>pulled</b>','Reza'),created_at=AT),
              SimpleNamespace(peer_name='p1',content=json.dumps({'observations':[]}),created_at=AT),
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
                return SimpleNamespace(all=lambda:[SimpleNamespace(peer_name='p1',content=record('push it'),created_at=AT)])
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

if __name__=='__main__': unittest.main()
