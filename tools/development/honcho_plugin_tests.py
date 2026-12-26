"""Nocheh's Honcho plugin against the pinned Honcho's real tables and its own queue code (services/honcho/provenance.py
and outage.py).

The plugin's unit tests know Honcho only by the words of its SQL. This runs the steps that change Honcho's store on a
migrated synthetic database, with no model and no provider. upstream_tests.py starts it with Honcho's own Python:

  PYTHONPATH=<Honcho checkout>:<this repository> DB_CONNECTION_URI=... python -m unittest tools.development.honcho_plugin_tests
"""
import datetime
import json
import logging
import unittest
import uuid
from types import SimpleNamespace

import httpx
import openai
from sqlalchemy import and_, false, select, text

from services.honcho import boundary, outage, provenance
from src import crud, models, schemas
from src.cache.client import close_cache, init_cache
from src.config import settings
from src.crud import deriver as claims
from src.db import SessionLocal, engine
from src.dependencies import tracked_db
from src.deriver import consumer, deriver, queue_manager
from src.deriver.enqueue import enqueue
from src.crud import document
from src.crud.representation import RepresentationManager
from src.embedding_client import embedding_client
from src.utils import summarizer
from src.utils.representation import ExplicitObservationBase, PromptRepresentation
from src.utils.retryable_errors import is_retryable_db_error, is_retryable_error

# What fails here fails on purpose.
logging.disable(logging.CRITICAL)
DAY = datetime.datetime(2026, 1, 5, 9, tzinfo=datetime.timezone.utc)


def unreachable(error):
    return is_retryable_error(error) and not is_retryable_db_error(error)


def record(words):
    """A message as Nocheh writes it: a line with its source, then its record (queueDocument, src/stores/native-memory.ts)."""
    return f'[nocheh:event:{uuid.uuid4().hex*2}]\n' + json.dumps({'kind': 'source_evidence', 'observations': [
        {'derivatives': [], 'value': {'payload': {'message': {'text': words}}, 'text': words}}]}, separators=(',', ':'))


def answered(status, message, **headers):
    response = httpx.Response(status, headers=headers, json={'error': {'message': message}}, request=httpx.Request('POST', 'http://gateway/v1/embeddings'))
    return openai.OpenAI(api_key='test')._make_status_error_from_response(response)


class Store(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await init_cache()
        self.workspace, self.session = uuid.uuid4().hex*2, uuid.uuid4().hex*2
        self.db = SessionLocal()
        await crud.get_or_create_workspace(self.db, schemas.WorkspaceCreate(name=self.workspace))
        await self.db.commit()

    async def asyncTearDown(self):
        await self.db.close()
        await engine.dispose()
        await close_cache()

    async def sql(self, statement, **values):
        result = await self.db.execute(text(statement), {'workspace': self.workspace, 'session': self.session, **values})
        rows = result.all() if result.returns_rows else []
        await self.db.commit()
        return rows

    async def say(self, count, peers=('ada', 'ben'), learned=True):
        """Messages by turns, a minute apart, queued as Honcho's API queues them; ``learned`` marks their tasks done."""
        made = await crud.create_messages(self.db, [schemas.MessageCreate(content=record(f'message {n}'), peer_id=peers[n % len(peers)],
                                                                          created_at=DAY+datetime.timedelta(minutes=n)) for n in range(1, count+1)],
                                          self.workspace, self.session)
        messages = [(m.id, m.public_id) for m in made]
        await enqueue([{'workspace_name': self.workspace, 'session_name': self.session, 'message_id': m.id, 'content': m.content,
                        'peer_name': m.peer_name, 'created_at': m.created_at, 'message_public_id': m.public_id,
                        'seq_in_session': m.seq_in_session, 'configuration': None} for m in made], tenant_id=None)
        if learned:
            await self.sql('UPDATE queue SET processed=true WHERE workspace_name=:workspace')
        return messages

    async def fact(self, words, cites=(), batch=(), peer='ada', derived_from=(), hidden=False, marked=None):
        await crud.get_or_create_collection(self.db, self.workspace, observer=peer, observed=peer)
        document = models.Document(workspace_name=self.workspace, observer=peer, observed=peer, content=words, level='explicit',
                                   session_name=self.session, internal_metadata=marked or {'message_ids': [m[0] for m in batch or cites]}, embedding=None)
        self.db.add(document)
        await self.db.flush()
        identifier = document.id
        await self.db.commit()
        for position, message in enumerate(cites):
            await self.sql('INSERT INTO conclusion_source_messages(tenant_id,conclusion_id,message_id,position,workspace_name) '
                           'SELECT tenant_id,id,:message,:position,:workspace FROM documents WHERE id=:id', id=identifier, message=message[1], position=position)
        for source in derived_from:
            await self.sql('INSERT INTO document_sources(tenant_id,derived_id,source_id,position,workspace_name) '
                           'SELECT tenant_id,id,:source,0,:workspace FROM documents WHERE id=:id', id=identifier, source=source)
        if hidden:
            await self.sql('UPDATE documents SET deleted_at=' + provenance.HIDDEN_FLOOR + " WHERE id=:id", id=identifier)
        return identifier

    async def summary(self, kind, message):
        await self.sql("""UPDATE sessions SET internal_metadata=jsonb_set(jsonb_set(internal_metadata,'{summaries}',coalesce(internal_metadata->'summaries','{}')),
            ARRAY['summaries',:kind],jsonb_build_object('content','words up to here','message_id',CAST(:message AS bigint),'summary_type',CAST(:kind AS text)))
            WHERE workspace_name=:workspace AND name=:session""", kind=kind, message=message[0])

    async def summaries(self):
        found = await self.sql("SELECT internal_metadata->'summaries' FROM sessions WHERE workspace_name=:workspace AND name=:session")
        return sorted(found[0][0] or {})

    async def facts(self):
        return {row[0] for row in await self.sql('SELECT content FROM documents WHERE workspace_name=:workspace AND deleted_at IS NULL')}

    async def waiting(self):
        return [tuple(row) for row in await self.sql("SELECT task_type,message_id,CAST(payload->>'message_seq_in_session' AS int) FROM queue "
                                                     'WHERE workspace_name=:workspace AND NOT processed ORDER BY id')]



class ForgetMessages(Store):
    async def held(self, message):
        """Where the store still holds a message: the message, its search vectors, its citations and its tasks."""
        return (await self.sql("""SELECT (SELECT count(*) FROM messages WHERE id=:id),(SELECT count(*) FROM message_embeddings WHERE message_id=:public),
            (SELECT count(*) FROM conclusion_source_messages WHERE message_id=:public),(SELECT count(*) FROM queue WHERE message_id=:id)""",
                               id=message[0], public=message[1]))[0]

    async def claim(self, peer, task='representation'):
        key = f'{task}:{self.workspace}:{self.session}:' + (peer if task == 'representation' else 'None:None')
        await self.sql('INSERT INTO active_queue_sessions(id,work_unit_key) VALUES(:id,:key)', id=uuid.uuid4().hex, key=key)

    async def forget(self, *messages, removed=True):
        return await provenance.forget_messages(self.db, self.workspace, [m[1] for m in messages], self.session, removed)

    async def test_a_removed_message_goes_with_all_that_rests_on_it_and_nothing_else(self):
        messages = await self.say(130, peers=('ada',))
        gone, other, near = messages[49], messages[99], messages[48]
        await self.fact('said in the removed message', cites=[gone])
        hidden = await self.fact('hidden and resting on it', cites=[gone], hidden=True)
        await self.fact('drawn from it', batch=[messages[120]], derived_from=[hidden])
        await self.fact('said in both', cites=[gone, other])
        await self.fact('names no message and was learned with it', batch=[messages[47], messages[51]])
        await self.fact('names no message and read it just before', batch=[messages[50], messages[52]])
        # Learning shows the few messages before a batch without a number, so a fact cannot name them (boundary.bind_earlier).
        await self.fact('names another and read it as an earlier message', cites=[messages[56]])
        await self.fact('names no message and was learned later', batch=[messages[57], messages[59]])
        await self.fact('names no message and was learned before', batch=[messages[45], messages[47]])
        await self.fact('said beside it', cites=[near])
        await self.fact("the owner's words for a fact of it", marked={'nocheh_correction': {'of': hidden}})
        await self.fact("a wall's copy of those words", marked={'copied_from': (await self.sql("SELECT id FROM documents WHERE workspace_name=:workspace AND content LIKE 'the owner%'"))[0][0]})
        await self.summary(provenance.LONG_SUMMARY, messages[119])
        await self.summary(provenance.SHORT_SUMMARY, messages[119])
        self.assertEqual(list(await self.held(gone))[:2], [1, 1])
        self.assertEqual(await self.forget(gone), {'state': 'done', 'removed': 9, 'relearned': 5})
        self.assertEqual(list(await self.held(gone)), [0, 0, 0, 0])
        self.assertEqual(await self.facts(), {'names no message and was learned later', 'names no message and was learned before', 'said beside it'})
        self.assertEqual((await self.sql('SELECT count(*) FROM messages WHERE workspace_name=:workspace'))[0][0], 129, 'every other message stays')
        self.assertEqual(await self.summaries(), [], 'both were made past the removed message')
        # The long summary again in its two steps, the short one at its last, then the newest other message of each fact that went.
        waiting = await self.waiting()
        self.assertEqual([(task[0], task[2]) for task in waiting if task[0] == 'summary'], [('summary', 60), ('summary', 120)])
        self.assertEqual([task[1] for task in waiting if task[0] == 'summary'], [messages[59][0], messages[119][0]])
        self.assertEqual(sorted(task[1] for task in waiting if task[0] == 'representation'), sorted(m[0] for m in (messages[51], messages[52], messages[56], other, messages[120])))
        self.assertEqual(await self.forget(gone, removed=False), {'state': 'done', 'removed': 0, 'relearned': 0}, 'asked again it is gone')

    async def test_what_learning_could_not_have_read_stays(self):
        messages = await self.say(12, peers=('ada',))
        # The fifth came more than an hour before the seventh, and learning looks back one hour; the sixth it always reads.
        await self.sql("UPDATE messages SET created_at=created_at-interval '3 hours' WHERE workspace_name=:workspace AND id<=:last", last=messages[4][0])
        await self.fact('learned from the seventh', cites=[messages[6]])
        self.assertEqual(await self.forget(messages[4]), {'state': 'done', 'removed': 0, 'relearned': 0})
        self.assertEqual(await self.forget(messages[5]), {'state': 'done', 'removed': 1, 'relearned': 1})

    async def test_messages_of_old_that_were_learned_late_hide_no_reader(self):
        messages = await self.say(14, peers=('ada',))
        # Imported or learned again: a new place in the store and an old date, so learning never shows them.
        await self.sql("UPDATE messages SET created_at=created_at-interval '30 days' WHERE workspace_name=:workspace AND id BETWEEN :first AND :last",
                       first=messages[5][0], last=messages[12][0])
        await self.fact('learned with the fifth in view', cites=[messages[13]])
        self.assertEqual(await self.forget(messages[4]), {'state': 'done', 'removed': 1, 'relearned': 1})

    async def test_every_message_that_lost_a_fact_is_learned_again(self):
        messages = await self.say(80)
        for message in messages[1::2]:
            await self.fact('said by ada', cites=[message])
        self.assertEqual(await self.forget(*messages[::2]), {'state': 'done', 'removed': 40, 'relearned': 40})

    async def test_what_is_learned_again_is_by_the_person_the_fact_is_about(self):
        messages = await self.say(6)
        # By turns, so ada wrote the second, fourth and sixth. Learning ben's message again would tell nothing of ada.
        await self.fact('ada said it to ben', cites=[messages[1], messages[2], messages[3]])
        await self.fact('names no message', batch=[messages[1], messages[2], messages[3]])
        self.assertEqual(await self.forget(messages[3]), {'state': 'done', 'removed': 2, 'relearned': 1})
        self.assertEqual([task[1] for task in await self.waiting()], [messages[1][0]])
        await self.fact('ada answered ben', cites=[messages[4], messages[5]])
        self.assertEqual(await self.forget(messages[5]), {'state': 'done', 'removed': 1, 'relearned': 0}, 'nothing of hers is left of it')

    async def test_a_summary_made_before_the_removed_message_stays(self):
        messages = await self.say(70)
        await self.summary(provenance.LONG_SUMMARY, messages[59])
        await self.summary(provenance.SHORT_SUMMARY, messages[59])
        self.assertEqual(await self.forget(messages[64]), {'state': 'done', 'removed': 0, 'relearned': 0})
        self.assertEqual(await self.summaries(), sorted([provenance.LONG_SUMMARY, provenance.SHORT_SUMMARY]))
        self.assertEqual(await self.waiting(), [])
        # The message at the mark is the removed one: the summary is made again up to the one before it.
        self.assertEqual((await self.forget(messages[59]))['state'], 'done')
        self.assertEqual(await self.waiting(), [('summary', messages[58][0], 60)])

    async def test_a_message_forgotten_earlier_takes_every_summary(self):
        messages = await self.say(45)
        await self.summary(provenance.SHORT_SUMMARY, messages[39])
        # An edit replaced its text before: the summary keeps what it says, as an edit is no removal (ADR-0357).
        self.assertEqual(await self.forget(messages[9], removed=False), {'state': 'done', 'removed': 0, 'relearned': 0})
        self.assertEqual(await self.summaries(), [provenance.SHORT_SUMMARY])
        # Now the message is removed, both its texts: where the first stood is unknown, so the summary goes.
        self.assertEqual((await self.forget(messages[9], messages[43]))['state'], 'done')
        self.assertEqual(await self.summaries(), [])
        self.assertEqual([task[2] for task in await self.waiting()], [40])

    async def test_an_edit_takes_only_what_rests_on_the_earlier_text(self):
        messages = await self.say(10)
        await self.fact('from the earlier text', cites=[messages[4]])
        await self.fact('from both', cites=[messages[4], messages[7]])
        await self.fact('names no message and read it just before', batch=[messages[5]])
        wrong = await self.fact('what the owner corrected', cites=[messages[4]], hidden=True)
        right = await self.fact("the owner's words", marked={'nocheh_correction': {'of': wrong}})
        await self.fact("the owner's words", marked={'copied_from': right})
        self.assertEqual(await self.forget(messages[4], removed=False), {'state': 'done', 'removed': 3, 'relearned': 0})
        self.assertEqual(await self.facts(), {'names no message and read it just before', "the owner's words"})
        self.assertEqual(await self.waiting(), [])
        self.assertEqual(list(await self.held(messages[4])), [0, 0, 0, 0])
        # Removed later, the earlier text is not there any more, but the fact and the correction kept a note of it.
        self.assertEqual(await self.forget(messages[4]), {'state': 'done', 'removed': 3, 'relearned': 1})
        self.assertEqual(await self.facts(), set())

    async def test_it_waits_for_a_summary_and_not_for_learning(self):
        messages = await self.say(40, learned=False)
        await self.claim('ada')
        self.assertEqual((await self.forget(messages[3]))['state'], 'done', 'what is learned from it now is not saved (LearnWhileRemoved)')
        await self.claim('ada', 'summary')
        self.assertEqual(await self.forget(messages[8]), {'state': 'waiting'}, 'a summary being made may read it')
        self.assertEqual(list(await self.held(messages[8]))[0], 1, 'nothing is touched while it waits')
        await self.sql('DELETE FROM active_queue_sessions')
        # Not learned yet: it is never learned.
        self.assertEqual(await self.forget(messages[35], messages[39]), {'state': 'done', 'removed': 0, 'relearned': 0})
        waiting = await self.waiting()
        self.assertNotIn(messages[35][0], [task[1] for task in waiting])
        self.assertEqual([task for task in waiting if task[0] == 'summary'], [('summary', messages[19][0], 20)], 'the summary due at the last message comes with the next one there')

    async def test_a_lock_that_is_not_free_waits(self):
        messages = await self.say(3)
        async with SessionLocal() as other:
            await other.execute(text('LOCK TABLE active_queue_sessions IN ROW EXCLUSIVE MODE'))
            self.assertEqual(await self.forget(messages[1]), {'state': 'waiting'})
            await other.rollback()
            # What learning read is being saved now: once that is done, the removal finds it.
            await other.execute(text(boundary.SAVING_SQL), {'workspace': self.workspace})
            self.assertEqual(await self.forget(messages[1]), {'state': 'waiting'})
            await other.rollback()
        self.assertEqual((await self.forget(messages[1]))['state'], 'done')


class LearnWhileRemoved(Store):
    """Honcho's own learning step and its save, with a made-up model."""
    async def learn(self, messages, during=None, peers=('ada',), unready=()):
        """Learn these as one batch; ``during`` runs while the model thinks, and the ``unready`` embeddings fail. Returns what
        the model was shown each time."""
        bound = ((consumer, 'process_representation_tasks_batch'), (deriver, 'minimal_deriver_prompt'), (deriver, 'honcho_llm_call'),
                 (crud, 'create_documents'), (embedding_client, 'simple_batch_embed'), (RepresentationManager, 'save_representation'))
        for module, name in bound:
            self.addCleanup(setattr, module, name, getattr(module, name))
        shown, embedded = [], []

        async def think(*, prompt, **kwargs):
            shown.append(prompt)
            if len(shown) == 1 and during:
                await during()
            return SimpleNamespace(content=PromptRepresentation(explicit=[ExplicitObservationBase(content=f'learned at try {len(shown)}', source_indices=[])]),
                                   input_tokens=9999, output_tokens=1, finish_reasons=['stop'], hit_input_token_cap=False)

        async def embed(texts, **kwargs):
            embedded.append(texts)
            if len(embedded) in unready:
                raise answered(502, 'honcho_upstream_unavailable')
            return [[.1]*settings.EMBEDDING.VECTOR_DIMENSIONS for _ in texts]
        deriver.honcho_llm_call, embedding_client.simple_batch_embed = think, embed
        # As run.py starts the worker.
        outage.bind_told(RepresentationManager, ('save_representation',), consumer, 'process_representation_tasks_batch', unreachable)
        boundary.bind_earlier(consumer, deriver, tracked_db, text, datetime.timedelta)
        boundary.bind_saving(crud, text)
        batch = (await self.db.execute(select(models.Message).where(models.Message.id.in_([m[0] for m in messages])))).scalars().all()
        self.db.expunge_all()
        await self.db.commit()
        await consumer.process_representation_tasks_batch(list(batch), None, observers=list(peers), observed='ada', queue_item_message_ids=[m[0] for m in messages])
        return [{n for n in range(1, 20) if f'message {n}<' in prompt or f'"message {n}"' in prompt} for prompt in shown]

    async def forget(self, *messages, removed=True):
        async with SessionLocal() as db:
            return await provenance.forget_messages(db, self.workspace, [m[1] for m in messages], self.session, removed)

    async def test_what_was_learned_from_a_message_removed_meanwhile_is_not_saved(self):
        for removed in (True, False):
            self.session = uuid.uuid4().hex*2
            messages = await self.say(12, peers=('ada',))

            async def during():
                self.assertEqual(await self.forget(messages[10], removed=removed), {'state': 'done', 'removed': 0, 'relearned': 0})
            await self.sql('DELETE FROM documents WHERE workspace_name=:workspace')
            shown = await self.learn(messages[9:], during, peers=('ada', 'ben') if removed else ('ada',))
            self.assertEqual(await self.facts(), {'learned at try 2'})
            self.assertEqual([11 in prompt for prompt in shown], [True, False])
            self.assertTrue({10, 12} <= shown[1], 'the others are learned again')

    async def test_a_removal_waits_for_a_save_that_has_begun(self):
        messages = await self.say(12, peers=('ada',))
        # The new fact says the same as an older one and takes over what that one cites, a message this batch never read.
        older = await self.fact('learned at try 1', cites=[messages[0]])
        await self.sql("UPDATE documents SET embedding=CAST(:vector AS vector),sync_state='synced' WHERE id=:id", id=older,
                       vector=str([.1]*settings.EMBEDDING.VECTOR_DIMENSIONS))
        candidates, answers = document._fetch_dup_candidates_by_id, []

        async def between(*args, **kwargs):
            answers.append(await self.forget(messages[0]))
            return await candidates(*args, **kwargs)
        self.addCleanup(setattr, document, '_fetch_dup_candidates_by_id', candidates)
        document._fetch_dup_candidates_by_id = between
        self.assertEqual(len(await self.learn(messages[11:])), 1)
        self.assertEqual((answers, await self.facts()), ([{'state': 'waiting'}], {'learned at try 1'}))
        self.assertEqual((await self.forget(messages[0]))['state'], 'done')

    async def test_what_one_observer_did_not_get_in_an_outage_is_learned_again(self):
        messages = await self.say(3, peers=('ada',))
        await crud.get_or_create_collection(self.db, self.workspace, observer='ada', observed='ada')
        with self.assertRaises(openai.APIStatusError):
            await self.learn(messages, peers=('ada', 'ada'), unready=(2,))

    async def test_a_message_shown_before_the_batch_counts_as_read(self):
        messages = await self.say(12, peers=('ada',))
        shown = await self.learn(messages[11:], lambda: self.forget(messages[6]))
        self.assertEqual(([7 in prompt for prompt in shown], await self.facts()), ([True, False], {'learned at try 2'}))

    async def test_nothing_is_asked_again_when_nothing_is_left_or_nothing_went(self):
        messages = await self.say(12, peers=('ada',))
        self.assertEqual(len(await self.learn(messages[11:], lambda: self.forget(messages[11]))), 1)
        self.assertEqual(await self.facts(), set())
        self.assertEqual(len(await self.learn(messages[10:11], lambda: self.forget(messages[2]))), 1)
        self.assertEqual(await self.facts(), {'learned at try 1'})


class LearnThroughAnOutage(Store):
    """Honcho's own worker, with a model that answers as told."""
    @classmethod
    def setUpClass(cls):
        cls.now, cls.pause = [0], outage.Pause(lambda: cls.now[0])
        settings.DERIVER.FLUSH_ENABLED, settings.DERIVER.WORKERS, queue_manager.RETRY_BACKOFF_SECONDS = True, 2, 0
        # As run.py starts the worker.
        exempt = claims.PAUSE_EXEMPT_TASK_TYPES
        outage.bind_claims((claims, queue_manager), exempt, cls.pause, false, and_)
        outage.bind_failures(queue_manager, exempt, cls.pause, unreachable, text, clock=lambda: cls.now[0])
        # Honcho's step that asks the model for a summary; everything around it is Honcho's own.
        async def summarize(*args, **kwargs):
            if cls.lost:
                raise cls.lost
            return SimpleNamespace(content='what was said', input_tokens=1, output_tokens=1, finish_reasons=['stop'])
        summarizer.create_short_summary = summarizer.create_long_summary = summarize
        outage.bind_told(summarizer, ('create_short_summary', 'create_long_summary'), summarizer, '_create_summary', unreachable)

    async def asyncSetUp(self):
        await super().asyncSetUp()
        await self.db.execute(text('DELETE FROM queue'))
        await self.db.commit()
        self.now[0] += 10*outage.LONGEST
        self.pause.streak, self.answer, self.unready, self.learned, type(self).lost = 0, None, None, [], None
        # Honcho's step that asks the model and stores what it learned.
        async def learn(messages, *args, queue_item_message_ids, **kwargs):
            if self.answer:
                raise self.answer
            self.learned += queue_item_message_ids

        async def embed(words):
            if self.unready:
                raise self.unready
        step = SimpleNamespace(process_representation_tasks_batch=learn)
        outage.bind_learning(step, embed, self.pause)
        self.addCleanup(setattr, queue_manager, 'process_representation_batch', queue_manager.process_representation_batch)
        queue_manager.process_representation_batch = step.process_representation_tasks_batch
        self.manager = queue_manager.QueueManager()

    def says(self, status, message, **headers):
        self.answer = type(self).lost = answered(status, message, **headers)

    async def work(self):
        """One poll of the worker: how many pieces of work it took."""
        taken = await self.manager.get_and_claim_work_units()
        for number, (key, claim) in enumerate(taken.items()):
            self.manager.track_worker_work_unit(str(number), key, claim)
            await self.manager.process_work_unit(key, str(number))
        return len(taken)

    async def failed(self):
        return await provenance.failed_learning_count(self.workspace, self.db)

    async def test_learning_waits_for_the_gateway_and_loses_nothing(self):
        messages = await self.say(6, learned=False)
        self.says(503, 'embedding_route_cooling_down', **{'Retry-After': '300'})
        self.unready = self.answer
        for _ in range(10):
            self.assertEqual(await self.work(), 2, 'each speaker is learned apart')
            self.assertEqual(await self.work(), 0, 'nothing more is taken during the wait')
            await self.db.execute(text("INSERT INTO queue(work_unit_key,task_type,payload,workspace_name) VALUES(:key,'deletion',:payload,:workspace)"),
                                  {'key': f'deletion:{self.workspace}:session:gone', 'workspace': self.workspace,
                                   'payload': '{"task_type":"deletion","deletion_type":"session","resource_id":"gone"}'})
            await self.db.commit()
            self.assertEqual(await self.work(), 1, 'a deletion is')
            self.now[0] += 300
        self.assertEqual(await self.failed(), {'failed': 0, 'unseen': 0, 'again': 0})
        self.answer = self.unready = None
        self.assertEqual(await self.work(), 2)
        self.assertEqual(sorted(self.learned), [message[0] for message in messages])
        self.assertNotIn('representation', [task[0] for task in await self.waiting()])

    async def test_a_task_that_failed_runs_again_by_itself_a_few_times_then_waits_for_the_owner(self):
        messages = await self.say(1, learned=False)
        self.says(502, 'honcho_upstream_unavailable')
        for _ in range(outage.TRIES):
            self.assertEqual(await self.failed(), {'failed': 0, 'unseen': 0, 'again': 0})
            await self.work()
            self.now[0] = max(self.now[0], self.pause.until)
        for times in range(1, len(outage.RESTS)+1):
            self.assertEqual(await self.failed(), {'failed': 1, 'unseen': 1, 'again': 1})
            self.answer = ValueError('an answer that is no JSON')
            self.now[0] += outage.AGAIN_EVERY
            self.assertEqual(await self.work(), 0, 'not before it rested')
            await self.sql("UPDATE queue SET payload=jsonb_set(payload,'{_nocheh_failed,at}',to_jsonb(now()-CAST(:rest AS interval))) WHERE workspace_name=:workspace",
                           rest=outage.RESTS[times-1])
            self.now[0] += outage.AGAIN_EVERY
            self.assertEqual(await self.work(), 1)
        self.assertEqual(await self.failed(), {'failed': 1, 'unseen': 1, 'again': 0})
        self.answer = None
        self.assertEqual(await provenance.retry_failed_learning(self.workspace, self.db), 1)
        self.assertEqual(await self.work(), 1)
        self.assertEqual(self.learned, [messages[0][0]])
        self.assertEqual(await self.failed(), {'failed': 0, 'unseen': 0, 'again': 0})

    async def test_what_failed_before_this_or_was_refused_never_runs_again_by_itself(self):
        await self.say(2, learned=False)
        await self.sql("UPDATE queue SET processed=true,error='lost in an earlier outage' WHERE workspace_name=:workspace")
        self.assertEqual(await self.failed(), {'failed': 2, 'unseen': 2, 'again': 0})
        await self.sql("UPDATE queue SET processed=false,error=NULL WHERE workspace_name=:workspace AND payload->>'observed'='ada'")
        self.says(403, 'memory_preparation_refused')
        self.assertEqual(await self.work(), 1)
        self.assertEqual(await self.failed(), {'failed': 2, 'unseen': 2, 'again': 0})
        self.now[0] += outage.AGAIN_EVERY
        self.assertEqual(await self.work(), 0)

    async def test_a_task_refused_when_it_ran_again_is_asked_no_more(self):
        await self.say(1, learned=False)
        self.answer = ValueError('an answer that is no JSON')
        self.assertEqual(await self.work(), 1)
        self.assertEqual(await self.failed(), {'failed': 1, 'unseen': 1, 'again': 1})
        self.says(403, 'memory_preparation_refused')
        await self.rested()
        self.assertEqual(await self.work(), 1)
        self.assertEqual(await self.failed(), {'failed': 1, 'unseen': 1, 'again': 0}, 'it waits for the owner now')
        await self.rested()
        self.assertEqual(await self.work(), 0)

    async def test_a_failure_the_owner_saw_counts_again_only_when_it_fails_again(self):
        await self.say(1, learned=False)
        self.answer = ValueError('an answer that is no JSON')
        self.assertEqual(await self.work(), 1)
        self.assertEqual(await provenance.see_failed_learning(self.workspace, self.db), 1)
        self.assertEqual(await self.failed(), {'failed': 1, 'unseen': 0, 'again': 0})
        self.assertEqual(await provenance.see_failed_learning(self.workspace, self.db), 0)
        await self.rested()
        self.assertEqual(await self.work(), 1, 'it still runs again by itself')
        self.assertEqual(await self.failed(), {'failed': 1, 'unseen': 1, 'again': 1})

    async def rested(self):
        """Long enough for a marked failure to run again."""
        await self.sql("""UPDATE queue SET payload=jsonb_set(payload,'{_nocheh_failed,at}',to_jsonb(now()-interval '2 days'))
            WHERE workspace_name=:workspace AND payload ? '_nocheh_failed'""")
        self.now[0] += outage.AGAIN_EVERY

    async def test_a_summary_waits_through_an_outage_and_is_made_after_it(self):
        await self.say(20, learned=False)
        await self.sql("DELETE FROM queue WHERE workspace_name=:workspace AND task_type<>'summary'")
        self.says(403, 'monthly_thinking_limit_reached')
        for _ in range(2):
            self.assertEqual(await self.work(), 1)
            self.assertEqual(await self.work(), 0, 'the limit is no fault of the summary')
            self.now[0] = self.pause.until
        self.says(502, 'honcho_upstream_unavailable')
        for _ in range(outage.TRIES):
            self.assertEqual(await self.failed(), {'failed': 0, 'unseen': 0, 'again': 0})
            self.assertEqual(await self.work(), 1)
            self.now[0] = max(self.now[0], self.pause.until)
        self.assertEqual(await self.failed(), {'failed': 1, 'unseen': 1, 'again': 1})
        self.assertEqual(await self.summaries(), [])
        self.answer = type(self).lost = None
        await self.rested()
        self.assertEqual(await self.work(), 1, "without the mark in it, which Honcho's own check refuses")
        self.assertEqual(await self.failed(), {'failed': 0, 'unseen': 0, 'again': 0})
        self.assertEqual(await self.summaries(), [provenance.SHORT_SUMMARY])


if __name__ == '__main__':
    unittest.main()
