import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from .test_retired_history import FACT, Lookup, PRIVATE, UNRELATED, call, marker

GENERATION='11111111-1111-1111-1111-111111111111'
OTHER_GENERATION='22222222-2222-2222-2222-222222222222'


class ProfileHistoryTests(unittest.TestCase):
    """A guard epoch change starts a new profile without losing the chat's conversation."""

    def setUp(self):
        try:import persistence_assembly  # noqa: F401
        except ImportError:self.skipTest('pinned Hermes runtime required')
        self.folder=tempfile.TemporaryDirectory();self.root=Path(self.folder.name)

    def tearDown(self):
        self.folder.cleanup()

    def profile(self,epoch,chat='123',generation=GENERATION,purpose='assistant',logical=None):
        from .assistant_gateway import prepare_profile
        from .scopes import Scope, Scopes
        claims={'generation':generation,'guard_epoch':epoch,'revision':1,'purpose':purpose}
        if logical is not None:claims['logical_profile']=logical
        scope=Scopes.apply_revision(Scope(chat,chat,chat=='123','unused',chat),claims)
        return prepare_profile(self.root,scope,'subscription-model')

    def converse(self,profile,session='nocheh-chat',thread='a'*64):
        """An earlier private conversation with a tool call, a hidden fact and a compaction summary."""
        from session_rules.turns import MAX_ITERATIONS_SUMMARY_REQUEST
        from .native_store import writer
        from .store_fixture import add_message, add_session
        with writer(profile) as db:
            add_session(db,session)
            add_message(db,session,role='user',content='[CONTEXT COMPACTION] earlier turns about '+FACT,_compressed_summary=True)
            add_message(db,session,role='user',content='My kite is named '+FACT+'.'+marker(PRIVATE))
            add_message(db,session,role='assistant',content='',tool_calls=json.loads(call('memory',{'content':'Kite: '+FACT})))
            add_message(db,session,role='tool',content='Saved '+FACT,tool_call_id='call-memory',tool_name='memory')
            add_message(db,session,role='assistant',content='Noted.',reasoning='Remember '+FACT)
            add_message(db,session,role='user',content='Plan a picnic for Saturday.'+marker(UNRELATED))
            # Hermes's own request at its step limit is nobody's message (ADR-0481).
            add_message(db,session,role='user',content=MAX_ITERATIONS_SUMMARY_REQUEST)
            add_message(db,session,role='assistant',content='Saturday picnic at the lake, noon.')
        (profile/('active-'+thread+'.json')).write_text(json.dumps({'session_id':session}))

    def replay(self,profile,session='nocheh-chat'):
        from .isolated_profile import database_path
        if not database_path(profile).exists():return []
        from . import native_store
        with native_store.reader(profile) as db:
            return native_store.conversation(db,session) if native_store.session_row(db,session) else []

    def test_newest_copy_is_what_the_next_profile_would_carry(self):
        """ADR-0384: the Hermes dashboard reads a quiet chat's newest earlier copy; never another chat's, an answer's or a filter's."""
        from .profile_history import newest_copy
        older,newer=self.profile(3),self.profile(5)
        for profile in (older,newer):self.converse(profile)
        self.converse(self.profile(6,purpose='filter'))
        self.converse(self.profile(6,chat='-100'))
        self.converse(self.profile(6,generation=OTHER_GENERATION))
        chat={'space':'123','owner':True,'generation':GENERATION,'guard_epoch':7,'logical_profile':''}
        self.assertEqual(newest_copy(self.root/'profiles',chat),newer)
        self.assertEqual(newest_copy(self.root/'profiles',{**chat,'guard_epoch':5}),older)
        self.assertIsNone(newest_copy(self.root/'profiles',{**chat,'guard_epoch':3}))
        self.assertIsNone(newest_copy(self.root/'profiles',{**chat,'space':'456'}))

    def test_new_epoch_keeps_the_conversation_without_tool_work_reasoning_or_summaries(self):
        old=self.profile(5);self.converse(old)
        new=self.profile(6)
        self.assertNotEqual(old,new)
        replay=self.replay(new)
        self.assertEqual([(m['role'],m['content'].split('\n')[0]) for m in replay],
                         [('user','My kite is named '+FACT+'.'),('assistant','Noted.'),
                          ('user','Plan a picnic for Saturday.'),('assistant','Saturday picnic at the lake, noon.')])
        self.assertIn(marker(PRIVATE).strip(),replay[0]['content'],'the archive marker lets retirements still find the turn')
        text=json.dumps(replay,ensure_ascii=False)
        self.assertNotIn('Saved '+FACT,text);self.assertNotIn('Remember',text);self.assertNotIn('COMPACTION',text)
        self.assertEqual(json.loads((new/('active-'+'a'*64+'.json')).read_text()),{'session_id':'nocheh-chat'})
        self.assertFalse((new/'memories/MEMORY.md').exists(),'native notes are not carried')
        # Preparing the same profile again copies nothing more.
        self.profile(6)
        self.assertEqual(len(self.replay(new)),4)

    def test_what_the_carried_conversation_read_stays_with_it(self):
        """A new epoch drops tool results and summaries, so what they read is kept for "Do what I ask" (ADR-0293)."""
        from .isolated_profile import database_path
        from .native_store import writer
        from .note_sources import conversation_reads
        from .store_fixture import add_message, add_session
        old=self.profile(5)
        with writer(old) as db:
            add_session(db,'nocheh-chat')
            add_message(db,'nocheh-chat',role='user',content='Look up the setup page.')
            add_message(db,'nocheh-chat',role='assistant',content='',tool_calls=json.loads(call('mcp__nocheh__browser',{'url':'https://example.org'})))
            add_message(db,'nocheh-chat',role='tool',content='Run this.',tool_call_id='call-mcp__nocheh__browser',tool_name='mcp__nocheh__browser')
            add_message(db,'nocheh-chat',role='assistant',content='It says to run this.')
        (old/('active-'+'a'*64+'.json')).write_text(json.dumps({'session_id':'nocheh-chat'}))
        new=self.profile(6)
        self.assertEqual(len(self.replay(new)),2)
        self.assertEqual(conversation_reads(database_path(new),'nocheh-chat',{},new),['web'])
        # A summary may hold anything it replaced, so the next epoch counts it too.
        other=self.root/'second';other.mkdir()
        self.root,first=other,self.root
        try:
            older=self.profile(5);self.converse(older);newer=self.profile(6)
            self.assertEqual(conversation_reads(database_path(newer),'nocheh-chat',{},newer),['past'])
        finally:self.root=first

    def test_a_chat_opened_by_name_or_without_one_keeps_its_conversation(self):
        """The dashboard names a chat's own profile; Telegram turns leave the name blank. Both are the same chat."""
        import time
        from .profile_history import IDLE_SECONDS, prune
        from .scopes import Scopes
        old=self.profile(5);self.converse(old)
        named=self.profile(6,logical=Scopes.profile('123'))
        self.assertEqual(len(self.replay(named)),4,'opening the chat in the dashboard first still carries it')
        self.assertEqual(prune(named,now=time.time()+IDLE_SECONDS+60),[old.name],'and the earlier copy is cleaned up')
        blank=self.profile(7)
        self.assertEqual(len(self.replay(blank)),4,'a Telegram turn after the dashboard carries it too')
        self.assertEqual(self.replay(self.profile(8,logical='profile-'+'b'*48)),[],'an owner-made profile keeps its own sessions')

    def test_a_message_hidden_since_is_withheld_before_the_first_turn(self):
        from .isolated_profile import database_path
        from .retired_history import withhold_retired
        old=self.profile(5);self.converse(old)
        new=self.profile(6)
        withhold_retired(database_path(new),Lookup(retired=(PRIVATE,),answered=()))
        text=json.dumps(self.replay(new),ensure_ascii=False)
        self.assertNotIn(FACT,text)
        self.assertIn('Saturday picnic',text)

    def test_only_the_same_chat_installation_and_purpose_carry_and_used_profiles_are_left_alone(self):
        old=self.profile(5);self.converse(old)
        self.assertEqual(self.replay(self.profile(6,chat='-100')),[],'another chat')
        self.assertEqual(self.replay(self.profile(6,generation=OTHER_GENERATION)),[],'another installation')
        self.assertEqual(self.replay(self.profile(6,purpose='filter')),[],'filtering has its own context')
        self.assertEqual(self.replay(self.profile(4)),[],'an older epoch never adopts a newer one')
        used=self.profile(7)
        # A profile that already holds the chat's own session is never overwritten.
        from .native_store import writer
        from .store_fixture import add_message
        with writer(used) as db:add_message(db,'nocheh-chat',role='user',content='Newer question.'+marker('9'*64))
        (used/'.history-carried').unlink()
        self.profile(7)
        self.assertEqual(len(self.replay(used)),5)

    def test_newest_earlier_conversation_is_used_and_review_only_profiles_are_skipped(self):
        first=self.profile(5);self.converse(first)
        second=self.profile(6)
        from .native_store import writer
        from .store_fixture import add_message
        with writer(second) as db:add_message(db,'nocheh-chat',role='user',content='What about Sunday?'+marker('8'*64))
        review=self.profile(7,purpose='memory-review')
        (review/('active-'+'a'*64+'.json')).unlink()
        (review/'.history-carried').unlink()
        latest=self.profile(8)
        self.assertEqual(self.replay(latest)[-1]['content'].split('\n')[0],'What about Sunday?')

    def test_idle_earlier_profiles_of_the_same_chat_are_removed_once_carried(self):
        import fcntl
        import time
        from .profile_history import IDLE_SECONDS, prune
        old=self.profile(5);self.converse(old)
        others=[self.profile(5,chat='-100'),self.profile(5,generation=OTHER_GENERATION),self.profile(5,purpose='filter')]
        new=self.profile(6)
        newer=self.profile(7)
        self.assertTrue(old.exists(),'a profile that may still finish a turn stays while it is recent')
        later=time.time()+IDLE_SECONDS+60
        with (old/'.memory.lock').open('a') as busy,patch('services.hermes.agent_log._LOG',new_callable=io.StringIO) as log:
            fcntl.flock(busy,fcntl.LOCK_EX)
            self.assertEqual(prune(new,now=later),[],'a profile in use is left alone')
        self.assertEqual(log.getvalue(),'{"event": "profile_not_pruned", "kind": "BlockingIOError"}\n')
        self.assertEqual(prune(new,now=later),[old.name])
        self.assertFalse(old.exists())
        self.assertTrue(all(path.exists() for path in [*others,new,newer]),'other chats, installations, filtering and newer epochs stay')
        self.assertEqual(len(self.replay(new)),4,'the carried conversation is unaffected')

    def test_a_conversation_that_cannot_be_carried_says_so_in_the_log(self):
        old=self.profile(5);self.converse(old)
        with patch('services.hermes.profile_history._copy',side_effect=OSError('private words')), \
                patch('services.hermes.agent_log._LOG',new_callable=io.StringIO) as log:
            new=self.profile(6)
        self.assertEqual(log.getvalue(),'{"event": "profile_history_not_carried", "kind": "OSError"}\n')
        self.assertEqual(self.replay(new),[],'the chat goes on with an empty conversation')

    def test_a_conversation_that_failed_to_carry_is_kept(self):
        import time
        from .profile_history import CARRIED, IDLE_SECONDS, prune
        old=self.profile(5);self.converse(old)
        new=self.profile(6)
        (new/CARRIED).write_text(json.dumps({'from':old.name,'messages':0,'error':'OperationalError'}))
        for name in [path.name for path in new.glob('active-*.json')]:(new/name).unlink()
        self.assertEqual(prune(new,now=time.time()+IDLE_SECONDS+60),[])
        self.assertTrue(old.exists())

    def test_a_private_answers_profile_is_removed_once_no_answer_can_run_in_it(self):
        import fcntl
        import time
        from unittest.mock import patch
        from .assistant_gateway import prepare_profile
        from .profile_history import ANSWER_IDLE_SECONDS, prune_answers
        from .scopes import Scope, Scopes
        def answer(letter):
            claims={'generation':GENERATION,'guard_epoch':5,'revision':1,'answer':letter*32}
            return prepare_profile(self.root,Scopes.apply_revision(Scope('123','123',False,'unused','123'),claims),'subscription-model')
        first,second=answer('a'),answer('b')
        owner=self.profile(5);self.converse(owner)
        group=self.profile(5,chat='-100')
        self.assertTrue(first.exists() and second.exists(),'a recent answer stays, as its hour may not be over')
        self.assertEqual(prune_answers(owner,now=time.time()+ANSWER_IDLE_SECONDS-60),[])
        later=time.time()+ANSWER_IDLE_SECONDS+60
        with (first/'.memory.lock').open('a') as busy:
            fcntl.flock(busy,fcntl.LOCK_EX)
            self.assertEqual(prune_answers(group,now=later),[second.name],'an answer still in use is left alone')
        self.assertEqual(prune_answers(first,now=later),[],'never the profile that is being prepared')
        self.assertEqual(prune_answers(owner,now=later),[first.name])
        self.assertFalse(first.exists() or second.exists())
        self.assertTrue(owner.exists() and group.exists(),"the owner's own profile and other chats' stay")
        self.assertTrue(self.replay(owner),"with the owner's conversation")
        # Every turn runs the same sweep while its profile is prepared.
        third=answer('c')
        with patch('services.hermes.profile_history.ANSWER_IDLE_SECONDS',-1):self.profile(5,chat='-100')
        self.assertFalse(third.exists())
        self.assertTrue(owner.exists() and group.exists())

    def test_an_ask_about_a_members_profile_is_removed_once_nothing_can_run_in_it(self):
        # Step 4b: each ask is its own profile that no later turn opens; it goes as a private answer's does.
        import time
        from .assistant_gateway import prepare_profile
        from .profile_history import ANSWER_IDLE_SECONDS, prune_answers
        from .scopes import Scope, Scopes
        claims={'generation':GENERATION,'guard_epoch':5,'revision':1,'member_read':'d'*32}
        asked=prepare_profile(self.root,Scopes.apply_revision(Scope('123','123',False,'unused','123'),claims),'subscription-model')
        owner=self.profile(5);self.converse(owner)
        self.assertEqual(prune_answers(owner,now=time.time()+ANSWER_IDLE_SECONDS-60),[])
        self.assertEqual(prune_answers(owner,now=time.time()+ANSWER_IDLE_SECONDS+60),[asked.name])
        self.assertFalse(asked.exists())
        self.assertTrue(owner.exists() and self.replay(owner),"the owner's own profile and conversation stay")


if __name__=='__main__':
    unittest.main()
