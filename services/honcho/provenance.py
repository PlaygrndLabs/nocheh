"""Bounded ancestry and queue checks on the pinned Honcho store; never a reasoning call."""
from collections import deque
import re

NATIVE_ID = re.compile(r'^[A-Za-z0-9_-]{21}$')


async def failed_queue_items(workspace_id, db, since=None):
    """Report only whether current-workspace learning has terminal failures.

    ``since`` limits the answer to work queued after Nocheh last saw the queue
    drained. Honcho keeps failed items for 30 days, so without it one old
    failure would hold the workspace unready for that long. A failed dream
    (old-fact retirement) learned nothing new, so it never holds the
    workspace unready (ADR-0298); it is still counted and retried with the rest."""
    from sqlalchemy import text
    values = {'workspace': workspace_id, **({'since': since} if since is not None else {})}
    result = await db.execute(text('''SELECT EXISTS(
        SELECT 1 FROM queue WHERE workspace_name=:workspace
        AND task_type IN ('representation','summary')
        AND processed AND error IS NOT NULL''' + (' AND created_at > :since' if since is not None else '') + ')'), values)
    return bool(result.scalar_one())


FAILED_LEARNING = '''workspace_name=:workspace AND task_type IN ('representation','summary','dream')
    AND processed AND error IS NOT NULL'''


# Those the deriver runs again by itself: outage.py marks them and says how often; a test keeps the two equal.
FAILED_AGAIN = """task_type IN ('representation','summary') AND (payload->'_nocheh_failed'->>'times')::int<=4"""


# The owner marked the failure as seen (ADR-0388): the mark goes when the task runs again, so a new failure counts again.
UNSEEN = "NOT payload ? '_nocheh_seen'"


async def failed_learning_count(workspace_id, db):
    """How many of the workspace's derivation tasks ended with a terminal error, how many of them the owner has not marked
    as seen, and how many of those run again by themselves, without their payloads or errors."""
    from sqlalchemy import text
    result = await db.execute(text('SELECT count(*), count(*) FILTER (WHERE ' + UNSEEN + '), count(*) FILTER (WHERE ' + UNSEEN
                                   + ' AND ' + FAILED_AGAIN + ') FROM queue WHERE ' + FAILED_LEARNING), {'workspace': workspace_id})
    failed, unseen, again = result.one()
    return {'failed': int(failed), 'unseen': int(unseen), 'again': int(again)}


async def see_failed_learning(workspace_id, db):
    """Mark each failed derivation task as seen by the owner; how many were not yet."""
    from sqlalchemy import text
    result = await db.execute(text("UPDATE queue SET payload=payload||jsonb_build_object('_nocheh_seen',true) WHERE " + FAILED_LEARNING
                                   + ' AND ' + UNSEEN), {'workspace': workspace_id})
    await db.commit()
    return int(result.rowcount)


async def retry_failed_learning(workspace_id, db):
    """Return the workspace's failed derivation tasks to Honcho's own queue, as if never attempted.

    Honcho marks a terminal failure processed with its error and never retries it; outage.py runs a new one again a
    few times, then leaves it to the owner. Clearing both lets the deriver run the task again on its saved messages;
    nothing is resent and no message is changed."""
    from sqlalchemy import text
    result = await db.execute(text('''UPDATE queue SET processed=false, error=NULL, payload=payload - '_retry_attempts'::text - '_nocheh_failed'::text - '_nocheh_seen'::text
        WHERE ''' + FAILED_LEARNING), {'workspace': workspace_id})
    await db.commit()
    return int(result.rowcount)


async def ancestry(roots, load_documents, load_messages, max_nodes=128, max_depth=8, max_messages=256):
    """Follow conclusions to the messages behind them.

    Honcho 3.5+ records the messages an explicit conclusion cites. A conclusion without citations (written before,
    or whose model left them out) falls back to its whole derivation batch, which is not an exact citation. Each
    node says which it used: true for citations, false for a batch, null when it brought no messages. The answer is
    exact only when every node that brought messages cites them, and cited messages come first."""
    if (not isinstance(roots, list) or not 1 <= len(roots) <= 32
            or any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v in roots)
            or not 1 <= max_nodes <= 128 or not 1 <= max_depth <= 8 or not 1 <= max_messages <= 256):
        raise ValueError('invalid_provenance_request')
    pending = deque((v, 0) for v in dict.fromkeys(roots))
    seen, nodes, limitations, cited, batch = set(), [], set(), {}, {}
    while pending and len(seen) < max_nodes:
        identifier, depth = pending.popleft()
        if identifier in seen:
            continue
        seen.add(identifier)
        rows = await load_documents([identifier])
        if not rows:
            limitations.add('conclusion_unavailable')
            continue
        row = rows[0]
        if row.get('id') != identifier:
            raise ValueError('provenance_identity_mismatch')
        parents = row.get('source_ids') or []
        if not isinstance(parents, list):
            parents = []
            limitations.add('ancestry_unavailable')
        if len(parents) > max_nodes or row.get('parents_truncated'):
            limitations.add('ancestry_limit')
        parents = [v for v in parents[:max_nodes] if isinstance(v, str) and NATIVE_ID.fullmatch(v)]
        exact = isinstance(row.get('cited_ids'), list) and bool(row['cited_ids'])
        ids = row['cited_ids'] if exact else row.get('message_ids') or []
        if not isinstance(ids, list):
            ids = []
            limitations.add('message_links_unavailable')
        if len(ids) > max_messages or row.get('citations_truncated' if exact else 'messages_truncated'):
            limitations.add('message_limit')
        links = cited if exact else batch
        valid = [v for v in ids[:max_messages] if isinstance(v, int) and not isinstance(v, bool) and v > 0]
        for value in valid:
            if len(links) < max_messages:
                links[value] = None
            elif value not in links:
                limitations.add('message_limit')
        if valid and not exact:
            limitations.add('ancestry_is_not_an_exact_citation')
        nodes.append({'id': identifier, 'parents': parents, 'deleted': bool(row.get('deleted')), 'exact_citations': exact if valid else None})
        if not parents and not ids:
            limitations.add('message_links_unavailable')
        if depth >= max_depth and parents:
            limitations.add('depth_limit')
        elif parents:
            # The queue itself is bounded, not just the number of rows visited.
            for parent in parents:
                if parent not in seen and all(v[0] != parent for v in pending):
                    if len(seen) + len(pending) >= max_nodes:
                        limitations.add('ancestry_limit')
                        break
                    pending.append((parent, depth + 1))
    if pending:
        limitations.add('ancestry_limit')
    wanted = [*cited, *(v for v in batch if v not in cited)]
    if len(wanted) > max_messages:
        limitations.add('message_limit')
        wanted = wanted[:max_messages]
    messages = await load_messages(wanted) if wanted else []
    found, references = {}, []
    for row in messages[:max_messages]:
        if row.get('id') not in wanted:
            raise ValueError('provenance_message_mismatch')
        found[row['id']] = row
    for value in wanted:
        if value not in found:
            limitations.add('message_unavailable')
            continue
        public_id, receipt = found[value].get('public_id'), found[value].get('receipt_id')
        if isinstance(public_id, str) and NATIVE_ID.fullmatch(public_id) and isinstance(receipt, str) and re.fullmatch(r'[a-f0-9]{64}', receipt):
            references.append({'message_id': public_id, 'receipt_id': receipt})
        else:
            limitations.add('ingestion_reference_unavailable')
    exact = any(node['exact_citations'] for node in nodes) and all(node['exact_citations'] is not False for node in nodes)
    return {'roots': roots, 'nodes': nodes, 'messages': references, 'limitations': sorted(limitations), 'exact_citations': exact}


BATCH_MESSAGES = 8


async def fact_batches(body, load_documents, load_messages, max_roots=128, per_node=BATCH_MESSAGES):
    """Facts mode: the messages behind each named conclusion, one node per conclusion, parents never followed.

    Honcho's own conclusion list already names the messages a conclusion cites, so Nocheh asks here only for
    conclusions without citations. Each node brings the first few messages of the batch it was learned from,
    which is never an exact citation; a conclusion that does cite brings its citations instead. ``messages_truncated``
    says when a node had more messages than it brings."""
    if (not isinstance(body, dict) or set(body) - {'conclusion_ids', 'depth', 'per_node'}
            or body.get('per_node') is not True or body.get('depth', 0) != 0 or isinstance(body.get('depth', 0), bool)):
        raise ValueError('invalid_provenance_request')
    roots = body.get('conclusion_ids')
    if (not isinstance(roots, list) or not 1 <= len(roots) <= max_roots
            or any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v in roots)):
        raise ValueError('invalid_provenance_request')
    roots = list(dict.fromkeys(roots))
    rows, limitations = {}, set()
    for row in await load_documents(roots):
        if row.get('id') not in roots:
            raise ValueError('provenance_identity_mismatch')
        rows[row['id']] = row
    wanted, picked = {}, {}
    for identifier in roots:
        row = rows.get(identifier)
        if row is None:
            limitations.add('conclusion_unavailable')
            continue
        exact = isinstance(row.get('cited_ids'), list) and bool(row['cited_ids'])
        ids = row['cited_ids'] if exact else row.get('message_ids') or []
        if not isinstance(ids, list):
            ids = []
            limitations.add('message_links_unavailable')
        valid = list(dict.fromkeys(v for v in ids if isinstance(v, int) and not isinstance(v, bool) and v > 0))
        truncated = len(valid) > per_node or bool(row.get('citations_truncated' if exact else 'messages_truncated'))
        picked[identifier] = (exact, valid[:per_node], truncated)
        for value in valid[:per_node]:
            wanted[value] = None
    found = {}
    for row in (await load_messages(list(wanted), len(wanted)) if wanted else []):
        if row.get('id') not in wanted:
            raise ValueError('provenance_message_mismatch')
        found[row['id']] = row
    nodes = []
    for identifier in roots:
        if identifier not in picked:
            continue
        exact, ids, truncated = picked[identifier]
        references = []
        for value in ids:
            row = found.get(value)
            if row is None:
                limitations.add('message_unavailable')
                truncated = True
                continue
            public_id, receipt = row.get('public_id'), row.get('receipt_id')
            if isinstance(public_id, str) and NATIVE_ID.fullmatch(public_id) and isinstance(receipt, str) and re.fullmatch(r'[a-f0-9]{64}', receipt):
                references.append({'message_id': public_id, 'receipt_id': receipt})
            else:
                limitations.add('ingestion_reference_unavailable')
                truncated = True
        if truncated:
            limitations.add('message_limit')
        if references and not exact:
            limitations.add('ancestry_is_not_an_exact_citation')
        if not references:
            limitations.add('message_links_unavailable')
        parents = rows[identifier].get('source_ids') or []
        nodes.append({'id': identifier, 'parents': [v for v in parents if isinstance(v, str) and NATIVE_ID.fullmatch(v)] if isinstance(parents, list) else [],
                      'deleted': bool(rows[identifier].get('deleted')), 'exact_citations': exact if references else None,
                      'messages': references, 'messages_truncated': truncated})
    return {'roots': roots, 'nodes': nodes, 'limitations': sorted(limitations)}


async def provenance(body, load_documents, load_messages):
    """The provenance route: facts mode when the body asks for it, else the owner's flat ancestry trace."""
    if isinstance(body, dict) and 'per_node' in body:
        return await fact_batches(body, load_documents, load_messages)
    return await ancestry(body.get('conclusion_ids') if isinstance(body, dict) else None, load_documents, load_messages)


# How many of a workspace's live explicit conclusions cite their messages, know only their learning batch, or neither.
# A memory wall's copies (observer scope.<wall>) are not counted again.
COVERAGE_SQL = '''SELECT count(*) AS explicit,
    count(*) FILTER (WHERE cited) AS cited,
    count(*) FILTER (WHERE NOT cited AND batch) AS batch_only
    FROM (SELECT EXISTS (SELECT 1 FROM conclusion_source_messages s WHERE s.tenant_id=d.tenant_id AND s.conclusion_id=d.id) AS cited,
        (jsonb_typeof(d.internal_metadata->'message_ids')='array' AND jsonb_array_length(d.internal_metadata->'message_ids')>0) AS batch
        FROM documents d WHERE d.workspace_name=:workspace AND d.level='explicit' AND d.deleted_at IS NULL
        AND d.observer NOT LIKE 'scope.%'
        AND NOT EXISTS (SELECT 1 FROM sessions x WHERE x.tenant_id=d.tenant_id AND x.workspace_name=d.workspace_name
            AND x.name=d.session_name AND x.deleted_at IS NOT NULL)) c'''


async def citation_coverage(workspace_id, db):
    """Counts only; never a conclusion's text or ids."""
    from sqlalchemy import text
    row = (await db.execute(text(COVERAGE_SQL), {'workspace': workspace_id})).mappings().one()
    explicit, cited, batch_only = int(row['explicit']), int(row['cited']), int(row['batch_only'])
    return {'explicit': explicit, 'cited': cited, 'batch_only': batch_only, 'none': explicit - cited - batch_only}


# Scope every ancestor independently. Return neither conclusion text nor vectors. Parent links live in Honcho's
# document_sources table and cited messages in conclusion_source_messages, each in its recorded order.
DOCUMENTS_SQL = '''SELECT d.id, d.deleted_at IS NOT NULL AS deleted,
    COALESCE((SELECT jsonb_agg(p.source_id ORDER BY p.position) FROM (SELECT source_id, position FROM document_sources
        WHERE derived_id=d.id ORDER BY position LIMIT 128) p), '[]'::jsonb) AS source_ids,
    jsonb_path_query_array(d.internal_metadata->'message_ids', '$[0 to 255]') AS message_ids,
    (SELECT jsonb_agg(c.id ORDER BY c.position, c.message_id) FROM (SELECT m.id, s.message_id, s.position FROM conclusion_source_messages s
        JOIN messages m ON m.tenant_id=s.tenant_id AND m.public_id=s.message_id
        WHERE s.tenant_id=d.tenant_id AND s.conclusion_id=d.id ORDER BY s.position, s.message_id LIMIT 256) c) AS cited_ids,
    EXISTS (SELECT 1 FROM document_sources WHERE derived_id=d.id OFFSET 128) AS parents_truncated,
    EXISTS (SELECT 1 FROM conclusion_source_messages WHERE tenant_id=d.tenant_id AND conclusion_id=d.id OFFSET 256) AS citations_truncated,
    CASE WHEN jsonb_typeof(d.internal_metadata->'message_ids')='array' THEN jsonb_array_length(d.internal_metadata->'message_ids')>256 ELSE false END AS messages_truncated
    FROM documents d WHERE d.workspace_name=:workspace AND d.id=ANY(:ids) LIMIT 128'''


MESSAGES_SQL = '''SELECT id,public_id,metadata->>'nocheh_receipt' AS receipt_id
    FROM messages WHERE workspace_name=:workspace AND id=ANY(:ids) LIMIT :limit'''


SESSION_ID = re.compile(r'^[a-f0-9]{64}$')
# A hidden conclusion (ADR-0298) is soft-deleted with a far-future time, so Honcho reads skip it and its clean-up, which
# removes only rows deleted before a few minutes ago, never reaches it. Bringing it back clears the time.
HIDDEN_AT = "TIMESTAMPTZ '9999-12-31 00:00:00+00'"
HIDDEN_FLOOR = "TIMESTAMPTZ '9999-01-01 00:00:00+00'"

NOW_TEXT = "to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')"

# A reply read these facts (ADR-0299): their last use, written at most once a day per fact.
USED_SQL = '''UPDATE documents SET internal_metadata=internal_metadata||jsonb_build_object('nocheh_used_at',''' + NOW_TEXT + ''')
    WHERE workspace_name=:workspace AND id=ANY(:ids) AND deleted_at IS NULL
    AND COALESCE(internal_metadata->>'nocheh_used_at','') < to_char((now()-interval '1 day') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')'''

# A fact and its memory wall copies are one family. Its last activity is the newest of: when any of them was learned,
# when a reply last read any of them, and when a chat last said it (the newest message any of them cites). A family
# with nothing since `before` is hidden whole, as unused (ADR-0299), a bounded number of families at a time.
HIDE_UNUSED_SQL = '''WITH family AS (
    SELECT COALESCE(d.internal_metadata->>'copied_from', d.id) AS family, GREATEST(d.created_at,
        CASE WHEN d.internal_metadata->>'nocheh_used_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
            THEN (d.internal_metadata->>'nocheh_used_at')::timestamptz END,
        (SELECT max(m.created_at) FROM conclusion_source_messages s
            JOIN messages m ON m.tenant_id=s.tenant_id AND m.public_id=s.message_id
            WHERE s.tenant_id=d.tenant_id AND s.conclusion_id=d.id)) AS last
    FROM documents d WHERE d.workspace_name=:workspace AND d.deleted_at IS NULL
), stale AS (
    SELECT family FROM family GROUP BY family HAVING max(last) < :before ORDER BY family LIMIT :limit
)
UPDATE documents SET deleted_at=''' + HIDDEN_AT + ''', internal_metadata=internal_metadata||jsonb_build_object('nocheh_hidden',
    jsonb_build_object('reason','unused','at',''' + NOW_TEXT + '''))
    WHERE workspace_name=:workspace AND deleted_at IS NULL
    AND (id IN (SELECT family FROM stale) OR internal_metadata->>'copied_from' IN (SELECT family FROM stale)) RETURNING id'''

# Live and hidden conclusions outside the session derived from it; hidden ones are walked through too, so a fact hidden
# in between still leads to what was derived from it.
DESCENDANTS_SQL = '''WITH RECURSIVE seed AS (
    SELECT id FROM documents WHERE workspace_name=:workspace AND session_name=:session
), messages_seed AS (
    SELECT id FROM messages WHERE workspace_name=:workspace AND session_name=:session
), tree(id, depth) AS (
    SELECT d.id, 1 FROM documents d
    WHERE d.workspace_name=:workspace AND (d.deleted_at IS NULL OR d.deleted_at>=''' + HIDDEN_FLOOR + ''') AND d.session_name IS DISTINCT FROM :session
    AND (EXISTS (SELECT 1 FROM document_sources s JOIN seed ON seed.id=s.source_id WHERE s.derived_id=d.id)
        OR (jsonb_typeof(d.internal_metadata->'message_ids')='array' AND EXISTS (
            SELECT 1 FROM jsonb_array_elements(d.internal_metadata->'message_ids') link(value)
            JOIN messages_seed m ON jsonb_typeof(link.value)='number' AND m.id=(link.value)::text::bigint)))
    UNION
    SELECT d.id, tree.depth+1 FROM tree
    JOIN document_sources s ON s.source_id=tree.id AND s.workspace_name=:workspace
    JOIN documents d ON d.id=s.derived_id
    WHERE d.workspace_name=:workspace AND (d.deleted_at IS NULL OR d.deleted_at>=''' + HIDDEN_FLOOR + ''') AND d.session_name IS DISTINCT FROM :session AND tree.depth<8
)
SELECT d.id, d.deleted_at IS NOT NULL AS hidden FROM (SELECT DISTINCT id FROM tree) t JOIN documents d ON d.id=t.id
    WHERE d.workspace_name=:workspace ORDER BY d.deleted_at IS NOT NULL DESC, d.id LIMIT :limit'''

# A forgotten source takes its hidden descendants with it: they become ordinary deleted rows Honcho removes.
RELEASE_HIDDEN_SQL = '''UPDATE documents SET deleted_at=now() WHERE workspace_name=:workspace AND id=ANY(:ids)
    AND deleted_at>=''' + HIDDEN_FLOOR

# Hidden conclusions, newest hidden first: a person's own, or a memory wall's copy (`copied_from` names the person's).
HIDDEN_LIST_SQL = '''SELECT id, content, level, observer, observed, created_at,
    COALESCE(internal_metadata->'nocheh_hidden'->>'reason','replaced') AS reason,
    COALESCE(internal_metadata->'nocheh_hidden'->>'at','') AS hidden_at, internal_metadata->>'copied_from' AS copied_from
    FROM documents WHERE workspace_name=:workspace AND deleted_at>=''' + HIDDEN_FLOOR + '''
    AND (CAST(:after_at AS text) IS NULL OR (COALESCE(internal_metadata->'nocheh_hidden'->>'at',''), id) < (:after_at, :after_id))
    ORDER BY COALESCE(internal_metadata->'nocheh_hidden'->>'at','') DESC, id DESC LIMIT :limit'''

# Bringing a fact back brings back its hidden wall copies too, and counts as a use, so the unused-facts rule waits its
# full number of days again before it hides the fact.
RESTORE_HIDDEN_SQL = '''UPDATE documents SET deleted_at=NULL,
    internal_metadata=(internal_metadata - 'nocheh_hidden')||jsonb_build_object('nocheh_used_at',''' + NOW_TEXT + ''')
    WHERE workspace_name=:workspace AND deleted_at>=''' + HIDDEN_FLOOR + '''
    AND (id=ANY(:ids) OR internal_metadata->>'copied_from'=ANY(:ids)) RETURNING id'''


# The owner hides a fact or corrects it (ADR-0423). A fact and its memory wall copies are one family, hidden whole, as the
# clean-ups hide (ADR-0298), so it can be brought back the same way.
HIDE_FAMILY_SQL = '''WITH chosen AS (
    SELECT DISTINCT COALESCE(internal_metadata->>'copied_from', id) AS family FROM documents
    WHERE workspace_name=:workspace AND id=ANY(:ids) AND deleted_at IS NULL
)
UPDATE documents SET deleted_at=''' + HIDDEN_AT + ''', internal_metadata=internal_metadata||jsonb_build_object('nocheh_hidden',
    jsonb_build_object('reason',CAST(:reason AS text),'at',''' + NOW_TEXT + '''))
    WHERE workspace_name=:workspace AND deleted_at IS NULL
    AND (id IN (SELECT family FROM chosen) OR internal_metadata->>'copied_from' IN (SELECT family FROM chosen)) RETURNING id'''
# Which family a fact belongs to, hidden or not, so a correction asked again finds the one it already made.
FAMILY_OF_SQL = '''SELECT COALESCE(internal_metadata->>'copied_from', id) FROM documents
    WHERE workspace_name=:workspace AND id=:id AND (deleted_at IS NULL OR deleted_at>=''' + HIDDEN_FLOOR + ''')'''
CORRECTED_SQL = '''SELECT id FROM documents WHERE workspace_name=:workspace AND deleted_at IS NULL
    AND internal_metadata->>'copied_from' IS NULL AND internal_metadata->'nocheh_correction'->>'of'=:family LIMIT 1'''
# A family's live rows: the fact itself first, then its wall copies.
FAMILY_SQL = '''SELECT id, observer, observed, session_name, internal_metadata->>'copied_from' AS copied_from FROM documents
    WHERE workspace_name=:workspace AND deleted_at IS NULL AND (id=:family OR internal_metadata->>'copied_from'=:family)
    ORDER BY internal_metadata->>'copied_from' IS NOT NULL, id LIMIT :limit'''
# The correction's own fact names what it corrects; each of its wall copies names it, as Honcho's own copies do.
LINK_CORRECTION_SQL = '''UPDATE documents SET internal_metadata=internal_metadata||CASE WHEN id=:root
    THEN jsonb_build_object('nocheh_correction',jsonb_build_object('of',CAST(:family AS text),'at',''' + NOW_TEXT + '''))
    ELSE jsonb_build_object('copied_from',CAST(:root AS text)) END
    WHERE workspace_name=:workspace AND id=ANY(:ids)'''
FAMILY_LIMIT = 100
CORRECTION_CHARACTERS = 2000


def fact_ids(body, error):
    if not isinstance(body, dict) or set(body) != {'ids'} or not isinstance(body['ids'], list) or not 1 <= len(body['ids']) <= 50 \
            or any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v in body['ids']):
        raise ValueError(error)
    return list(dict.fromkeys(body['ids']))


def correction_request(body):
    if not isinstance(body, dict) or set(body) != {'id', 'content'} or not isinstance(body['id'], str) \
            or not NATIVE_ID.fullmatch(body['id']) or not isinstance(body['content'], str):
        raise ValueError('invalid_correction_request')
    content = body['content'].strip()
    if not 1 <= len(content) <= CORRECTION_CHARACTERS:
        raise ValueError('invalid_correction_request')
    return body['id'], content


async def correct_fact(identifier, content, family_of, corrected, load, create, link, hide):
    """The owner's words replace a fact: a new fact with them is made for the fact's own peer and for each of its wall
    copies, in the same sessions, then the old family is hidden as corrected. Asked again, it answers the correction it
    already made. ``create`` makes one fact per (observer, observed, session) with the words and gives their ids in that
    order; ``link`` names the old family on the new fact and the new fact on its copies; ``hide`` hides families."""
    family = await family_of(identifier)
    if family is None:
        raise LookupError('fact_not_found')
    done = await corrected(family)
    if done:
        return {'id': done, 'hidden': []}
    rows = await load(family, FAMILY_LIMIT + 1)
    if not rows or rows[0]['id'] != family:
        raise LookupError('fact_not_found')
    if len(rows) > FAMILY_LIMIT:
        raise ValueError('fact_family_too_large')
    created = await create([(row['observer'], row['observed'], row['session_name']) for row in rows], content)
    if len(created) != len(rows) or any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v in created):
        raise RuntimeError('correction_not_created')
    await link(created[0], family, created)
    return {'id': created[0], 'hidden': await hide([family], 'corrected')}


async def session_descendants(body, load, release=None):
    """Conclusions outside a session that were derived from it, so deleting the session leaves none behind. ``load``
    gives (id, hidden) pairs, hidden first; the hidden ones are handed to ``release`` and only live ones are returned
    for the caller to delete, so a call that finds only hidden ones returns none and the next finds them gone."""
    if not isinstance(body, dict) or set(body) - {'session_id', 'limit'}:
        raise ValueError('invalid_descendants_request')
    session, limit = body.get('session_id'), body.get('limit', 100)
    if not isinstance(session, str) or not SESSION_ID.fullmatch(session) or isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise ValueError('invalid_descendants_request')
    rows = await load(session, limit + 1)
    if any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v, _ in rows):
        raise ValueError('descendant_identity_invalid')
    hidden = [v for v, h in rows if h]
    if hidden:
        if release is None:
            raise ValueError('hidden_descendants_unreleased')
        await release(hidden)
    ids = [v for v, h in rows if not h]
    return {'ids': ids[:limit], 'truncated': len(rows) > limit}


# Honcho deletes a session in its queue: DELETE only archives it (is_active false), and its messages and conclusions stay
# readable to peer chat and search until that task removes the session row with all of them in one transaction. So a
# deletion is over only once the row is gone (ADR-0335).
SESSION_STATE_SQL = '''SELECT bool_or(is_active) AS active, count(*) AS found FROM sessions
    WHERE workspace_name=:workspace AND name=:session'''
# The conclusions learned in a session, which its deletion removes with it, so Nocheh can count them (ADR-0357).
SESSION_CONCLUSIONS_SQL = '''SELECT count(*) FROM documents WHERE workspace_name=:workspace AND session_name=:session
    AND deleted_at IS NULL'''


async def session_state(body, load, conclusions=None):
    """Whether a session is still live, archived and waiting for Honcho's queue to delete it, or gone. ``load`` gives
    (active, rows): whether any row with that name is active, and how many rows there are. A live session also says how
    many conclusions were learned in it, by ``conclusions``."""
    if not isinstance(body, dict) or set(body) != {'session_id'} or not isinstance(body['session_id'], str) or not SESSION_ID.fullmatch(body['session_id']):
        raise ValueError('invalid_session_state_request')
    active, rows = await load(body['session_id'])
    state = 'gone' if not rows else 'live' if active else 'archived'
    if state == 'live' and conclusions is not None:
        return {'state': state, 'conclusions': int(await conclusions(body['session_id']))}
    return {'state': state}


# A deletion task that fails is marked processed with its error, and Honcho never runs it again; a second DELETE of an
# archived session finds no session. The session would then stay archived, and Nocheh's memory paused, for good. So an
# archived session with no deletion task waiting gets one again, at most DELETION_RETRIES times while Honcho keeps the
# failed ones (ADR-0339).
DELETION_RETRIES = 3
DELETION_QUEUE_SQL = '''SELECT count(*) FILTER (WHERE NOT processed) AS waiting,
    count(*) FILTER (WHERE processed AND error IS NOT NULL) AS failed FROM queue
    WHERE workspace_name=:workspace AND task_type='deletion'
    AND payload->>'deletion_type'='session' AND payload->>'resource_id'=:session'''


async def delete_again(body, load, enqueue):
    """Queue an archived session's deletion again when Honcho's own task for it is gone. ``load`` gives (active, rows,
    waiting, failed): as session_state's load, then how many deletion tasks of the session wait and how many failed."""
    if not isinstance(body, dict) or set(body) != {'session_id'} or not isinstance(body['session_id'], str) or not SESSION_ID.fullmatch(body['session_id']):
        raise ValueError('invalid_session_state_request')
    active, rows, waiting, failed = await load(body['session_id'])
    again = bool(rows) and not active and not waiting and failed < DELETION_RETRIES
    if again:
        await enqueue(body['session_id'])
    return {'queued': again, 'failed': failed}


# Forgetting messages without their session: an edit's earlier text (ADR-0357), or messages that were removed (ADR-0461).
# Honcho has no way to delete one message, and its learning still reads a message that only carries a tombstone. So one
# transaction deletes the messages with their embeddings, citations and queued tasks (a task holds the words too), and
# hands the conclusions resting on them to Honcho's own clean-up: those citing them, those that cite nothing and were
# learned from their batch, and what was derived from them. A removed message leaves no trace, so for it go too:
#   - every conclusion whose batch read it, whatever it cites. An earlier message shown beside a batch has no number to
#     cite, and may still have given a short reply its meaning. What only read an edit's earlier text stays, and keeps a
#     note of it (nocheh_read) for the day the message itself is removed;
#   - the owner's correction of a conclusion that goes, and its wall copies;
#   - each summary that may hold its words. A summary builds on the one before, so it cannot be cut; Honcho makes it
#     again from the messages that are left. When a message is not here any more it was forgotten earlier, as the text
#     an edit replaced, and where it stood is unknown: then every summary goes.
# A conclusion that also rests on other messages goes as well, as its words may come from the removed one; the newest of
# those others is learned again, so what it says by itself comes back.
FORGET_LIMIT = 500
# Learning saves nothing while this runs, and this waits for a save that has begun (boundary.SAVING_SQL).
FORGET_ALONE_SQL = "SELECT pg_advisory_xact_lock(hashtextextended('nocheh_forget:'||CAST(:workspace AS text),0))"
FORGET_TARGETS_SQL = '''SELECT id, public_id FROM messages
    WHERE workspace_name=:workspace AND session_name=:session AND public_id=ANY(:ids) ORDER BY id'''
FORGET_TASKS = '''workspace_name=:workspace AND message_id=ANY(:messages) AND task_type IN ('representation','summary')'''
FORGET_LOCK_SQL = 'SELECT id FROM queue WHERE ' + FORGET_TASKS + ' ORDER BY id FOR UPDATE'
FORGET_TASKS_SQL = 'DELETE FROM queue WHERE ' + FORGET_TASKS + " RETURNING task_type, processed, payload->>'message_seq_in_session' AS place"
# What a learning task reads: its batch, the message before it, and up to 6 earlier ones of the hour before
# (boundary.bind_earlier).
FORGET_READ_BEFORE, FORGET_READ_MINUTES = 7, 60
FORGET_HOUR = 'make_interval(mins=>' + str(FORGET_READ_MINUTES) + ')'
# Whether Honcho works on the session now with something that may hold the messages' words: a summary, a dream, a copy into
# a wall. Learning is not waited for: what it wrote from a message that has gone meanwhile is not saved, and it learns the
# rest of its batch again (boundary.bind_saving).
FORGET_BUSY_SQL = '''SELECT EXISTS (SELECT 1 FROM active_queue_sessions a
    WHERE starts_with(a.work_unit_key, 'summary:' || CAST(:workspace AS text) || ':' || CAST(:session AS text) || ':')
    OR starts_with(a.work_unit_key, 'dream:') AND strpos(a.work_unit_key, ':' || CAST(:workspace AS text) || ':')>0
    OR starts_with(a.work_unit_key, 'scope_backfill:' || CAST(:workspace AS text) || ':')
        AND right(a.work_unit_key, length(CAST(:session AS text))+1)=':' || CAST(:session AS text))'''
# The conclusions of the session whose batch read a target: one of the batch, or one that learning was shown before it. The
# hour counts from the batch's first message, or from the one before that, as Honcho may put that one at its head; an older
# message in between, as one learned late has, takes no place among those shown. Where the first message has gone, all count.
FORGET_READERS = '''target AS (
    SELECT id, public_id, created_at FROM messages WHERE workspace_name=:workspace AND id=ANY(:messages)
), learned AS MATERIALIZED (
    SELECT d.id, d.session_name, d.internal_metadata->'message_ids' AS batch FROM documents d
    WHERE d.workspace_name=:workspace AND jsonb_typeof(d.internal_metadata->'message_ids')='array'
), reader AS (
    SELECT l.id FROM learned l CROSS JOIN LATERAL (SELECT min(link::text::bigint) AS first, max(link::text::bigint) AS last
        FROM jsonb_array_elements(l.batch) link WHERE jsonb_typeof(link)='number') b
    LEFT JOIN messages f ON f.workspace_name=:workspace AND f.id=b.first
    LEFT JOIN LATERAL (SELECT m.created_at FROM messages m WHERE m.workspace_name=:workspace AND m.session_name=:session AND m.id<b.first
        ORDER BY m.id DESC LIMIT 1) p ON true
    CROSS JOIN LATERAL (SELECT coalesce(f.created_at,'-infinity')-''' + FORGET_HOUR + ''' AS first, p.created_at-''' + FORGET_HOUR + ''' AS before) since
    WHERE l.session_name=:session AND EXISTS (SELECT 1 FROM target t WHERE t.id BETWEEN b.first AND b.last
        OR t.id<b.first AND (''' + ' OR '.join('t.created_at>=since.' + head + ''' AND (SELECT count(*) FROM (SELECT 1 FROM messages m
            WHERE m.workspace_name=:workspace AND m.session_name=:session AND m.id>t.id AND m.id<b.first AND m.created_at>=since.''' + head + '''
            LIMIT ''' + str(FORGET_READ_BEFORE) + ''') nearer)<''' + str(FORGET_READ_BEFORE) for head in ('first', 'before')) + '''))
)'''
MESSAGE_DESCENDANTS_SQL = 'WITH RECURSIVE ' + FORGET_READERS + ''', seed AS (
    SELECT c.conclusion_id AS id FROM conclusion_source_messages c JOIN target t ON t.public_id=c.message_id
    WHERE c.workspace_name=:workspace
    UNION
    SELECT l.id FROM learned l CROSS JOIN LATERAL jsonb_array_elements(l.batch) link JOIN target t ON to_jsonb(t.id)=link
    WHERE NOT EXISTS (SELECT 1 FROM conclusion_source_messages c WHERE c.workspace_name=:workspace AND c.conclusion_id=l.id)
    UNION
    SELECT id FROM reader WHERE CAST(:removed AS boolean)
    UNION
    SELECT d.id FROM documents d WHERE CAST(:removed AS boolean) AND d.workspace_name=:workspace
        AND d.internal_metadata->'nocheh_read' ?| CAST(:ids AS text[])
), link AS MATERIALIZED (
    SELECT s.source_id AS parent, s.derived_id AS id FROM document_sources s WHERE s.workspace_name=:workspace
    UNION ALL
    SELECT made.parent, d.id FROM documents d CROSS JOIN LATERAL (VALUES (d.internal_metadata->>'copied_from'),
        (d.internal_metadata->'nocheh_correction'->>'of')) made(parent)
    WHERE CAST(:removed AS boolean) AND d.workspace_name=:workspace AND made.parent IS NOT NULL
), tree(id, depth) AS (
    SELECT d.id, 1 FROM seed JOIN documents d ON d.id=seed.id
    WHERE d.workspace_name=:workspace AND (d.deleted_at IS NULL OR d.deleted_at>=''' + HIDDEN_FLOOR + ''')
    UNION
    SELECT d.id, tree.depth+1 FROM tree JOIN link ON link.parent=tree.id JOIN documents d ON d.id=link.id
    WHERE d.workspace_name=:workspace AND (d.deleted_at IS NULL OR d.deleted_at>=''' + HIDDEN_FLOOR + ''') AND tree.depth<8
)
SELECT DISTINCT id FROM tree ORDER BY id'''
# A removal later has only the replaced text's id to go by, and a correction names only the fact that goes now.
FORGET_NOTE_SQL = 'WITH ' + FORGET_READERS + '''
UPDATE documents d SET internal_metadata=d.internal_metadata||jsonb_build_object('nocheh_read',
    coalesce(d.internal_metadata->'nocheh_read','[]'::jsonb)||to_jsonb(CAST(:ids AS text[])))
    WHERE d.workspace_name=:workspace AND NOT d.id=ANY(:conclusions)
    AND (d.id IN (SELECT id FROM reader) OR d.internal_metadata->'nocheh_correction'->>'of'=ANY(:conclusions))'''
# As Honcho's own delete of a conclusion; a hidden one is handed over with the rest.
FORGET_CONCLUSIONS_SQL = '''UPDATE documents SET deleted_at=now() WHERE workspace_name=:workspace AND id=ANY(:conclusions)
    AND (deleted_at IS NULL OR deleted_at>=''' + HIDDEN_FLOOR + ''')'''
# For each live conclusion that goes, the newest other message it rests on by the person it is about: learning a message tells
# only of who wrote it. A session being deleted learns nothing more.
FORGET_AGAIN_SQL = '''SELECT m.id, m.public_id, m.session_name, m.content, m.peer_name, m.created_at, m.seq_in_session FROM messages m
    JOIN sessions s ON s.workspace_name=m.workspace_name AND s.name=m.session_name AND s.is_active
    WHERE m.workspace_name=:workspace AND m.id IN (SELECT max(rest.id) FROM documents d JOIN LATERAL (
        SELECT o.id FROM conclusion_source_messages c JOIN messages o ON o.public_id=c.message_id AND o.workspace_name=:workspace
            WHERE c.workspace_name=:workspace AND c.conclusion_id=d.id AND o.peer_name=d.observed AND o.deleted_at IS NULL AND NOT o.id=ANY(:messages)
        UNION ALL
        SELECT o.id FROM messages o WHERE o.workspace_name=:workspace AND o.session_name=d.session_name AND o.deleted_at IS NULL
            AND o.peer_name=d.observed AND NOT o.id=ANY(:messages) AND d.internal_metadata->'message_ids' @> to_jsonb(o.id)
            AND NOT EXISTS (SELECT 1 FROM conclusion_source_messages c WHERE c.workspace_name=:workspace AND c.conclusion_id=d.id)
        ) rest ON true
        WHERE d.workspace_name=:workspace AND d.id=ANY(:conclusions) AND d.deleted_at IS NULL GROUP BY d.id)
    ORDER BY m.id'''
FORGET_MESSAGES_SQL = 'DELETE FROM messages WHERE workspace_name=:workspace AND id=ANY(:messages)'
SESSION_SUMMARIES_SQL = '''SELECT internal_metadata->'summaries' FROM sessions
    WHERE workspace_name=:workspace AND name=:session AND is_active FOR UPDATE'''
FORGET_SUMMARIES_SQL = '''UPDATE sessions SET internal_metadata=jsonb_set(internal_metadata, '{summaries}',
    (internal_metadata->'summaries') - CAST(:summaries AS text[])) WHERE workspace_name=:workspace AND name=:session AND is_active'''
# The last message a summary up to :mark reads: the message at the mark itself may be the removed one.
SUMMARY_MARK_SQL = '''SELECT id, public_id, session_name, content, peer_name, created_at, seq_in_session FROM messages
    WHERE workspace_name=:workspace AND session_name=:session AND seq_in_session<=:mark AND deleted_at IS NULL
    ORDER BY seq_in_session DESC LIMIT 1'''
LAST_PLACE_SQL = '''SELECT coalesce(max(seq_in_session),0) FROM messages WHERE workspace_name=:workspace AND session_name=:session
    AND deleted_at IS NULL'''
SHORT_SUMMARY, LONG_SUMMARY = 'honcho_chat_summary_short', 'honcho_chat_summary_long'
# A long summary is made again from this many of its steps, each building on the one before.
LONG_SUMMARY_STEPS = 3


def forget_request(body):
    """The messages to forget, their session, and whether they were removed rather than replaced by an edit."""
    if (not isinstance(body, dict) or set(body) != {'message_ids', 'session_id', 'removed'} or not isinstance(body['removed'], bool)
            or not isinstance(body['session_id'], str) or not SESSION_ID.fullmatch(body['session_id'])):
        raise ValueError('invalid_message_forget_request')
    ids = body['message_ids']
    if not isinstance(ids, list) or not 1 <= len(ids) <= FORGET_LIMIT or any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v in ids):
        raise ValueError('invalid_message_forget_request')
    return list(dict.fromkeys(ids)), body['session_id'], body['removed']


def summaries_holding(summaries, targets, missing):
    """The summaries that may hold the words of removed messages: each made up to or past the oldest of them; all when a
    message is ``missing`` from the store, or when a summary does not say how far it goes."""
    if not isinstance(summaries, dict):
        return []
    def reaches(summary):
        last = summary.get('message_id') if isinstance(summary, dict) else None
        return missing or not isinstance(last, int) or isinstance(last, bool) or bool(targets) and last >= min(targets)
    return sorted(key for key, summary in summaries.items() if reaches(summary))


def summary_marks(dropped, lost, last, short, long):
    """Up to which places of the session its summaries are made again, oldest first. ``lost`` are the places of summaries
    that were still waiting on a forgotten message; ``last`` is the newest place left."""
    marks = set(lost)
    if SHORT_SUMMARY in dropped:
        marks.add(last // short * short)
    if LONG_SUMMARY in dropped:
        marks.update((last // long - step) * long for step in range(LONG_SUMMARY_STEPS))
    return sorted(mark for mark in marks if 0 < mark <= last)


async def forget_messages(db, workspace_id, ids, session, removed):
    """One try at forgetting messages, all of it or nothing: `waiting` while Honcho works on them, else `done` with how many
    conclusions went and how many messages are learned again for it."""
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError
    from src import crud, schemas
    from src.cache.client import safe_cache_delete
    from src.crud.dream_history import erase_conclusion_history
    from src.crud.session import session_cache_key
    from src.deriver.enqueue import enqueue
    from src.utils.config_helpers import get_configuration
    scope = {'workspace': workspace_id, 'session': session}

    async def execute(sql, **values):
        return await db.execute(text(sql), {**scope, **values})

    async def rows(sql, **values):
        return (await execute(sql, **values)).all()

    try:
        # After the saves, Honcho's own order of locks: queue rows, the claims. The wait is short, so nothing of Honcho's stops for this.
        await db.execute(text("SET LOCAL lock_timeout='2s'"))
        await execute(FORGET_ALONE_SQL)
        found = await rows(FORGET_TARGETS_SQL, ids=ids)
        targets, missing = [row[0] for row in found], len(found) < len(ids)
        if not targets and not removed:
            return {'state': 'done', 'removed': 0, 'relearned': 0}
        await rows(FORGET_LOCK_SQL, messages=targets)
        await db.execute(text('LOCK TABLE active_queue_sessions IN SHARE ROW EXCLUSIVE MODE'))
        if (await rows(FORGET_BUSY_SQL))[0][0]:
            await db.rollback()
            return {'state': 'waiting'}
        tasks = await rows(FORGET_TASKS_SQL, messages=targets)
        conclusions = [row[0] for row in await rows(MESSAGE_DESCENDANTS_SQL, messages=targets, ids=ids, removed=removed)]
        again = await rows(FORGET_AGAIN_SQL, messages=targets, conclusions=conclusions) if removed and conclusions else []
        await execute(FORGET_CONCLUSIONS_SQL, conclusions=conclusions)
        if not removed:
            await execute(FORGET_NOTE_SQL, messages=targets, ids=ids, conclusions=conclusions)
        for conclusion in conclusions:
            await erase_conclusion_history(db, workspace_id, conclusion)
        held = await rows(SESSION_SUMMARIES_SQL)
        dropped = summaries_holding(held[0][0], targets, missing) if removed and held else []
        if dropped:
            await execute(FORGET_SUMMARIES_SQL, summaries=dropped)
        await execute(FORGET_MESSAGES_SQL, messages=targets)
        # What to make again is read before the end of the transaction, and queued after it, as Honcho queues a new message.
        lost = [int(task[2]) for task in tasks if task[0] == 'summary' and not task[1] and task[2]]
        summaries = []
        if held and (dropped or lost):
            last = (await rows(LAST_PLACE_SQL))[0][0]
            steps = get_configuration(None, await crud.get_session(db, session, workspace_id),
                                      await crud.get_workspace(db, workspace_name=workspace_id)).summary
            for mark in summary_marks(dropped, lost, last, steps.messages_per_short_summary, steps.messages_per_long_summary):
                summaries += [(mark, row) for row in await rows(SUMMARY_MARK_SQL, mark=mark)]
        await db.commit()
    except DBAPIError as error:
        await db.rollback()
        # A lock not free in time, or a deadlock: Honcho is busy with these rows, so this waits its turn.
        if getattr(error.orig, 'sqlstate', None) in ('55P03', '40P01'):
            return {'state': 'waiting'}
        raise
    if dropped:
        await safe_cache_delete(session_cache_key(workspace_id, session))

    def payload(row, place, configuration=None):
        return {'workspace_name': workspace_id, 'session_name': row.session_name, 'message_id': row.id, 'content': row.content,
                'peer_name': row.peer_name, 'created_at': row.created_at, 'message_public_id': row.public_id, 'seq_in_session': place,
                'configuration': configuration}

    # As Honcho queues new messages, one session's a call. A summary's message is not learned again, and a message learned
    # again is given a place where no summary is due.
    if summaries:
        quiet = schemas.MessageConfiguration(reasoning={'enabled': False})
        await enqueue([payload(row, mark, quiet) for mark, row in summaries], tenant_id=None)
    for name in dict.fromkeys(row.session_name for row in again):
        await enqueue([payload(row, 1) for row in again if row.session_name == name], tenant_id=None)
    return {'state': 'done', 'removed': len(conclusions), 'relearned': len(again)}


def hidden_cursor(after):
    """`after` is a page's `next`: the last row's hidden time and id, joined by a space."""
    if after in (None, ''):
        return None, None
    if not isinstance(after, str) or len(after) > 80 or after.count(' ') != 1:
        raise ValueError('invalid_hidden_cursor')
    at, identifier = after.split(' ')
    if not NATIVE_ID.fullmatch(identifier) or not re.fullmatch(r'[0-9TZ:.+-]{0,40}', at):
        raise ValueError('invalid_hidden_cursor')
    return at, identifier


# Why a fact is hidden: a newer one replaced it, it went unused, the owner hid it, or the owner corrected it.
HIDDEN_REASONS = ('replaced', 'unused', 'owner', 'corrected')


def hidden_page(rows, limit):
    """One page of hidden facts as the owner's dashboard lists them."""
    items = [{'id': r['id'], 'content': r['content'], 'level': r['level'], 'observer': r['observer'], 'observed': r['observed'],
              'created_at': r['created_at'].isoformat() if hasattr(r['created_at'], 'isoformat') else str(r['created_at']),
              'reason': r['reason'] if r['reason'] in HIDDEN_REASONS else 'replaced', 'hidden_at': r['hidden_at'] or None,
              'copied_from': r['copied_from']} for r in rows[:limit]]
    last = rows[limit - 1] if len(rows) > limit else None
    return {'items': items, 'next': (last['hidden_at'] or '') + ' ' + last['id'] if last else None}


def used_ids(body):
    if not isinstance(body, dict) or set(body) != {'ids'} or not isinstance(body['ids'], list) or not 1 <= len(body['ids']) <= 200 \
            or any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v in body['ids']):
        raise ValueError('invalid_used_request')
    return list(dict.fromkeys(body['ids']))


UNUSED_MIN_DAYS = 30


def hide_unused_request(body, now):
    """`before`: facts with no activity since then are hidden; never later than 30 days ago. `limit`: families per call."""
    from datetime import datetime, timedelta
    if not isinstance(body, dict) or set(body) != {'before', 'limit'} or not isinstance(body['before'], str) \
            or isinstance(body['limit'], bool) or not isinstance(body['limit'], int) or not 1 <= body['limit'] <= 500:
        raise ValueError('invalid_hide_unused_request')
    try: before = datetime.fromisoformat(body['before'])
    except ValueError: raise ValueError('invalid_hide_unused_request') from None
    if before.tzinfo is None:
        raise ValueError('invalid_hide_unused_request')
    if before > now - timedelta(days=UNUSED_MIN_DAYS):
        raise ValueError('hide_unused_too_recent')
    return before, body['limit']


def restore_ids(body):
    return fact_ids(body, 'invalid_restore_request')


def install(app):
    from fastapi import APIRouter, Body, Depends, HTTPException
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession
    from src.dependencies import db as write_db, read_db
    from src.security import require_auth

    router = APIRouter(prefix='/v3/workspaces/{workspace_id}/nocheh', dependencies=[Depends(require_auth(workspace_name='workspace_id'))])

    @router.get('/queue-health')
    async def queue_health(workspace_id: str, since: str | None = None, db: AsyncSession = read_db):
        from datetime import datetime
        try: after = datetime.fromisoformat(since) if since is not None else None
        except ValueError: raise HTTPException(status_code=400, detail='invalid_since') from None
        if after is not None and after.tzinfo is None: raise HTTPException(status_code=400, detail='invalid_since')
        return {'failed_items': await failed_queue_items(workspace_id, db, after)}

    @router.get('/failed-learning')
    async def failed_learning(workspace_id: str, db: AsyncSession = read_db):
        return await failed_learning_count(workspace_id, db)

    @router.post('/failed-learning/seen')
    async def see_learning(workspace_id: str, db: AsyncSession = write_db):
        return {'marked': await see_failed_learning(workspace_id, db)}

    @router.post('/failed-learning/retry')
    async def retry_learning(workspace_id: str, db: AsyncSession = write_db):
        return {'retried': await retry_failed_learning(workspace_id, db)}

    @router.post('/provenance')
    async def read(workspace_id: str, body: dict = Body(...), db: AsyncSession = read_db):
        async def documents(ids):
            result = await db.execute(text(DOCUMENTS_SQL), {'workspace': workspace_id, 'ids': ids})
            return [dict(row) for row in result.mappings()]

        async def messages(ids, limit=256):
            result = await db.execute(text(MESSAGES_SQL), {'workspace': workspace_id, 'ids': ids, 'limit': limit})
            return [dict(row) for row in result.mappings()]

        try:
            return await provenance(body, documents, messages)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None

    @router.get('/citation-coverage')
    async def coverage(workspace_id: str, db: AsyncSession = read_db):
        return await citation_coverage(workspace_id, db)

    @router.post('/session-descendants')
    async def descendants(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        async def load(session, limit):
            result = await db.execute(text(DESCENDANTS_SQL), {'workspace': workspace_id, 'session': session, 'limit': limit})
            return [(row[0], bool(row[1])) for row in result.all()]

        async def release(ids):
            await db.execute(text(RELEASE_HIDDEN_SQL), {'workspace': workspace_id, 'ids': ids})
            await db.commit()

        try:
            return await session_descendants(body, load, release)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None

    @router.post('/session-state')
    async def state(workspace_id: str, body: dict = Body(...), db: AsyncSession = read_db):
        async def load(session):
            row = (await db.execute(text(SESSION_STATE_SQL), {'workspace': workspace_id, 'session': session})).one()
            return bool(row[0]), int(row[1])

        async def conclusions(session):
            return (await db.execute(text(SESSION_CONCLUSIONS_SQL), {'workspace': workspace_id, 'session': session})).scalar_one()

        try:
            return await session_state(body, load, conclusions)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None

    @router.post('/message-forget')
    async def forget(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        try: ids, session, removed = forget_request(body)
        except ValueError as error: raise HTTPException(status_code=400, detail=str(error)) from None
        return await forget_messages(db, workspace_id, ids, session, removed)

    @router.post('/session-delete-again')
    async def delete_session_again(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        from src.deriver.enqueue import enqueue_deletion

        async def load(session):
            active, rows = (await db.execute(text(SESSION_STATE_SQL), {'workspace': workspace_id, 'session': session})).one()
            waiting, failed = (await db.execute(text(DELETION_QUEUE_SQL), {'workspace': workspace_id, 'session': session})).one()
            return bool(active), int(rows), int(waiting), int(failed)

        async def enqueue(session):
            # Honcho's own enqueue, as its DELETE route queues it, so the deriver runs it the same way.
            await enqueue_deletion(workspace_name=workspace_id, deletion_type='session', resource_id=session, db_session=db)
            await db.commit()

        try:
            return await delete_again(body, load, enqueue)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None

    @router.get('/hidden')
    async def hidden(workspace_id: str, after: str | None = None, size: int = 25, db: AsyncSession = read_db):
        try: at, identifier = hidden_cursor(after)
        except ValueError as error: raise HTTPException(status_code=400, detail=str(error)) from None
        if not 1 <= size <= 100: raise HTTPException(status_code=400, detail='invalid_hidden_size')
        result = await db.execute(text(HIDDEN_LIST_SQL), {'workspace': workspace_id, 'after_at': at, 'after_id': identifier, 'limit': size + 1})
        return hidden_page([dict(row) for row in result.mappings()], size)

    @router.post('/hidden/restore')
    async def restore(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        try: ids = restore_ids(body)
        except ValueError as error: raise HTTPException(status_code=400, detail=str(error)) from None
        result = await db.execute(text(RESTORE_HIDDEN_SQL), {'workspace': workspace_id, 'ids': ids})
        restored = [row[0] for row in result.all()]
        await db.commit()
        return {'restored': restored}

    @router.post('/used')
    async def used(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        try: ids = used_ids(body)
        except ValueError as error: raise HTTPException(status_code=400, detail=str(error)) from None
        result = await db.execute(text(USED_SQL), {'workspace': workspace_id, 'ids': ids})
        await db.commit()
        return {'marked': int(result.rowcount)}

    @router.post('/hide-unused')
    async def hide_unused(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        from datetime import datetime, timezone
        try: before, limit = hide_unused_request(body, datetime.now(timezone.utc))
        except ValueError as error: raise HTTPException(status_code=400, detail=str(error)) from None
        result = await db.execute(text(HIDE_UNUSED_SQL), {'workspace': workspace_id, 'before': before, 'limit': limit})
        hidden = [row[0] for row in result.all()]
        await db.commit()
        return {'hidden': len(hidden)}

    @router.post('/hide')
    async def hide(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        try: ids = fact_ids(body, 'invalid_hide_request')
        except ValueError as error: raise HTTPException(status_code=400, detail=str(error)) from None
        result = await db.execute(text(HIDE_FAMILY_SQL), {'workspace': workspace_id, 'ids': ids, 'reason': 'owner'})
        hidden = [row[0] for row in result.all()]
        await db.commit()
        return {'hidden': hidden}

    @router.post('/correct')
    async def correct(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        from src import crud, schemas
        try: identifier, content = correction_request(body)
        except ValueError as error: raise HTTPException(status_code=400, detail=str(error)) from None

        async def family_of(value):
            return (await db.execute(text(FAMILY_OF_SQL), {'workspace': workspace_id, 'id': value})).scalar_one_or_none()

        async def corrected(family):
            return (await db.execute(text(CORRECTED_SQL), {'workspace': workspace_id, 'family': family})).scalar_one_or_none()

        async def load(family, limit):
            result = await db.execute(text(FAMILY_SQL), {'workspace': workspace_id, 'family': family, 'limit': limit})
            return [dict(row) for row in result.mappings()]

        async def create(targets, words):
            # Honcho's own way of adding facts: it checks the peers and sessions and embeds the words.
            made = await crud.create_observations(db, [schemas.ConclusionCreate(content=words, observer_id=observer, observed_id=observed,
                                                                                session_id=session) for observer, observed, session in targets],
                                                  workspace_name=workspace_id)
            return [document.id for document in made]

        async def link(root, family, ids):
            await db.execute(text(LINK_CORRECTION_SQL), {'workspace': workspace_id, 'root': root, 'family': family, 'ids': ids})

        async def hide_family(families, reason):
            result = await db.execute(text(HIDE_FAMILY_SQL), {'workspace': workspace_id, 'ids': families, 'reason': reason})
            hidden = [row[0] for row in result.all()]
            await db.commit()
            return hidden

        try:
            return await correct_fact(identifier, content, family_of, corrected, load, create, link, hide_family)
        except LookupError as error:
            raise HTTPException(status_code=404, detail=str(error)) from None
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None

    app.include_router(router)
