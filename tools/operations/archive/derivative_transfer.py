"""Versioned derivative transfer through the owner API; no runtime activation."""
import hashlib
import json
import re
import sqlite3
import tempfile
import urllib.error
from pathlib import Path
from urllib.parse import urlencode
from tools.operations.archive.archive import file_digest


# The rows that hold one numbered version of another record, which that one names as its active version.
VERSIONS={'guard_revisions':'source_id','derivative_selection_revisions':'selection_id','learned_versions':'entry_id','entity_claim_versions':'claim_id'}
HEADS={'guard_sources':'guard_revisions','derivative_selections':'derivative_selection_revisions','learned_entries':'learned_versions','entity_claims':'entity_claim_versions'}
# Made again when needed, and they name no message.
CACHES=('guard_fragments','runtime_prepared_values','runtime_prepared_inputs')
EMPTY=hashlib.sha256(b'').hexdigest()


def names(record):
    """What the other records call a record by."""
    kind,value=record['type'],record['value'];yield kind,record['key']
    if kind in VERSIONS:yield kind+'#',f"{value.get(VERSIONS[kind])}#{value.get('revision')}"
    if kind=='guard_revisions':yield 'guard_revision_operations',value['operation_id']


def needs(record):
    """The originals and records that a record cannot be without."""
    kind,value=record['type'],record['value']
    if kind=='derived_artifacts':
        if value.get('event_id') is not None:yield 'events',value['event_id']
        else:yield 'content_operations',(value.get('operation_reference') or {}).get('id')
        if value.get('artifact_id') is not None:yield 'artifacts',value['artifact_id']
        for parent in value.get('provenance',{}).get('parents',[]):yield 'derived_artifacts',parent.get('id')
    elif kind=='guard_sources':
        yield value.get('kind'),value.get('source_id')
        if value.get('event_id') is not None:yield 'events',value['event_id']
    elif kind=='guard_revisions':yield 'guard_sources',value.get('source_id')
    elif kind=='guard_activations':yield 'guard_revision_operations',value.get('operation_id')
    elif kind=='derivative_selections':
        yield 'events',value.get('event_id')
        if value.get('artifact_id') is not None:yield 'artifacts',value['artifact_id']
    elif kind=='derivative_selection_revisions':
        yield 'derivative_selections',value.get('selection_id');yield 'derived_artifacts',value.get('derived_id')
    elif kind=='derivative_activations':yield 'derivative_selection_revisions',value.get('operation_id')
    elif kind=='learned_versions':
        yield 'learned_entries',value.get('entry_id');yield 'derived_artifacts',value.get('derived_id')
        for evidence in value.get('evidence',[]):yield 'events',evidence.get('id')
    elif kind=='learned_activations':yield 'learned_versions',value.get('operation_id')
    elif kind=='memory_entity_suggestions':
        yield 'events',(value.get('source_reference') or {}).get('id')
        if value.get('merged_into') is not None:yield 'memory_entity_suggestions',value['merged_into']
    elif kind=='entity_claim_versions':
        yield 'entity_claims',value.get('claim_id')
        for evidence in value.get('evidence',[]):yield 'events',evidence.get('id')
    if kind in HEADS and value.get('active_revision') is not None:yield HEADS[kind]+'#',f"{record['key']}#{value['active_revision']}"


def emptied(record):
    """Whether a removal for good took what this record said, and left its row (src/stores/off-record-purge.ts forget)."""
    kind,value=record['type'],record['value']
    if kind=='derived_artifacts':return not value.get('content') and value.get('content_hash')!=EMPTY
    return kind=='guard_sources' and not value.get('input') or kind in ('guard_revisions','entity_claim_versions') and not value.get('content')


def leave_out(records,history,removed):
    """Take out of the exported records what cannot stand without what was removed for good (ADR-0531): the ones a removal
    emptied, the ones that rest on a removed message or file, and in turn every one that needs one of those. A record whose
    active version goes, goes with all its versions. The records from line `history` on are copies an earlier import kept:
    they take nothing with them, and one goes as well when what it needs is nowhere, since a removal deletes such copies
    without those that only name them. Returns how many it took out."""
    with tempfile.TemporaryDirectory(prefix='nocheh-portable-removed-') as temporary:
        index=sqlite3.connect(Path(temporary)/'removed.sqlite')
        try:
            index.execute('CREATE TABLE names(record integer,kind text,key text)')
            index.execute('CREATE TABLE needs(record integer,kind text,key text)')
            index.execute('CREATE TABLE gone(kind text,key text,PRIMARY KEY(kind,key))')
            index.execute('CREATE TABLE dropped(record integer PRIMARY KEY)')
            index.executemany('INSERT INTO gone VALUES(?,?)',removed)
            with records.open() as source:
                for number,line in enumerate(source):
                    record=json.loads(line);called=[(number,*name) for name in names(record)]
                    index.executemany('INSERT INTO names VALUES(?,?,?)',called)
                    index.executemany('INSERT INTO needs VALUES(?,?,?)',[(number,*need) for need in needs(record)])
                    if not emptied(record):continue
                    index.execute('INSERT INTO dropped VALUES(?)',(number,))
                    if number<history:index.executemany('INSERT OR IGNORE INTO gone VALUES(?,?)',[name[1:] for name in called])
            index.executescript('CREATE INDEX names_record ON names(record);CREATE INDEX names_name ON names(kind,key);CREATE INDEX needs_name ON needs(kind,key)')
            index.execute("""INSERT OR IGNORE INTO gone WITH RECURSIVE lost(kind,key) AS (SELECT kind,key FROM gone
                UNION SELECT n.kind,n.key FROM lost l JOIN needs d ON d.kind=l.kind AND d.key=l.key JOIN names n ON n.record=d.record WHERE d.record<:history)
                SELECT kind,key FROM lost""",{'history':history})
            for table in ('names','needs'):index.execute(f'INSERT OR IGNORE INTO dropped SELECT r.record FROM {table} r JOIN gone g ON g.kind=r.kind AND g.key=r.key')
            while index.execute("""INSERT OR IGNORE INTO dropped SELECT d.record FROM needs d WHERE d.record>=? AND d.kind NOT IN ('events','artifacts')
                AND d.record NOT IN (SELECT record FROM dropped)
                AND NOT EXISTS (SELECT 1 FROM names n WHERE n.kind=d.kind AND n.key=d.key AND n.record NOT IN (SELECT record FROM dropped))""",(history,)).rowcount>0:pass
            left={number for (number,) in index.execute('SELECT record FROM dropped')};kept=records.with_suffix('.kept')
            with records.open() as source,kept.open('w') as output:
                kept.chmod(0o600)
                for number,line in enumerate(source):
                    if number not in left:output.write(line)
            kept.replace(records)
            return len(left)
        finally:index.close()


def export_derivatives(api,directory,removed=None):
    """`removed` is what was removed for good (archive.py removals), left out with everything that rests on it, and on the
    `files` of the archive that stayed out with it."""
    directory=Path(directory);directory.mkdir(parents=True,exist_ok=False,mode=0o700)
    types=api.call('/v1/exports/derivatives/types')
    if types.get('format')!='nocheh-derivatives-v1' or not isinstance(types.get('types'),list):raise ValueError('derivative_format_unsupported')
    kinds=types['types']
    if len(kinds)!=len(set(kinds)) or any(not re.fullmatch('[a-z_]+',kind) for kind in kinds):raise ValueError('derivative_types_invalid')
    manifest={'format':'nocheh-derivatives-v1','complete':False,'records':0,'types':kinds,'automatic_activation':False}
    metadata=directory/'manifest.json';metadata.write_text(json.dumps(manifest,indent=2)+'\n');metadata.chmod(0o600)
    records=directory/'records.ndjson';history=0;removed=removed if removed and removed['removed'] else None
    with records.open('w') as output:
        records.chmod(0o600)
        for kind in [*kinds,None]:
            after=''
            if kind is None:history=manifest['records']
            while True:
                route='/v1/exports/derivative-history' if kind is None else '/v1/exports/derivatives'
                query={'after':after,'limit':20}
                if kind is not None:query['type']=kind
                page=api.call(route+'?'+urlencode(query))
                expected='nocheh-derivative-history-v1' if kind is None else 'nocheh-derivatives-v1'
                if page.get('format')!=expected:raise ValueError('derivative_format_unsupported')
                for record in page['records']:
                    if record.get('format')!='nocheh-derivative-record-v1' or record.get('type') not in kinds:raise ValueError('derivative_record_invalid')
                    if removed and record['type'] in CACHES:continue
                    output.write(json.dumps(record,ensure_ascii=False,separators=(',',':'))+'\n');manifest['records']+=1
                cursor=page.get('next')
                if cursor is None:break
                if not isinstance(cursor,str) or not cursor or len(cursor)>1024 or cursor==after:raise ValueError('derivative_cursor_invalid')
                after=cursor
    if removed:
        manifest['left_out']=leave_out(records,history,[*(('events',event) for event in removed['events']),*(('artifacts',file) for file in removed.get('files',()))])
        manifest['records']-=manifest['left_out']
    manifest.update(complete=True,records_sha256=file_digest(records))
    metadata.write_text(json.dumps(manifest,indent=2)+'\n')
    return manifest


def validate_derivatives(directory):
    directory=Path(directory);metadata=directory/'manifest.json';records=directory/'records.ndjson'
    if metadata.is_symlink() or records.is_symlink():raise ValueError('derivative_path_denied')
    manifest=json.loads(metadata.read_text())
    if manifest.get('format')!='nocheh-derivatives-v1' or manifest.get('complete') is not True:raise ValueError('incomplete_derivative_export')
    if file_digest(records)!=manifest.get('records_sha256'):raise ValueError('derivative_records_integrity_failed')
    kinds=manifest.get('types')
    if not isinstance(kinds,list) or len(kinds)!=len(set(kinds)) or any(not re.fullmatch('[a-z_]+',kind) for kind in kinds):raise ValueError('derivative_types_invalid')
    count=0
    with records.open('rb') as source:
        while line:=source.readline(72*1024*1024+1):
            if len(line)>72*1024*1024:raise ValueError('derivative_record_too_large')
            record=json.loads(line);count+=1
            if record.get('format')!='nocheh-derivative-record-v1' or record.get('type') not in kinds or not isinstance(record.get('value'),dict) or not isinstance(record.get('key'),str) or not re.fullmatch('[a-f0-9]{64}',str(record.get('sha256',''))):raise ValueError('derivative_record_invalid')
    if count!=manifest.get('records'):raise ValueError('derivative_record_count_mismatch')
    return manifest


def import_derivatives(api,directory):
    """Index offsets, not payloads, so large histories do not fill Python memory.

    Immutable parents precede children; a cycle/missing parent cannot be silently
    accepted. Owner API retries are idempotent and retain conflicting history.
    """
    directory=Path(directory);manifest=validate_derivatives(directory)
    available=api.call('/v1/exports/derivatives/types')
    if available.get('format')!='nocheh-derivatives-v1' or any(kind not in available.get('types',[]) for kind in manifest['types']):raise ValueError('derivative_format_unsupported')
    with tempfile.TemporaryDirectory(prefix='nocheh-portable-index-') as temporary:
        index=sqlite3.connect(Path(temporary)/'index.sqlite')
        try:
            index.execute('CREATE TABLE records(hash text PRIMARY KEY,kind text NOT NULL,offset integer NOT NULL,size integer NOT NULL,done integer NOT NULL DEFAULT 0)')
            with (directory/'records.ndjson').open('rb') as source:
                while True:
                    offset=source.tell();line=source.readline()
                    if not line:break
                    record=json.loads(line)
                    previous=index.execute('SELECT offset,size FROM records WHERE hash=?',(record['sha256'],)).fetchone()
                    if previous:
                        position=source.tell();source.seek(previous[0]);old=json.loads(source.read(previous[1]));source.seek(position)
                        if old!=record:raise ValueError('derivative_record_identity_conflict')
                    index.execute('INSERT OR IGNORE INTO records(hash,kind,offset,size) VALUES(?,?,?,?)',(record['sha256'],record['type'],offset,len(line)))
                index.commit()
                for kind in available['types']:
                    while index.execute('SELECT 1 FROM records WHERE kind=? AND done=0 LIMIT 1',(kind,)).fetchone():
                        progress=0;cursor=-1
                        while True:
                            batch=index.execute('SELECT hash,offset,size FROM records WHERE kind=? AND done=0 AND offset>? ORDER BY offset LIMIT 100',(kind,cursor)).fetchall()
                            if not batch:break
                            for checksum,offset,size in batch:
                                cursor=offset;source.seek(offset);record=json.loads(source.read(size))
                                try:api.call('/v1/imports/derivatives',{'records':[record]})
                                except urllib.error.HTTPError as error:
                                    try:code=json.loads(error.read(65536)).get('error')
                                    except (ValueError,AttributeError):code=None
                                    if kind in ('derived_artifacts','memory_entity_suggestions') and error.code==409 and code=='portable_parent_pending':continue
                                    raise RuntimeError('derivative_import_failed:'+str(code or error.code)) from None
                                index.execute('UPDATE records SET done=1 WHERE hash=?',(checksum,));progress+=1
                            index.commit()
                        if not progress:raise ValueError('derivative_parents_missing_or_cyclic')
                # Heads may precede their history during transfer; verify every
                # declaration after all immutable records have been restored.
                cursor=-1;verified=0
                while True:
                    batch=index.execute('SELECT offset,size FROM records WHERE offset>? ORDER BY offset LIMIT 100',(cursor,)).fetchall()
                    if not batch:break
                    for offset,size in batch:
                        cursor=offset;source.seek(offset);record=json.loads(source.read(size))
                        api.call('/v1/imports/derivatives/verify',{'records':[record]});verified+=1
            return {'imported':verified,'automatic_activation':False}
        finally:index.close()


def validate_references(directory,archive):
    """A complete bundle must contain every declared parent and active revision.

    Paginated exports are not a recovery snapshot. Concurrent append/head changes
    may produce a missing parent; reject that candidate before publishing it as
    complete instead of emitting a package which cannot be restored.
    """
    with tempfile.TemporaryDirectory(prefix='nocheh-portable-refs-') as temporary:
        index=sqlite3.connect(Path(temporary)/'references.sqlite')
        try:
            index.execute('CREATE TABLE refs(kind text,key text,PRIMARY KEY(kind,key))')
            def add(kind,key):
                if not isinstance(key,str) or not key:raise ValueError('portable_reference_invalid')
                index.execute('INSERT OR IGNORE INTO refs VALUES(?,?)',(kind,key))
            with (Path(archive)/'events.ndjson').open() as source:
                for line in source:
                    record=json.loads(line);add('events',record['id'])
                    for artifact in record['artifacts']:add('artifacts',artifact['id'])
            with (Path(directory)/'records.ndjson').open() as source:
                for line in source:
                    for name in names(json.loads(line)):add(*name)
            index.commit()
            with (Path(directory)/'records.ndjson').open() as source:
                for line in source:
                    for kind,key in needs(json.loads(line)):
                        if not isinstance(key,str) or not index.execute('SELECT 1 FROM refs WHERE kind=? AND key=?',(kind,key)).fetchone():
                            raise ValueError('portable_history_incomplete' if kind.endswith('#') else 'portable_reference_incomplete')
        finally:index.close()
