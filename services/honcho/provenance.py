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


async def failed_learning_count(workspace_id, db):
    """How many of the workspace's derivation tasks ended with a terminal error, without their payloads or errors."""
    from sqlalchemy import text
    result = await db.execute(text('SELECT count(*) FROM queue WHERE ' + FAILED_LEARNING), {'workspace': workspace_id})
    return int(result.scalar_one())


async def retry_failed_learning(workspace_id, db):
    """Return the workspace's failed derivation tasks to Honcho's own queue, as if never attempted.

    Honcho marks a terminal failure processed with its error and never retries it, so learning lost to
    a provider outage stays lost. Clearing both lets the deriver run the task again on its saved messages;
    nothing is resent and no message is changed."""
    from sqlalchemy import text
    result = await db.execute(text('''UPDATE queue SET processed=false, error=NULL, payload=payload - '_retry_attempts'::text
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


# A replaced message, such as an edit's earlier text (ADR-0357). Honcho cannot delete one message, but every read of a
# message goes through its tombstone (H:src/crud/lifecycle.py live_message_row). So the conclusions resting on it go first,
# by Honcho's own delete: those citing it, those that cite nothing and were learned in its batch, and what was derived from
# them; then it is tombstoned, once Honcho has no learning left to do on it. Deleting its session later removes it for good.
FORGET_WAITING_SQL = '''SELECT count(*) FROM queue q JOIN messages m ON m.id=q.message_id
    WHERE q.workspace_name=:workspace AND m.workspace_name=:workspace AND m.public_id=ANY(:ids) AND NOT q.processed'''
MESSAGE_DESCENDANTS_SQL = '''WITH RECURSIVE target AS (
    SELECT id, public_id FROM messages WHERE workspace_name=:workspace AND public_id=ANY(:ids)
), seed AS (
    SELECT c.conclusion_id AS id FROM conclusion_source_messages c JOIN target t ON t.public_id=c.message_id
    WHERE c.workspace_name=:workspace
    UNION
    SELECT d.id FROM documents d WHERE d.workspace_name=:workspace AND jsonb_typeof(d.internal_metadata->'message_ids')='array'
    AND NOT EXISTS (SELECT 1 FROM conclusion_source_messages c WHERE c.workspace_name=:workspace AND c.conclusion_id=d.id)
    AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.internal_metadata->'message_ids') link(value)
        JOIN target t ON jsonb_typeof(link.value)='number' AND t.id=(link.value)::text::bigint)
), tree(id, depth) AS (
    SELECT d.id, 1 FROM seed JOIN documents d ON d.id=seed.id
    WHERE d.workspace_name=:workspace AND (d.deleted_at IS NULL OR d.deleted_at>=''' + HIDDEN_FLOOR + ''')
    UNION
    SELECT d.id, tree.depth+1 FROM tree
    JOIN document_sources s ON s.source_id=tree.id AND s.workspace_name=:workspace
    JOIN documents d ON d.id=s.derived_id
    WHERE d.workspace_name=:workspace AND (d.deleted_at IS NULL OR d.deleted_at>=''' + HIDDEN_FLOOR + ''') AND tree.depth<8
)
SELECT d.id, d.deleted_at IS NOT NULL AS hidden FROM (SELECT DISTINCT id FROM tree) t JOIN documents d ON d.id=t.id
    WHERE d.workspace_name=:workspace ORDER BY d.deleted_at IS NOT NULL DESC, d.id LIMIT :limit'''
TOMBSTONE_MESSAGES_SQL = '''UPDATE messages SET deleted_at=now() WHERE workspace_name=:workspace AND public_id=ANY(:ids)
    AND deleted_at IS NULL'''


async def message_forget(body, waiting, load, release, tombstone):
    """One step of forgetting replaced messages. ``waiting`` says how many learning tasks Honcho has not finished for
    them; ``load`` gives (id, hidden) pairs of the conclusions resting on them, hidden first; ``release`` hands the hidden
    ones to Honcho's clean-up; ``tombstone`` marks the messages deleted and says how many it marked. The answer is
    `waiting`, the live conclusions for the caller to delete, or `done` once the messages are tombstoned."""
    if not isinstance(body, dict) or set(body) - {'message_ids', 'limit'} or not isinstance(body.get('message_ids'), list):
        raise ValueError('invalid_message_forget_request')
    ids, limit = body['message_ids'], body.get('limit', 100)
    if not 1 <= len(ids) <= 50 or any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v in ids) \
            or isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 100:
        raise ValueError('invalid_message_forget_request')
    ids = list(dict.fromkeys(ids))
    if await waiting(ids):
        return {'state': 'waiting'}
    rows = await load(ids, limit + 1)
    if any(not isinstance(v, str) or not NATIVE_ID.fullmatch(v) for v, _ in rows):
        raise ValueError('descendant_identity_invalid')
    hidden = [v for v, h in rows if h]
    if hidden:
        await release(hidden)
    live = [v for v, h in rows if not h]
    if live or len(rows) > limit:
        return {'state': 'conclusions', 'ids': live[:limit]}
    return {'state': 'done', 'removed': int(await tombstone(ids))}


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
        return {'failed': await failed_learning_count(workspace_id, db)}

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
    async def forget_messages(workspace_id: str, body: dict = Body(...), db: AsyncSession = write_db):
        async def waiting(ids):
            return int((await db.execute(text(FORGET_WAITING_SQL), {'workspace': workspace_id, 'ids': ids})).scalar_one())

        async def load(ids, limit):
            result = await db.execute(text(MESSAGE_DESCENDANTS_SQL), {'workspace': workspace_id, 'ids': ids, 'limit': limit})
            return [(row[0], bool(row[1])) for row in result.all()]

        async def release(ids):
            await db.execute(text(RELEASE_HIDDEN_SQL), {'workspace': workspace_id, 'ids': ids})
            await db.commit()

        async def tombstone(ids):
            result = await db.execute(text(TOMBSTONE_MESSAGES_SQL), {'workspace': workspace_id, 'ids': ids})
            await db.commit()
            return result.rowcount

        try:
            return await message_forget(body, waiting, load, release, tombstone)
        except ValueError as error:
            raise HTTPException(status_code=400, detail=str(error)) from None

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
