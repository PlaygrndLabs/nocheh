import unittest
from .provenance import (COVERAGE_SQL, DESCENDANTS_SQL, DOCUMENTS_SQL, MESSAGES_SQL, ancestry, citation_coverage, fact_batches, failed_learning_count,
    failed_queue_items, provenance, retry_failed_learning, see_failed_learning, session_descendants)


class ProvenanceTests(unittest.IsolatedAsyncioTestCase):
    async def test_failed_queue_items_is_scoped_and_returns_no_error_content(self):
        class Result:
            def __init__(self, failed): self.failed=failed
            def scalar_one(self): return self.failed
        class Database:
            def __init__(self): self.calls=[];self.failed=True
            async def execute(self, statement, values):
                self.calls.append((str(statement),values));return Result(self.failed)
        db=Database()
        self.assertTrue(await failed_queue_items('owned-workspace',db))
        sql,values=db.calls[-1]
        self.assertEqual(values,{'workspace':'owned-workspace'})
        self.assertIn('processed AND error IS NOT NULL',sql)
        self.assertIn("task_type IN ('representation','summary')",sql)
        self.assertNotIn('dream',sql,'a failed old-fact clean-up learned nothing new, so it never holds the workspace unready')
        db.failed=False
        self.assertFalse(await failed_queue_items('owned-workspace',db))
        from datetime import datetime, timezone
        since=datetime(2026,10,18,tzinfo=timezone.utc)
        await failed_queue_items('owned-workspace',db,since)
        sql,values=db.calls[-1]
        self.assertEqual(values,{'workspace':'owned-workspace','since':since})
        self.assertIn('created_at > :since',sql,'failures Nocheh already saw no longer hold the workspace')

    async def test_failed_learning_is_counted_and_returned_to_the_queue_only_for_its_workspace(self):
        class Result:
            rowcount=3
            def one(self): return 3,2,1
        class Database:
            def __init__(self): self.calls=[];self.commits=0
            async def execute(self, statement, values):
                self.calls.append((' '.join(str(statement).split()),values));return Result()
            async def commit(self): self.commits+=1
        db=Database()
        self.assertEqual(await failed_learning_count('owned-workspace',db),{'failed':3,'unseen':2,'again':1})
        self.assertEqual(await see_failed_learning('owned-workspace',db),3)
        self.assertEqual(await retry_failed_learning('owned-workspace',db),3)
        self.assertEqual(db.commits,2)
        for sql,values in db.calls:
            self.assertEqual(values,{'workspace':'owned-workspace'})
            self.assertIn('workspace_name=:workspace',sql)
            self.assertIn("task_type IN ('representation','summary','dream') AND processed AND error IS NOT NULL",sql)
        retry=db.calls[-1][0]
        self.assertTrue(retry.startswith('UPDATE queue SET processed=false, error=NULL'),'a retried task is unprocessed again, with no error kept')
        self.assertNotIn('messages',retry,'retrying never changes or resends a saved message')

    async def test_ancestry_follows_parents_deduplicates_cycles_and_reports_missing_evidence(self):
        a, b, c = 'a'*21, 'b'*21, 'c'*21
        rows = {a: {'id': a, 'source_ids': [b,c]}, b: {'id': b, 'source_ids': [a], 'message_ids': [1,2]}}
        reads = []

        async def documents(ids):
            reads.extend(ids)
            return [rows[v] for v in ids if v in rows]

        async def messages(ids):
            self.assertEqual(ids, [1,2])
            return [{'id':1,'public_id':'m'*21,'receipt_id':'f'*64}]

        result = await ancestry([a], documents, messages)
        self.assertEqual(reads, [a,b,c])
        self.assertEqual(result['messages'], [{'message_id':'m'*21,'receipt_id':'f'*64}])
        self.assertIn('conclusion_unavailable', result['limitations'])
        self.assertIn('message_unavailable', result['limitations'])
        self.assertEqual([n['exact_citations'] for n in result['nodes']], [None, False], 'a parent-only node brings no messages; a batch is not a citation')
        self.assertIn('ancestry_is_not_an_exact_citation', result['limitations'])
        self.assertFalse(result['exact_citations'])

    async def test_cited_messages_replace_the_batch_per_conclusion_and_come_first(self):
        root, parent, other = 'r'*21, 'p'*21, 'o'*21
        rows = {root: {'id': root, 'source_ids': [parent], 'cited_ids': [5,3], 'message_ids': [3,4,5,6]},
                parent: {'id': parent, 'deleted': True, 'cited_ids': None, 'message_ids': [7]},
                other: {'id': other, 'cited_ids': [], 'message_ids': [8]}}
        async def documents(ids): return [rows[v] for v in ids if v in rows]
        loads = []
        async def messages(ids):
            loads.append(ids)
            return [{'id':v,'public_id':str(v).zfill(21),'receipt_id':str(v)*64} for v in reversed(ids)]
        result = await ancestry([root], documents, messages)
        self.assertEqual(loads, [[5,3,7]], 'a cited conclusion brings only the messages it cites, in citation order, before any batch')
        self.assertEqual([m['message_id'] for m in result['messages']], ['5'.zfill(21),'3'.zfill(21),'7'.zfill(21)])
        self.assertEqual(result['nodes'], [{'id':root,'parents':[parent],'deleted':False,'exact_citations':True},
                                           {'id':parent,'parents':[],'deleted':True,'exact_citations':False}], 'a deleted ancestor still counts')
        self.assertIn('ancestry_is_not_an_exact_citation', result['limitations'])
        self.assertFalse(result['exact_citations'], 'one uncited conclusion makes the chain inexact')
        rows[parent] = {'id': parent, 'source_ids': [], 'cited_ids': [7], 'message_ids': [7,9]}
        result = await ancestry([root], documents, messages)
        self.assertTrue(result['exact_citations'])
        self.assertNotIn('ancestry_is_not_an_exact_citation', result['limitations'])
        rows[root]['cited_ids'] = None
        rows[parent] = {'id': parent, 'cited_ids': [7]}
        self.assertFalse((await ancestry([root], documents, messages))['exact_citations'], 'an older conclusion without citations keeps its batch')
        result = await ancestry([other], documents, messages)
        self.assertEqual((result['nodes'][0]['exact_citations'], result['exact_citations'], loads[-1]), (False, False, [8]), 'no cited rows falls back')
        rows[root] = {'id': root, 'source_ids': [parent]}
        result = await ancestry([root], documents, messages)
        self.assertEqual([n['exact_citations'] for n in result['nodes']], [None, True])
        self.assertTrue(result['exact_citations'], 'a derived conclusion is exact through cited parents')

    async def test_cited_messages_win_the_message_limit(self):
        root, parent = 'r'*21, 'p'*21
        rows = {root: {'id': root, 'source_ids': [parent], 'message_ids': [1,2]}, parent: {'id': parent, 'cited_ids': [9]}}
        async def documents(ids): return [rows[v] for v in ids if v in rows]
        loads = []
        async def messages(ids): loads.append(ids); return []
        result = await ancestry([root], documents, messages, max_messages=2)
        self.assertEqual(loads, [[9,1]])
        self.assertIn('message_limit', result['limitations'])

    def test_documents_query_reads_citations_within_the_conclusions_tenant_and_workspace(self):
        sql = ' '.join(DOCUMENTS_SQL.split())
        self.assertIn('FROM documents d WHERE d.workspace_name=:workspace AND d.id=ANY(:ids)', sql)
        self.assertIn('FROM conclusion_source_messages s JOIN messages m ON m.tenant_id=s.tenant_id AND m.public_id=s.message_id', sql)
        self.assertIn('WHERE s.tenant_id=d.tenant_id AND s.conclusion_id=d.id ORDER BY s.position', sql)
        self.assertIn('d.deleted_at IS NOT NULL AS deleted', sql, 'deleted ancestors are reported, not hidden')

    async def test_depth_node_queue_and_message_limits_are_bounded(self):
        reads = []
        async def documents(ids):
            reads.extend(ids)
            return [{'id':ids[0], 'source_ids':[str(i).zfill(21) for i in range(1,1000)], 'message_ids':list(range(1,1000))}]
        async def messages(ids):
            self.assertLessEqual(len(ids), 3)
            return []
        result = await ancestry(['0'*21], documents, messages, max_nodes=2, max_depth=1, max_messages=3)
        self.assertEqual(len(reads), 2)
        self.assertIn('ancestry_limit', result['limitations'])
        self.assertIn('depth_limit', result['limitations'])
        self.assertIn('message_limit', result['limitations'])

    async def test_no_message_metadata_is_an_explicit_limitation(self):
        async def documents(ids): return [{'id':ids[0]}]
        async def messages(ids): self.fail('no fabricated message lookup')
        result = await ancestry(['a'*21], documents, messages)
        self.assertEqual(result['messages'], [])
        self.assertIn('message_links_unavailable', result['limitations'])
        with self.assertRaises(ValueError):
            await ancestry(['invalid'], documents, messages)


def message_rows(ids):
    return [{'id': v, 'public_id': str(v).zfill(21), 'receipt_id': ('%02d' % (v % 100)) * 32} for v in reversed(ids)]


def public(*ids):
    return [{'message_id': str(v).zfill(21), 'receipt_id': ('%02d' % (v % 100)) * 32} for v in ids]


class FactBatchTests(unittest.IsolatedAsyncioTestCase):
    """Facts mode: one node per conclusion with its own messages, never a parent's."""

    async def run_batches(self, rows, roots, **body):
        reads, loads = [], []
        async def documents(ids):
            reads.append(list(ids))
            return [rows[v] for v in ids if v in rows]
        async def messages(ids, limit=256):
            loads.append((list(ids), limit))
            return message_rows(ids)
        result = await provenance({'conclusion_ids': roots, 'depth': 0, 'per_node': True, **body}, documents, messages)
        return result, reads, loads

    async def test_each_conclusion_brings_its_own_messages(self):
        cited, uncited, parent = 'c'*21, 'u'*21, 'p'*21
        rows = {cited: {'id': cited, 'source_ids': [parent], 'cited_ids': [5, 3], 'message_ids': [3, 4, 5]},
                uncited: {'id': uncited, 'cited_ids': None, 'message_ids': [7, 8, 7]}}
        result, reads, loads = await self.run_batches(rows, [uncited, cited, uncited])
        self.assertEqual(reads, [[uncited, cited]], 'one read for every conclusion, and parents are never followed')
        self.assertEqual(loads, [([7, 8, 5, 3], 4)], 'one read for every message')
        self.assertEqual(result['roots'], [uncited, cited])
        self.assertEqual(result['nodes'], [
            {'id': uncited, 'parents': [], 'deleted': False, 'exact_citations': False, 'messages': public(7, 8), 'messages_truncated': False},
            {'id': cited, 'parents': [parent], 'deleted': False, 'exact_citations': True, 'messages': public(5, 3), 'messages_truncated': False}])
        self.assertNotIn('messages', result, 'facts mode never flattens messages across conclusions')
        self.assertIn('ancestry_is_not_an_exact_citation', result['limitations'])

    async def test_a_batch_brings_its_first_messages_and_says_it_left_some_out(self):
        root = 'r'*21
        rows = {root: {'id': root, 'message_ids': list(range(1, 13))}}
        result, _, loads = await self.run_batches(rows, [root])
        self.assertEqual(loads, [(list(range(1, 9)), 8)])
        self.assertEqual((result['nodes'][0]['messages'], result['nodes'][0]['messages_truncated']), (public(*range(1, 9)), True))
        self.assertIn('message_limit', result['limitations'])
        rows[root] = {'id': root, 'message_ids': [1, 2], 'messages_truncated': True}
        result, _, _ = await self.run_batches(rows, [root])
        self.assertTrue(result['nodes'][0]['messages_truncated'], 'a batch the store already cut is not complete')

    async def test_old_shape_conclusions_and_missing_rows(self):
        old, bare, gone, odd = 'o'*21, 'b'*21, 'g'*21, 'x'*21
        rows = {old: {'id': old, 'message_ids': [4]}, bare: {'id': bare}, odd: {'id': odd, 'cited_ids': [], 'message_ids': 'not a list'}}
        result, _, _ = await self.run_batches(rows, [old, bare, gone, odd])
        self.assertEqual([(n['id'], n['exact_citations'], n['messages'], n['messages_truncated']) for n in result['nodes']], [
            (old, False, public(4), False), (bare, None, [], False), (odd, None, [], False)],
            'a conclusion from before citations keeps its batch; one with no links brings nothing; a missing one has no node')
        self.assertIn('conclusion_unavailable', result['limitations'])
        self.assertIn('message_links_unavailable', result['limitations'])

    async def test_unreadable_messages_are_left_out_and_counted(self):
        root = 'r'*21
        rows = {root: {'id': root, 'message_ids': [1, 2, 3]}}
        async def documents(ids): return [rows[root]]
        async def messages(ids, limit=256): return [{'id': 1, 'public_id': '1'.zfill(21), 'receipt_id': 'not a receipt'}, *message_rows([3])]
        result = await fact_batches({'conclusion_ids': [root], 'depth': 0, 'per_node': True}, documents, messages)
        self.assertEqual(result['nodes'][0]['messages'], public(3))
        self.assertTrue(result['nodes'][0]['messages_truncated'])
        self.assertTrue({'message_unavailable', 'ingestion_reference_unavailable'} <= set(result['limitations']))
        async def missing(ids, limit=256): return message_rows([1, 3])
        result = await fact_batches({'conclusion_ids': [root], 'depth': 0, 'per_node': True}, documents, missing)
        self.assertEqual((result['nodes'][0]['messages'], result['nodes'][0]['messages_truncated']), (public(1, 3), True),
                         'a message Honcho no longer has makes the list incomplete')
        async def stray(ids, limit=256): return message_rows([99])
        with self.assertRaises(ValueError):
            await fact_batches({'conclusion_ids': [root], 'depth': 0, 'per_node': True}, documents, stray)

    async def test_invalid_requests_never_reach_the_store(self):
        async def documents(ids): self.fail('invalid request reached the store')
        async def messages(ids, limit=256): self.fail('invalid request reached the store')
        root = 'r'*21
        for body in [{'conclusion_ids': [root], 'depth': 1, 'per_node': True}, {'conclusion_ids': [root], 'depth': False, 'per_node': True},
                     {'conclusion_ids': [root], 'per_node': 'yes'}, {'conclusion_ids': [root], 'per_node': True, 'other': 1},
                     {'conclusion_ids': [], 'per_node': True}, {'conclusion_ids': ['short'], 'per_node': True},
                     {'conclusion_ids': [str(i).zfill(21) for i in range(129)], 'per_node': True}]:
            with self.assertRaises(ValueError, msg=str(body)):
                await provenance(body, documents, messages)
        rows = {str(i).zfill(21): {'id': str(i).zfill(21)} for i in range(128)}
        result, _, _ = await self.run_batches(rows, list(rows))
        self.assertEqual(len(result['nodes']), 128, 'facts mode takes up to 128 conclusions, more than the trace\'s 32')

    async def test_without_facts_mode_the_route_keeps_the_flat_trace(self):
        root = 'r'*21
        async def documents(ids): return [{'id': root, 'cited_ids': [2]}]
        async def messages(ids, limit=256): return message_rows(ids)
        result = await provenance({'conclusion_ids': [root]}, documents, messages)
        self.assertEqual(result['messages'], public(2))
        self.assertNotIn('messages', result['nodes'][0])

    def test_message_query_is_bounded_by_its_caller(self):
        self.assertIn('LIMIT :limit', MESSAGES_SQL)
        self.assertIn('workspace_name=:workspace', MESSAGES_SQL)


class CoverageTests(unittest.IsolatedAsyncioTestCase):
    async def test_coverage_is_counts_of_live_explicit_conclusions(self):
        class Result:
            def mappings(self): return self
            def one(self): return {'explicit': 10, 'cited': 6, 'batch_only': 3}
        class Database:
            def __init__(self): self.calls = []
            async def execute(self, statement, values):
                self.calls.append((' '.join(str(statement).split()), values)); return Result()
        db = Database()
        self.assertEqual(await citation_coverage('owned-workspace', db), {'explicit': 10, 'cited': 6, 'batch_only': 3, 'none': 1})
        sql, values = db.calls[0]
        self.assertEqual(values, {'workspace': 'owned-workspace'})
        self.assertIn("d.workspace_name=:workspace AND d.level='explicit' AND d.deleted_at IS NULL", sql)
        self.assertIn('AND NOT EXISTS (SELECT 1 FROM sessions x WHERE x.tenant_id=d.tenant_id AND x.workspace_name=d.workspace_name '
                      'AND x.name=d.session_name AND x.deleted_at IS NOT NULL)', sql, 'conclusions of a deleted session are not counted')
        self.assertIn('count(*) FILTER (WHERE NOT cited AND batch) AS batch_only', sql)
        self.assertIn("AND d.observer NOT LIKE 'scope.%'", sql, 'a memory wall\'s copies are not counted again')
        self.assertNotIn('content', COVERAGE_SQL, 'counts only, never a conclusion\'s text')


if __name__ == '__main__': unittest.main()


class SessionDescendantTests(unittest.IsolatedAsyncioTestCase):
    async def test_descendants_are_bounded_and_report_more(self):
        calls = []
        async def load(session, limit):
            calls.append((session, limit))
            return [(str(i).zfill(21), False) for i in range(limit)]
        result = await session_descendants({'session_id': 'a'*64, 'limit': 2}, load)
        self.assertEqual(calls, [('a'*64, 3)])
        self.assertEqual(result, {'ids': ['0'*21, '0'*20+'1'], 'truncated': True})

    async def test_hidden_descendants_are_released_and_only_live_ones_returned(self):
        released = []
        async def load(session, limit): return [('h'*21, True), ('l'*21, False)]
        async def release(ids): released.append(ids)
        self.assertEqual(await session_descendants({'session_id': 'a'*64}, load, release), {'ids': ['l'*21], 'truncated': False})
        self.assertEqual(released, [['h'*21]], 'a forgotten source takes its hidden descendants with it')
        with self.assertRaises(ValueError):
            await session_descendants({'session_id': 'a'*64}, load)

    async def test_hidden_pages_cursor_and_restore_requests(self):
        from .provenance import HIDDEN_AT, HIDDEN_LIST_SQL, RESTORE_HIDDEN_SQL, hidden_cursor, hidden_page, restore_ids
        from .boundary import HIDE_SQL
        self.assertIn(HIDDEN_AT.split("'")[1], HIDE_SQL, 'the deriver hides with the same time the routes look for')
        self.assertEqual(hidden_cursor(''), (None, None))
        self.assertEqual(hidden_cursor('2026-11-24T17:28:28.750034Z '+'b'*21), ('2026-11-24T17:28:28.750034Z', 'b'*21))
        for bad in ['x', "2026' OR 1=1 "+'b'*21, '2026 short', 'a b c']:
            with self.assertRaises(ValueError): hidden_cursor(bad)
        row = lambda i: {'id': i*21, 'content': 'c', 'level': 'explicit', 'observer': 'p', 'observed': 'p', 'created_at': '2026-01-01',
                         'reason': 'odd', 'hidden_at': '2026-11-24T00:00:00Z', 'copied_from': None}
        page = hidden_page([row('a'), row('b')], 1)
        self.assertEqual([item['id'] for item in page['items']], ['a'*21])
        self.assertEqual(page['items'][0]['reason'], 'replaced')
        self.assertEqual(page['next'], '2026-11-24T00:00:00Z '+'a'*21)
        self.assertEqual(restore_ids({'ids': ['a'*21, 'a'*21]}), ['a'*21])
        for bad in [{}, {'ids': []}, {'ids': ['x']}, {'ids': ['a'*21]*51}, {'ids': ['a'*21], 'more': 1}]:
            with self.assertRaises(ValueError): restore_ids(bad)
        self.assertIn("copied_from'=ANY(:ids)", RESTORE_HIDDEN_SQL, 'bringing a fact back brings back its wall copies')
        self.assertIn('workspace_name=:workspace', HIDDEN_LIST_SQL)
        self.assertIn("'nocheh_used_at'", RESTORE_HIDDEN_SQL, 'bringing a fact back counts as a use, so it is not hidden again next day')

    async def test_used_and_hide_unused_requests(self):
        from datetime import datetime, timedelta, timezone
        from .provenance import HIDE_UNUSED_SQL, USED_SQL, hide_unused_request, used_ids
        self.assertEqual(used_ids({'ids': ['a'*21, 'a'*21, 'b'*21]}), ['a'*21, 'b'*21])
        for bad in [{}, {'ids': []}, {'ids': ['x']}, {'ids': ['a'*21]*201}, {'ids': ['a'*21], 'more': 1}]:
            with self.assertRaises(ValueError): used_ids(bad)
        now = datetime(2026, 11, 24, tzinfo=timezone.utc)
        before = (now - timedelta(days=180)).isoformat()
        self.assertEqual(hide_unused_request({'before': before, 'limit': 200}, now), (now - timedelta(days=180), 200))
        for bad in [{'before': before}, {'before': before, 'limit': 0}, {'before': before, 'limit': 501}, {'before': before, 'limit': True},
                    {'before': '2026-01-01T00:00:00', 'limit': 1}, {'before': 'soon', 'limit': 1}, {'before': before, 'limit': 1, 'x': 1}]:
            with self.assertRaises(ValueError): hide_unused_request(bad, now)
        with self.assertRaisesRegex(ValueError, 'hide_unused_too_recent'):
            hide_unused_request({'before': (now - timedelta(days=29)).isoformat(), 'limit': 1}, now)
        self.assertIn("now()-interval '1 day'", USED_SQL, 'a fact\'s use is written at most once a day')
        self.assertIn('deleted_at IS NULL', USED_SQL)
        # One family: a fact and its wall copies, kept while any of them was learned, read or said again since `before`.
        self.assertIn("COALESCE(d.internal_metadata->>'copied_from', d.id) AS family", HIDE_UNUSED_SQL)
        self.assertIn('conclusion_source_messages', HIDE_UNUSED_SQL)
        self.assertIn("internal_metadata->>'copied_from' IN (SELECT family FROM stale)", HIDE_UNUSED_SQL)
        self.assertIn("'reason','unused'", HIDE_UNUSED_SQL)
        self.assertEqual(HIDE_UNUSED_SQL.count('workspace_name=:workspace'), 2)

    async def test_invalid_requests_never_reach_the_store(self):
        async def load(session, limit): self.fail('invalid request reached the store')
        for body in [{'session_id': 'short'}, {'session_id': 'a'*64, 'limit': 101}, {'session_id': 'a'*64, 'limit': True},
                     {'session_id': 'a'*64, 'other': 1}, []]:
            with self.assertRaises(ValueError):
                await session_descendants(body, load)

    async def test_a_deleted_session_is_gone_only_once_its_row_is(self):
        from .provenance import SESSION_STATE_SQL, session_state
        rows = {'a'*64: (True, 1), 'b'*64: (False, 1), 'c'*64: (False, 0)}
        async def load(session): return rows[session]
        # Honcho's DELETE archives a session and its queue deletes it later; until then its messages stay readable.
        self.assertEqual(await session_state({'session_id': 'a'*64}, load), {'state': 'live'})
        self.assertEqual(await session_state({'session_id': 'b'*64}, load), {'state': 'archived'})
        self.assertEqual(await session_state({'session_id': 'c'*64}, load), {'state': 'gone'})
        async def unreached(session): self.fail('invalid request reached the store')
        for body in [{'session_id': 'short'}, {'session_id': 'a'*64, 'limit': 1}, {}, [], {'session_id': 1}]:
            with self.assertRaises(ValueError):
                await session_state(body, unreached)
        self.assertIn('workspace_name=:workspace AND name=:session', SESSION_STATE_SQL)
        self.assertNotIn('is_active', SESSION_STATE_SQL.split('WHERE')[1], 'an archived session still counts until its row is gone')

    async def test_a_live_session_says_how_many_conclusions_its_deletion_removes(self):
        from .provenance import SESSION_CONCLUSIONS_SQL, session_state
        rows = {'a'*64: (True, 1), 'b'*64: (False, 1)}
        async def load(session): return rows[session]
        async def conclusions(session): return 7
        # The count goes to Nocheh's deletion record, which said 0 for every deleted session (ADR-0357).
        self.assertEqual(await session_state({'session_id': 'a'*64}, load, conclusions), {'state': 'live', 'conclusions': 7})
        self.assertEqual(await session_state({'session_id': 'b'*64}, load, conclusions), {'state': 'archived'})
        for part in ('workspace_name=:workspace', 'session_name=:session', 'deleted_at IS NULL'):
            self.assertIn(part, SESSION_CONCLUSIONS_SQL)

    async def test_a_forget_request_names_messages_of_one_session_and_whether_they_were_removed(self):
        from .provenance import forget_request
        body = {'message_ids': ['m'*21, 'n'*21, 'm'*21], 'session_id': 'a'*64, 'removed': True}
        self.assertEqual(forget_request(body), (['m'*21, 'n'*21], 'a'*64, True))
        self.assertEqual(forget_request({**body, 'removed': False})[2], False)
        for bad in [{}, [], None, {**body, 'message_ids': []}, {**body, 'message_ids': ['x']}, {**body, 'message_ids': ['m'*21]*501}, {**body, 'message_ids': 'm'*21},
                    {**body, 'session_id': 'a'}, {**body, 'session_id': None}, {**body, 'removed': 1}, {**body, 'other': 1}, {'message_ids': ['m'*21], 'session_id': 'a'*64}]:
            with self.assertRaises(ValueError):
                forget_request(bad)

    async def test_a_removed_message_takes_each_summary_that_may_hold_its_words(self):
        from .provenance import LONG_SUMMARY, SHORT_SUMMARY, summaries_holding, summary_marks
        both = {SHORT_SUMMARY: {'message_id': 40}, LONG_SUMMARY: {'message_id': 30}}
        self.assertEqual(summaries_holding(both, [41], False), [], 'a message after both is in neither')
        self.assertEqual(summaries_holding(both, [35, 50], False), [SHORT_SUMMARY])
        self.assertEqual(summaries_holding(both, [30], False), sorted(both))
        self.assertEqual(summaries_holding(both, [], True), sorted(both), 'where a message forgotten earlier stood is unknown')
        self.assertEqual(summaries_holding({SHORT_SUMMARY: {'content': 'x'}, LONG_SUMMARY: 'x'}, [99], False), sorted(both), 'one that does not say how far it goes may hold it')
        for none in (None, [], 'x', {}):
            self.assertEqual(summaries_holding(none, [1], True), [])
        # Made again: the newest short step, the last long ones, and those that still waited on the message.
        self.assertEqual(summary_marks([SHORT_SUMMARY], [], 57, 20, 60), [40])
        self.assertEqual(summary_marks([LONG_SUMMARY], [], 250, 20, 60), [120, 180, 240])
        self.assertEqual(summary_marks([SHORT_SUMMARY, LONG_SUMMARY], [20, 60, 80], 70, 20, 60), [20, 60])
        self.assertEqual(summary_marks([SHORT_SUMMARY, LONG_SUMMARY], [], 19, 20, 60), [], 'a short session has none yet')

    async def test_forgetting_a_message_touches_only_its_workspace(self):
        # What these do to Honcho's tables is tested on a real Honcho store: tools/development/honcho_plugin_tests.py.
        from . import provenance
        for name in ('FORGET_TARGETS_SQL', 'FORGET_TASKS_SQL', 'FORGET_CONCLUSIONS_SQL', 'FORGET_AGAIN_SQL', 'FORGET_MESSAGES_SQL', 'SESSION_SUMMARIES_SQL',
                     'FORGET_SUMMARIES_SQL', 'SUMMARY_MARK_SQL', 'LAST_PLACE_SQL', 'MESSAGE_DESCENDANTS_SQL', 'FORGET_LOCK_SQL', 'FORGET_NOTE_SQL'):
            self.assertIn('workspace_name=:workspace', getattr(provenance, name), name)

    async def test_a_removed_message_reaches_as_far_as_learning_reads_back(self):
        from . import boundary, provenance
        self.assertEqual(provenance.FORGET_READ_BEFORE, boundary.EARLIER_LIMIT+1, 'the earlier messages, and the one before the batch')
        self.assertEqual(provenance.FORGET_READ_MINUTES, boundary.EARLIER_MINUTES)
        self.assertEqual(provenance.FORGET_ALONE_SQL.replace('_lock(', '_lock_shared('), boundary.SAVING_SQL, 'a save and a removal wait for each other')

    async def test_an_archived_session_whose_deletion_failed_is_queued_again_a_few_times(self):
        from .provenance import DELETION_QUEUE_SQL, DELETION_RETRIES, delete_again
        queued = []
        async def enqueue(session): queued.append(session)
        def loader(active, rows, waiting, failed):
            async def load(session): return active, rows, waiting, failed
            return load
        session = {'session_id': 'a'*64}
        # Honcho never runs a failed deletion task again, so an archived session with none waiting gets one (ADR-0339).
        self.assertEqual(await delete_again(session, loader(False, 1, 0, 1), enqueue), {'queued': True, 'failed': 1})
        self.assertEqual(queued, ['a'*64])
        # Nothing while one waits, after a few failures, or for a live or gone session.
        for state in [(False, 1, 1, 0), (False, 1, 0, DELETION_RETRIES), (True, 1, 0, 0), (False, 0, 0, 0)]:
            self.assertFalse((await delete_again(session, loader(*state), enqueue))['queued'], state)
        self.assertEqual(queued, ['a'*64])
        async def unreached(session): self.fail('invalid request reached the store')
        for body in [{'session_id': 'short'}, {}, [], {'session_id': 'a'*64, 'limit': 1}]:
            with self.assertRaises(ValueError):
                await delete_again(body, unreached, enqueue)
        for part in ("workspace_name=:workspace", "task_type='deletion'", "payload->>'deletion_type'='session'", "payload->>'resource_id'=:session"):
            self.assertIn(part, DELETION_QUEUE_SQL)

    async def test_query_excludes_the_session_itself_and_deleted_conclusions(self):
        self.assertIn('session_name IS DISTINCT FROM :session', DESCENDANTS_SQL)
        self.assertIn('deleted_at IS NULL OR d.deleted_at>=', DESCENDANTS_SQL, 'hidden conclusions are walked through too')
        self.assertIn('tree.depth<8', DESCENDANTS_SQL)


class OwnerFactTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_owner_hides_a_fact_with_its_wall_copies(self):
        from .provenance import HIDDEN_AT, HIDE_FAMILY_SQL, HIDDEN_REASONS, fact_ids, hidden_page
        self.assertEqual(fact_ids({'ids': ['a'*21, 'a'*21]}, 'invalid_hide_request'), ['a'*21])
        for bad in [{}, {'ids': []}, {'ids': ['x']}, {'ids': ['a'*21]*51}, {'ids': ['a'*21], 'more': 1}, None]:
            with self.assertRaisesRegex(ValueError, 'invalid_hide_request'): fact_ids(bad, 'invalid_hide_request')
        # Hidden as the clean-ups hide, so Hidden facts lists it and it can be brought back; a wall copy hides its family.
        self.assertIn(HIDDEN_AT, HIDE_FAMILY_SQL)
        self.assertIn("COALESCE(internal_metadata->>'copied_from', id) AS family", HIDE_FAMILY_SQL)
        self.assertIn("internal_metadata->>'copied_from' IN (SELECT family FROM chosen)", HIDE_FAMILY_SQL)
        self.assertIn('workspace_name=:workspace', HIDE_FAMILY_SQL)
        self.assertEqual(HIDDEN_REASONS, ('replaced', 'unused', 'owner', 'corrected'))
        row = lambda reason: {'id': 'a'*21, 'content': 'c', 'level': 'explicit', 'observer': 'p', 'observed': 'p', 'created_at': '2026-01-01',
                              'reason': reason, 'hidden_at': '2026-12-18T00:00:00Z', 'copied_from': None}
        self.assertEqual([hidden_page([row(reason)], 1)['items'][0]['reason'] for reason in ('owner', 'corrected', 'odd')],
                         ['owner', 'corrected', 'replaced'])

    async def test_a_correction_replaces_a_fact_and_each_wall_copy_and_is_made_once(self):
        from .provenance import LINK_CORRECTION_SQL, correct_fact, correction_request
        self.assertEqual(correction_request({'id': 'a'*21, 'content': '  Works at the new studio.  '}), ('a'*21, 'Works at the new studio.'))
        for bad in [{'id': 'a'*21}, {'id': 'x', 'content': 'c'}, {'id': 'a'*21, 'content': '   '}, {'id': 'a'*21, 'content': 'c'*2001},
                    {'id': 'a'*21, 'content': 1}, {'id': 'a'*21, 'content': 'c', 'more': 1}]:
            with self.assertRaisesRegex(ValueError, 'invalid_correction_request'): correction_request(bad)
        old, copy, new, new_copy = 'o'*21, 'c'*21, 'n'*21, 'm'*21
        calls = []
        state = {'corrected': None}

        async def family_of(value): return {old: old, copy: old}.get(value)
        async def corrected(family): return state['corrected']
        async def load(family, limit):
            return [{'id': old, 'observer': 'person_x', 'observed': 'person_x', 'session_name': 's'*64, 'copied_from': None},
                    {'id': copy, 'observer': 'scope.w1', 'observed': 'person_x', 'session_name': 's'*64, 'copied_from': old}]
        async def create(targets, words): calls.append(('create', targets, words)); return [new, new_copy]
        async def link(root, family, ids): calls.append(('link', root, family, ids))
        async def hide(families, reason): calls.append(('hide', families, reason)); return [old, copy]

        # Asked from a wall copy, the whole family is corrected: a new fact for the person and one for the wall.
        self.assertEqual(await correct_fact(copy, 'Works at the new studio.', family_of, corrected, load, create, link, hide),
                         {'id': new, 'hidden': [old, copy]})
        self.assertEqual(calls, [('create', [('person_x', 'person_x', 's'*64), ('scope.w1', 'person_x', 's'*64)], 'Works at the new studio.'),
                                 ('link', new, old, [new, new_copy]), ('hide', [old], 'corrected')])
        self.assertIn("'copied_from',CAST(:root AS text)", LINK_CORRECTION_SQL, 'the new copies belong to the new fact')
        # Asked again, it answers the correction already made and makes nothing.
        calls.clear(); state['corrected'] = new
        self.assertEqual(await correct_fact(old, 'Works at the new studio.', family_of, corrected, load, create, link, hide), {'id': new, 'hidden': []})
        self.assertEqual(calls, [])
        # An unknown fact, or one whose own fact is gone, is not found; nothing is made.
        state['corrected'] = None
        with self.assertRaisesRegex(LookupError, 'fact_not_found'):
            await correct_fact('z'*21, 'w', family_of, corrected, load, create, link, hide)
        async def copies_only(family, limit): return (await load(family, limit))[1:]
        with self.assertRaisesRegex(LookupError, 'fact_not_found'):
            await correct_fact(old, 'w', family_of, corrected, copies_only, create, link, hide)
        # Honcho making fewer facts than asked stops before anything is hidden.
        async def short(targets, words): return [new]
        with self.assertRaisesRegex(RuntimeError, 'correction_not_created'):
            await correct_fact(old, 'w', family_of, corrected, load, short, link, hide)
        self.assertEqual(calls, [])
