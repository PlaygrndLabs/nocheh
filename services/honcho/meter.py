"""Production Honcho egress: the memory part's reasoning provider and strictly budgeted embeddings."""
import hashlib
import hmac
import json
import math
import os
import re
import sqlite3
import sys
import time
import uuid
import urllib.error
import urllib.parse
import urllib.request
from decimal import Decimal, ROUND_CEILING
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import datetime, timedelta, timezone
from contextlib import contextmanager
try:
    from tools.operations.provider.embedding_config import embeddings
except ModuleNotFoundError:
    from embedding_config import embeddings

MODEL = 'text-embedding-3-small'
REASONING_MODEL = os.environ.get('NOCHEH_REASONING_MODEL') or os.environ.get('NOCHEH_MODEL', 'claude-sonnet-5-5')
# The model Honcho's chat answers memory lookups with, on the same provider (ADR-0431); the memory model when none is set.
LOOKUP_MODEL = os.environ.get('NOCHEH_LOOKUP_MODEL') or REASONING_MODEL
PILOT_LIMIT_MICRODOLLARS = 5_000_000
MAX_MONTHLY_LIMIT_CENTS = 1_500
# The memory thinking spending limit: off until the owner turns it on (ADR-0279).
MAX_THINKING_LIMIT_CENTS = 100_000
# Anthropic's list prices in USD per million tokens: input, output, cache read, 5-minute cache write.
# The same table as CLAUDE_PRICES in services/hermes/usage.py, which this container cannot import; a test keeps
# them equal. A model not listed has no price, so its thinking cannot be held to a dollar limit.
CLAUDE_PRICES = {
    'claude-fable-5-1': (10, 50, 0.25, 12.5),
    'claude-fable-5': (10, 50, 1, 12.5),
    'claude-opus-5-5': (4, 20, 0.2, 5),
    'claude-opus-5': (5, 25, 0.5, 6.25),
    'claude-opus-4-8': (5, 25, 0.5, 6.25),
    'claude-opus-4-7': (5, 25, 0.5, 6.25),
    'claude-opus-4-6': (5, 25, 0.5, 6.25),
    'claude-sonnet-5-5': (2, 10, 0.1, 2.5),
    'claude-sonnet-5': (2, 10, 0.2, 2.5),
    'claude-sonnet-4-6': (3, 15, 0.3, 3.75),
    'claude-haiku-5-5': (0.1, 0.5, 0.01, 0.125),
    'claude-haiku-4-5': (1, 5, 0.1, 1.25),
}
CLAUDE_LONG_PROMPT_PRICES = {'claude-haiku-5-5': (0.5, 2.5, 0.05, 0.625)}
CLAUDE_LONG_PROMPT = 100_000
# Memory thinking: Honcho's own calls on the OpenAI-compatible API, and Nocheh's memory learning on Anthropic's Messages
# API, which keeps a prompt cache (ADR-0380). Both count toward the same monthly thinking limit and spending pause.
THINKING_ROUTES = ('/v1/chat/completions', '/v1/messages')
THINKING_SQL = "route IN ('/v1/chat/completions','/v1/messages')"


# How providers say that the account is out of credit or at a limit (ADR-0485): the same values as in
# services/hermes/usage.py, which this container cannot import; tests keep them equal.
OUT_OF_CREDIT = re.compile(
    r'(?:insufficient|not[ _]enough|out[ _]of|\b(?:no|any))[ _](?:[a-z]+[ _]){0,2}(?:credit|balance|funds|quota)'
    r'|(?:credit|balance|quota|budget)s?[ _](?:[a-z]+[ _]){0,2}(?:too[ _]low|insufficient|exhausted|depleted|used[ _]up|exceeded|reached|failed)'
    r'|current[ _]quota|spend(?:ing)?[ _](?:limit|cap)|(?:usage|budget|billing|billing[ _]hard|daily|weekly|monthly|key)[ _]limit'
    r'|out[ _]of[ _](?:[a-z]+[ _])?usage|billing[ _](?:error|not[ _]active)|arrearage|payment[ _]required', re.I)
# A quota for a minute is a rate limit, which passes by itself.
SHORT_QUOTA = re.compile(r'per[ _]?(?:minute|second)|retry in \d|throttling|(?:concurrency|usage) allocated quota|increase your quota limit', re.I)
REFUSAL_PARTS = ('error', 'type', 'code', 'error_code', 'message', 'detail', 'details', 'metadata', 'raw', 'limit_source')
# The word Honcho's learning waits on (services/honcho/outage.py).
NO_CREDIT = 'provider_out_of_credit'
# How much of a refusal is read.
REFUSAL = 16*1024


def claude_name(model):
    """A Claude model's name as CLAUDE_PRICES keys it: no provider prefix, dashes for dots."""
    return re.sub(r'(\d)\.(\d)', r'\1-\2', str(model or '').strip().lower().removeprefix('anthropic/'))


def claude_rates(model):
    """A Claude model's list price card, or None when the model has no known price."""
    return CLAUDE_PRICES.get(claude_name(model))


def thinking_cost(model, usage):
    """Microdollars one thinking call cost at list price, from the tokens the provider reported, rounded up; None
    for a model with no known price or a call without a usage report. Anthropic's OpenAI-compatible API has no
    prompt caching, so there every prompt token is priced as input; its Messages API reports cache reads and writes
    apart from input (cache_read_input_tokens, cache_creation_input_tokens), each at its own rate."""
    rates=claude_rates(model)
    if rates is None or not isinstance(usage,dict): return None
    count=lambda name: usage.get(name) if type(usage.get(name)) is int and 0<=usage.get(name)<10**12 else 0
    prompt=count('prompt_tokens') or count('input_tokens')
    output=count('completion_tokens') or count('output_tokens')
    read,write=count('cache_read_input_tokens'),count('cache_creation_input_tokens')
    if not prompt and not output and not read and not write: return None
    # A day's totals pass the average call's prompt as card_prompt_tokens to pick the rate card.
    card=usage.get('card_prompt_tokens') if type(usage.get('card_prompt_tokens')) is int else prompt+read+write
    if card>CLAUDE_LONG_PROMPT: rates=CLAUDE_LONG_PROMPT_PRICES.get(claude_name(model),rates)
    total=(Decimal(prompt)*Decimal(str(rates[0]))+Decimal(output)*Decimal(str(rates[1]))
           +Decimal(read)*Decimal(str(rates[2]))+Decimal(write)*Decimal(str(rates[3])))
    return int(total.to_integral_value(rounding=ROUND_CEILING))


class Rejected(Exception):
    pass


class CoolingDown(Rejected):
    def __init__(self, seconds):
        self.seconds = seconds
        super().__init__('embedding_route_cooling_down')


class UnofferedTool(Exception):
    """The provider answered, and is paid for, but the answer calls a tool its request did not offer (ADR-0241)."""


class PreparationUnavailable(Rejected):
    """The archive could not prepare this request now; the same request can succeed later."""
    seconds=15
    def __init__(self):
        super().__init__('memory_preparation_unavailable')


class OutOfCredit(Rejected):
    """The secret check of this request met a provider account that is out of credit."""
    def __init__(self):
        super().__init__(NO_CREDIT)


class Ledger:
    def __init__(self, path):
        self.path = str(path)
        with self.connect() as db:
            db.execute('CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY, route TEXT, digest TEXT, reserved INTEGER, started REAL, status INTEGER, duration_ms INTEGER, usage TEXT)')
            db.execute("CREATE TABLE IF NOT EXISTS policy(id INTEGER PRIMARY KEY CHECK(id=1),monthly_since REAL)")
            db.execute('INSERT OR IGNORE INTO policy(id,monthly_since) VALUES(1,NULL)')
            policy_columns={row[1] for row in db.execute('PRAGMA table_info(policy)')}
            if 'monthly_limit' not in policy_columns: db.execute('ALTER TABLE policy ADD COLUMN monthly_limit INTEGER NOT NULL DEFAULT 5000000')
            if 'revision' not in policy_columns: db.execute('ALTER TABLE policy ADD COLUMN revision INTEGER NOT NULL DEFAULT 0')
            if 'last_operation_id' not in policy_columns: db.execute('ALTER TABLE policy ADD COLUMN last_operation_id TEXT')
            # Memory thinking's monthly dollar limit in microdollars; none until the owner turns one on.
            if 'thinking_limit' not in policy_columns: db.execute('ALTER TABLE policy ADD COLUMN thinking_limit INTEGER')
            # The UTC month Nocheh's one monthly spending limit was reached (ADR-0298); memory thinking waits until it passes.
            if 'spend_paused' not in policy_columns: db.execute('ALTER TABLE policy ADD COLUMN spend_paused TEXT')
            db.execute('CREATE TABLE IF NOT EXISTS embedding_route(id INTEGER PRIMARY KEY CHECK(id=1),provider TEXT,model TEXT,dimensions INTEGER)')
            db.execute('CREATE TABLE IF NOT EXISTS egress_cooldown(route TEXT PRIMARY KEY, until REAL NOT NULL, streak INTEGER NOT NULL, failed_at REAL NOT NULL)')
            if 'audit' not in [r[1] for r in db.execute('PRAGMA table_info(calls)')]: db.execute('ALTER TABLE calls ADD COLUMN audit TEXT')
            if 'settlement_version' not in [r[1] for r in db.execute('PRAGMA table_info(calls)')]:
                db.execute('ALTER TABLE calls ADD COLUMN settlement_version INTEGER NOT NULL DEFAULT 0')
            if 'outcome' not in [r[1] for r in db.execute('PRAGMA table_info(calls)')]:
                db.execute('ALTER TABLE calls ADD COLUMN outcome TEXT')
            # Old 502 rows did not distinguish an HTTP response from a lost
            # response. Preserve that uncertainty in the audit, but do not
            # mistake their admission holds for confirmed provider spending.
            monthly_since=db.execute('SELECT monthly_since FROM policy WHERE id=1').fetchone()[0]
            if monthly_since is not None:
                db.execute("UPDATE calls SET outcome='legacy_error_unverified' WHERE outcome IS NULL AND status>=400 AND started>=?",(monthly_since,))
            db.execute("UPDATE calls SET outcome='legacy_pilot_error' WHERE outcome IS NULL AND status>=400")
            # Preserve the exhausted pilot's historical accounting. Reconcile
            # confirmed monthly calls once, without changing failed or unknown
            # reservations; a restart cannot repeatedly lower a reservation.
            if monthly_since is not None:
                for (call,) in db.execute("SELECT id FROM calls WHERE route='/v1/embeddings' AND started>=? AND settlement_version=0 AND status IS NOT NULL",(monthly_since,)).fetchall():
                    self._settle_call(db,call)
            db.execute('CREATE TABLE IF NOT EXISTS call_rollups(month TEXT NOT NULL, route TEXT NOT NULL, outcome TEXT NOT NULL, '
                       'calls INTEGER NOT NULL, reserved INTEGER NOT NULL, duration_ms INTEGER NOT NULL, PRIMARY KEY(month,route,outcome))')
            db.execute('CREATE INDEX IF NOT EXISTS calls_started ON calls(started)')
            # Nocheh's usage tracker: daily totals per route, provider and model, never content.
            db.execute('CREATE TABLE IF NOT EXISTS usage_daily(day TEXT NOT NULL, route TEXT NOT NULL, provider TEXT NOT NULL, '
                       'model TEXT NOT NULL, calls INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, '
                       'input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, '
                       'cost_microdollars INTEGER NOT NULL DEFAULT 0, priced_calls INTEGER NOT NULL DEFAULT 0, '
                       'PRIMARY KEY(day,route,provider,model))')
            # Prompt cache reads and writes, reported apart from input by the Messages API (ADR-0380).
            present={row[1] for row in db.execute('PRAGMA table_info(usage_daily)')}
            # And the failed calls the provider refused for want of credit (ADR-0485).
            for name in ('cache_read_tokens','cache_write_tokens','out_of_credit'):
                if name not in present: db.execute(f'ALTER TABLE usage_daily ADD COLUMN {name} INTEGER NOT NULL DEFAULT 0')
            # Thinking recorded before the meter priced it, or a day's calls without a usage report, is priced from
            # the day's token totals, as the Usage page does, so this month's spend counts every call (ADR-0279).
            for day,route,provider,model,calls,failed,inputs,outputs,read,write in db.execute(
                    "SELECT day,route,provider,model,calls,failed,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens FROM usage_daily "
                    f"WHERE {THINKING_SQL} AND priced_calls<calls-failed").fetchall():
                if claude_rates(model) is None: continue
                answered=max(1,calls-failed)
                # A run of calls takes the rate card of its average prompt.
                cost=thinking_cost(model,{'input_tokens':inputs,'output_tokens':outputs,'cache_read_input_tokens':read,
                                          'cache_creation_input_tokens':write,'card_prompt_tokens':(inputs+read+write)//answered})
                db.execute('UPDATE usage_daily SET cost_microdollars=?,priced_calls=calls-failed WHERE day=? AND route=? AND provider=? AND model=?',
                           (cost or 0,day,route,provider,model))
        self._rolled=None
        self.roll_up()

    def roll_up(self, now=None):
        """Fold finished calls of closed months into per-month totals.

        Calls of the current cap window and of the previous calendar month stay
        as rows. Older rows become one total per month, route and outcome, so
        lifetime holds, released holds and unverified legacy errors stay
        visible and counted while the table stays bounded. The pilot window
        counts every call, so nothing is folded before monthly mode.
        """
        current=datetime.fromtimestamp(now or time.time(),timezone.utc).replace(day=1,hour=0,minute=0,second=0,microsecond=0)
        if self._rolled==current:return 0
        previous=(current-timedelta(days=1)).replace(day=1)
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            start,mode=self.window(db)
            if mode=='pilot':return 0
            before=min(start,previous.timestamp())
            rows=db.execute("SELECT strftime('%Y-%m',started,'unixepoch'),route,coalesce(outcome,CASE WHEN status IS NULL THEN 'unfinished' ELSE 'response' END),"
                            "count(*),coalesce(sum(reserved),0),coalesce(sum(duration_ms),0) FROM calls WHERE started<? GROUP BY 1,2,3",(before,)).fetchall()
            for month,route,outcome,calls,reserved,duration in rows:
                db.execute('INSERT INTO call_rollups(month,route,outcome,calls,reserved,duration_ms) VALUES(?,?,?,?,?,?) ON CONFLICT(month,route,outcome) '
                           'DO UPDATE SET calls=calls+excluded.calls,reserved=reserved+excluded.reserved,duration_ms=duration_ms+excluded.duration_ms',
                           (month,route or '',outcome,calls,reserved,duration))
            folded=db.execute('DELETE FROM calls WHERE started<?',(before,)).rowcount
        self._rolled=current
        return folded

    @staticmethod
    def _reported_tokens(usage):
        try: value=json.loads(usage) if isinstance(usage,str) else usage
        except (ValueError,TypeError): return None
        count=value.get('total_tokens',value.get('prompt_tokens')) if isinstance(value,dict) else None
        return count if type(count) is int and count>=0 else None

    def _settle_call(self,db,call):
        row=db.execute('SELECT route,reserved,status,usage FROM calls WHERE id=?',(call,)).fetchone()
        if row is None: return
        route,reserved,status,usage=row
        if route!='/v1/embeddings' or not isinstance(status,int): return
        tokens=self._reported_tokens(usage)
        if 200 <= status < 300 and tokens is not None:
            selected=db.execute('SELECT model FROM embedding_route WHERE id=1').fetchone()
            model=selected[0] if selected else MODEL
            price=embeddings({'NOCHEH_EMBEDDING_MODEL':model}).price_per_million
            settled=max(1,int((Decimal(tokens)*Decimal(str(price))).to_integral_value(rounding=ROUND_CEILING)))
            db.execute('UPDATE calls SET reserved=min(reserved,?),settlement_version=1 WHERE id=?',(settled,call))
        else:
            db.execute('UPDATE calls SET settlement_version=1 WHERE id=?',(call,))

    def switch_embedding(self, embedding):
        """After a confirmed memory rebuild Honcho embeds with another model; spending records stay."""
        with self.connect() as db:
            db.execute('INSERT OR REPLACE INTO embedding_route VALUES(1,?,?,?)',(embedding.provider,embedding.model,embedding.dimensions))

    def enable_monthly(self):
        # An explicit post-pilot cutover, persisted once; restart cannot reset it.
        with self.connect() as db:
            db.execute('UPDATE policy SET monthly_since=coalesce(monthly_since,?) WHERE id=1',(time.time(),))

    def window(self, db):
        since=db.execute('SELECT monthly_since FROM policy WHERE id=1').fetchone()[0]
        if since is None: return 0, 'pilot'
        month=datetime.now(timezone.utc).replace(day=1,hour=0,minute=0,second=0,microsecond=0).timestamp()
        return max(since,month), 'monthly'

    def set_monthly_limit(self, limit_cents, expected_revision, operation_id, end_trial=False):
        """Set the monthly search limit; with end_trial, a ledger still on the $5 trial switches to monthly in the same step."""
        if type(limit_cents) is not int or not 0 <= limit_cents <= MAX_MONTHLY_LIMIT_CENTS:
            raise Rejected('invalid_budget_limit')
        if type(expected_revision) is not int or expected_revision < 0:
            raise Rejected('invalid_budget_revision')
        try:
            if type(operation_id) is not str or str(uuid.UUID(operation_id)) != operation_id:
                raise ValueError()
        except (ValueError, AttributeError):
            raise Rejected('invalid_budget_operation') from None
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            since, current, revision, previous=db.execute(
                'SELECT monthly_since,monthly_limit,revision,last_operation_id FROM policy WHERE id=1').fetchone()
            if since is None and not end_trial: raise Rejected('monthly_budget_not_enabled')
            proposed=limit_cents*10_000
            if previous==operation_id:
                if current!=proposed: raise Rejected('budget_operation_conflict')
                return revision
            if revision!=expected_revision: raise Rejected('budget_version_conflict')
            db.execute('UPDATE policy SET monthly_limit=?,revision=revision+1,last_operation_id=?,monthly_since=coalesce(monthly_since,?) WHERE id=1',
                       (proposed,operation_id,time.time()))
            return revision+1

    def set_thinking_limit(self, limit_cents, expected_revision, operation_id):
        """Turn memory thinking's monthly dollar limit on with an amount in cents ($0 pauses thinking), or off with None."""
        if limit_cents is not None and (type(limit_cents) is not int or not 0 <= limit_cents <= MAX_THINKING_LIMIT_CENTS):
            raise Rejected('invalid_thinking_limit')
        if type(expected_revision) is not int or expected_revision < 0:
            raise Rejected('invalid_budget_revision')
        try:
            if type(operation_id) is not str or str(uuid.UUID(operation_id)) != operation_id:
                raise ValueError()
        except (ValueError, AttributeError):
            raise Rejected('invalid_budget_operation') from None
        proposed=None if limit_cents is None else limit_cents*10_000
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            current, revision, previous=db.execute(
                'SELECT thinking_limit,revision,last_operation_id FROM policy WHERE id=1').fetchone()
            if previous==operation_id:
                if current!=proposed: raise Rejected('budget_operation_conflict')
                return revision
            if revision!=expected_revision: raise Rejected('budget_version_conflict')
            db.execute('UPDATE policy SET thinking_limit=?,revision=revision+1,last_operation_id=? WHERE id=1',
                       (proposed,operation_id))
            return revision+1

    def set_spend_pause(self, month):
        """Pause memory thinking for `month` ('YYYY-MM', UTC) at the monthly spending limit, or resume with None."""
        if month is not None and not (type(month) is str and re.fullmatch(r'\d{4}-\d{2}', month)):
            raise Rejected('invalid_spending_pause')
        with self.connect() as db:
            db.execute('UPDATE policy SET spend_paused=? WHERE id=1', (month,))

    @staticmethod
    def thinking_spent(db, now=None):
        """Microdollars memory thinking cost this UTC month, at list price."""
        first=datetime.fromtimestamp(now or time.time(),timezone.utc).strftime('%Y-%m-01')
        return db.execute(f"SELECT coalesce(sum(cost_microdollars),0) FROM usage_daily WHERE {THINKING_SQL} AND day>=?",
                          (first,)).fetchone()[0]

    @staticmethod
    def month_start(now=None):
        return datetime.fromtimestamp(now or time.time(),timezone.utc).replace(
            day=1,hour=0,minute=0,second=0,microsecond=0).timestamp()

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=20)
        db.execute('PRAGMA synchronous=FULL')
        try:
            with db: yield db
        finally: db.close()

    def reserve(self, route, body, embedding=None, model=None):
        embedding=embedding or embeddings({})
        amount = embedding.reservation if route == '/v1/embeddings' else 0
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if amount:
                cooldown=db.execute('SELECT until FROM egress_cooldown WHERE route=?',(route,)).fetchone()
                if cooldown and cooldown[0]>time.time():
                    raise CoolingDown(math.ceil(cooldown[0]-time.time()))
            if amount:
                selected=(embedding.provider,embedding.model,embedding.dimensions)
                previous=db.execute('SELECT provider,model,dimensions FROM embedding_route WHERE id=1').fetchone()
                # Old ledgers used the fixed small model. Do not mix those vectors.
                if previous is None and db.execute("SELECT 1 FROM calls WHERE route='/v1/embeddings' LIMIT 1").fetchone():previous=('openai',MODEL,1536)
                if previous is not None and previous!=selected:raise Rejected('embedding_model_change_requires_rebuild')
                db.execute('INSERT OR IGNORE INTO embedding_route VALUES(1,?,?,?)',selected)
            start,mode=self.window(db)
            limit=PILOT_LIMIT_MICRODOLLARS if mode=='pilot' else db.execute('SELECT monthly_limit FROM policy WHERE id=1').fetchone()[0]
            total = db.execute("SELECT coalesce(sum(CASE WHEN outcome IN ('http_error','legacy_error_unverified') THEN 0 ELSE reserved END),0) FROM calls WHERE route='/v1/embeddings' AND started>=?",(start,)).fetchone()[0]
            if amount and total + amount > limit:
                raise Rejected('pilot_budget_exhausted' if mode=='pilot' else 'monthly_budget_exhausted')
            thinking_limit,spend_paused=db.execute('SELECT thinking_limit,spend_paused FROM policy WHERE id=1').fetchone()
            # Memory search keeps working so recall still finds notes; only thinking waits for next month (ADR-0298).
            if route in THINKING_ROUTES and spend_paused==datetime.now(timezone.utc).strftime('%Y-%m'):
                raise Rejected('monthly_spend_limit_reached')
            if route in THINKING_ROUTES and thinking_limit is not None:
                # A model without a known price could spend past the limit unseen, so it is refused while one is on.
                if claude_rates(model or REASONING_MODEL) is None: raise Rejected('thinking_price_unknown')
                # Counted from finished calls: calls already under way can pass the limit by their own cost.
                if self.thinking_spent(db) >= thinking_limit: raise Rejected('monthly_thinking_limit_reached')
            audit={'owner_wording':b'Database credentials are in my password manager.' in body,
                   'synthetic_raw_canary':b'mango123' in body}
            return db.execute('INSERT INTO calls(route,digest,reserved,started,audit) VALUES(?,?,?,?,?)',
                (route, hashlib.sha256(body).hexdigest(), amount, time.time(),json.dumps(audit))).lastrowid

    def _count_usage(self,db,route,status,usage,provider,model,now=None,no_credit=False):
        moment=datetime.fromtimestamp(now or time.time(),timezone.utc)
        value=usage if isinstance(usage,dict) else {}
        def count(name):
            number=value.get(name)
            return number if type(number) is int and 0<=number<10**12 else 0
        inputs=count('prompt_tokens') or count('input_tokens') or (count('total_tokens') if route=='/v1/embeddings' else 0)
        outputs=count('completion_tokens') or count('output_tokens')
        read,write=count('cache_read_input_tokens'),count('cache_creation_input_tokens')
        ok=isinstance(status,int) and 200<=status<300
        cost=None
        if route=='/v1/embeddings' and ok and self._reported_tokens(usage) is not None:
            price=embeddings({'NOCHEH_EMBEDDING_MODEL':model}).price_per_million if model else 0
            cost=int((Decimal(self._reported_tokens(usage))*Decimal(str(price))).to_integral_value(rounding=ROUND_CEILING))
        elif route in THINKING_ROUTES and ok:
            # Memory thinking is priced as it finishes, so its monthly dollar limit counts real spend.
            cost=thinking_cost(model,value)
        key=(moment.strftime('%Y-%m-%d'),route,(provider or 'unknown')[:40],(model or 'unknown')[:120])
        db.execute('INSERT INTO usage_daily(day,route,provider,model) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',key)
        db.execute('UPDATE usage_daily SET calls=calls+1,failed=failed+?,out_of_credit=out_of_credit+?,input_tokens=input_tokens+?,output_tokens=output_tokens+?,'
                   'cache_read_tokens=cache_read_tokens+?,cache_write_tokens=cache_write_tokens+?,'
                   'cost_microdollars=cost_microdollars+?,priced_calls=priced_calls+? WHERE day=? AND route=? AND provider=? AND model=?',
                   (int(not ok),int(no_credit),inputs,outputs,read,write,cost or 0,int(cost is not None),*key))
        db.execute('DELETE FROM usage_daily WHERE day<?',((moment-timedelta(days=400)).strftime('%Y-%m-%d'),))

    def usage(self, since_day):
        with self.connect() as db:
            db.row_factory=sqlite3.Row
            return [dict(row) for row in db.execute('SELECT * FROM usage_daily WHERE day>=? ORDER BY day,route,provider,model',(since_day,))]

    def finish(self, call, status, duration, usage, outcome=None, provider='', model='', no_credit=False):
        self.roll_up()
        with self.connect() as db:
            row=db.execute('SELECT route,started FROM calls WHERE id=?',(call,)).fetchone()
            if outcome not in (None,'response','http_error','transport_error'):
                raise ValueError('invalid_egress_outcome')
            if outcome is None:
                outcome='legacy_error_unverified' if status>=400 else 'response'
            db.execute('UPDATE calls SET status=?,duration_ms=?,usage=?,outcome=? WHERE id=?',
                (status, round(duration*1000), json.dumps(usage), outcome, call))
            self._settle_call(db,call)
            if row:self._count_usage(db,row[0],status,usage,provider,model,no_credit=no_credit)
            if row and row[0]=='/v1/embeddings':
                previous=db.execute('SELECT until,streak,failed_at FROM egress_cooldown WHERE route=?',(row[0],)).fetchone()
                # A call already under way when the last failure was counted belongs to that failure: calls of one burst that fail
                # together pause the route once, and only a call let through after the pause can make the next one longer (ADR-0461).
                later=previous is None or row[1]>previous[2]
                if 500<=status<600 and later:
                    now=time.time();streak=(previous[1] if previous else 0)+1
                    until=now+min(3600,60*2**min(streak-1,6))
                    db.execute('INSERT INTO egress_cooldown(route,until,streak,failed_at) VALUES(?,?,?,?) '
                               'ON CONFLICT(route) DO UPDATE SET until=excluded.until,streak=excluded.streak,failed_at=excluded.failed_at',
                               (row[0],until,streak,now))
                elif 200<=status<300 and previous and later:
                    db.execute('DELETE FROM egress_cooldown WHERE route=?',(row[0],))

    def report(self):
        with self.connect() as db:
            db.row_factory = sqlite3.Row
            calls = [dict(row) for row in db.execute('SELECT * FROM calls ORDER BY id')]
            rollups = [dict(row) for row in db.execute('SELECT * FROM call_rollups ORDER BY month,route,outcome')]
            start,mode=self.window(db)
            monthly_limit,revision,thinking_limit=db.execute('SELECT monthly_limit,revision,thinking_limit FROM policy WHERE id=1').fetchone()
            first=datetime.now(timezone.utc).strftime('%Y-%m-01')
            thinking=db.execute("SELECT coalesce(sum(cost_microdollars),0),coalesce(sum(calls-failed-priced_calls),0) FROM usage_daily "
                                f"WHERE {THINKING_SQL} AND day>=?",(first,)).fetchone()
            selected=db.execute('SELECT provider,model,dimensions FROM embedding_route WHERE id=1').fetchone()
        limit=PILOT_LIMIT_MICRODOLLARS if mode=='pilot' else monthly_limit
        active=[c for c in calls if c['started']>=start and c['route']=='/v1/embeddings']
        released=sum(c['reserved'] for c in active if c['outcome'] in ('http_error','legacy_error_unverified'))
        reserved=sum(c['reserved'] for c in active)-released
        legacy=sum(c['reserved'] for c in active if c['outcome']=='legacy_error_unverified')
        embedding=embeddings({'NOCHEH_EMBEDDING_MODEL':selected['model']}) if selected else embeddings({})
        return {'limit_usd':limit/1e6,'limit_cents':limit//10_000,'max_limit_cents':MAX_MONTHLY_LIMIT_CENTS,
                'revision':revision,'window_started_at':datetime.fromtimestamp(start,timezone.utc).isoformat(),
                'mode':mode,'reserved_usd':reserved/1e6,
                'thinking_limit_usd':None if thinking_limit is None else thinking_limit/1e6,
                'thinking_limit_cents':None if thinking_limit is None else thinking_limit//10_000,
                'max_thinking_limit_cents':MAX_THINKING_LIMIT_CENTS,
                'thinking_spent_usd':thinking[0]/1e6,
                'thinking_remaining_usd':None if thinking_limit is None else max(0,thinking_limit-thinking[0])/1e6,
                'thinking_unpriced_requests':thinking[1],'remaining_usd':max(0,limit-reserved)/1e6,
                'counted_toward_cap_usd':reserved/1e6,
                'lifetime_reserved_usd':(sum(c['reserved'] for c in calls)+sum(r['reserved'] for r in rollups))/1e6,
                'released_error_holds_usd':released/1e6,
                'legacy_error_exposure_unverified_usd':legacy/1e6,
                'embedding_route':dict(selected) if selected else None,
                'embedding_hold_usd':embedding.reservation/1e6,
                'pricing_usd_per_million_embedding_tokens':embedding.price_per_million,
                'note': 'Reported successes settle by tokens. Explicit HTTP errors do not count toward the cap; transport failures, unfinished and unreported calls retain their hold. Legacy error type and provider billing remain unverified; this is not an invoice.', 'calls': calls, 'monthly_rollups': rollups}

    def summary(self):
        report=self.report();start=datetime.fromisoformat(report['window_started_at']).timestamp()
        current=[call for call in report['calls'] if call['started']>=start]
        embeddings=[call for call in current if call['route']=='/v1/embeddings']
        month=self.month_start()
        reasoning=sum(call['route'] in THINKING_ROUTES and call['outcome']!='http_error' and call['started']>=month
                      for call in report['calls'])
        tokens=reported=0
        for call in embeddings:
            if not isinstance(call['status'],int) or not 200 <= call['status'] < 300: continue
            count=self._reported_tokens(call['usage'])
            if count is not None:tokens+=count;reported+=1
        return {key:value for key,value in report.items() if key!='calls'} | {
            'embedding_requests':len(embeddings),'reasoning_requests':reasoning,
            'total_requests':len(current),
            'embedding_reported_requests':reported,'embedding_unreported_requests':len(embeddings)-reported,
            'embedding_tokens':tokens,
            'estimated_embedding_cost_usd':round(tokens*report['pricing_usd_per_million_embedding_tokens']/1_000_000,8)}


OUTPUT_BOUND = 8192


def validate(route, payload, embedding=None):
    embedding=embedding or embeddings({})
    if not isinstance(payload, dict):
        raise Rejected('object_required')
    if route == '/v1/embeddings':
        if set(payload) - {'model', 'input', 'dimensions', 'encoding_format'}:
            raise Rejected('embedding_fields_denied')
        if payload.get('model') != embedding.model or payload.get('dimensions',1536) != embedding.dimensions:
            raise Rejected('embedding_model_denied')
        value = payload.get('input')
        def size(item):
            if isinstance(item,str): return len(item.encode('utf-8'))
            if isinstance(item,list) and item and all(type(n) is int and 0 <= n < 300000 for n in item): return len(item)
            raise Rejected('embedding_input_denied')
        if isinstance(value,str) or (isinstance(value,list) and value and type(value[0]) is int): bound=size(value)
        elif isinstance(value,list) and 0 < len(value) <= 100: bound=sum(size(v) for v in value)
        else: raise Rejected('embedding_input_denied')
        # UTF-8 bytes bound token count. At reviewed model prices this costs at
        # most $0.002622 (small) or $0.017040 (large), below its reservation.
        if not 0 < bound <= 131072: raise Rejected('embedding_bound_exceeded')
        if payload.get('encoding_format','float') not in ('float','base64'): raise Rejected('encoding_denied')
        payload={**payload,'dimensions':embedding.dimensions}
    elif route == '/v1/chat/completions':
        if payload.get('model') not in (REASONING_MODEL, LOOKUP_MODEL): raise Rejected('reasoning_model_denied')
        if not isinstance(payload.get('messages'),list): raise Rejected('messages_required')
        # Covers Honcho's own output caps (long session summaries ask for 6000).
        for field in ('max_tokens','max_completion_tokens'):
            if field in payload and (type(payload[field]) is not int or not 0 < payload[field] <= OUTPUT_BOUND): raise Rejected('output_bound_exceeded')
        if not any(k in payload for k in ('max_tokens','max_completion_tokens')): payload['max_completion_tokens']=OUTPUT_BOUND
    elif route == '/v1/messages':
        # Nocheh's memory learning (ADR-0380): one answer, no tools, on the memory model, which the meter names.
        payload={**payload,'model':payload.get('model',REASONING_MODEL)}
        if payload['model'] != REASONING_MODEL: raise Rejected('reasoning_model_denied')
        if not isinstance(payload.get('messages'),list) or not payload['messages']: raise Rejected('messages_required')
        if set(payload) - {'model','system','messages','max_tokens','thinking','output_config','stream','metadata'}: raise Rejected('messages_fields_denied')
        if payload.get('stream'): raise Rejected('messages_stream_denied')
        if type(payload.get('max_tokens')) is not int or not 0 < payload['max_tokens'] <= OUTPUT_BOUND: raise Rejected('output_bound_exceeded')
        # Learning answers as Honcho's chat did on the OpenAI-compatible route, without thinking. Sonnet 5.5 turns thinking
        # off only this way ('disabled' is refused); other models keep their default.
        if 'thinking' not in payload and claude_name(payload['model'])=='claude-sonnet-5-5': payload['thinking']={'type':'between_tools'}
    else: raise Rejected('route_denied')
    return payload


# The pinned Honcho's own tool names (src/utils/agent_tools.py). A name a model makes up may carry chat text, so the
# refusal log names only these and calls any other 'other'.
HONCHO_TOOLS = frozenset({'create_observations_deductive', 'create_observations_inductive', 'delete_observations',
                          'get_messages_by_date_range', 'get_observation_context', 'get_peer_card', 'get_reasoning_chain',
                          'get_recent_observations', 'grep_messages', 'search_memory', 'search_messages',
                          'search_messages_temporal', 'update_notes', 'update_peer_card'})


def unoffered_tools(payload, content):
    """Tools a chat completion calls that its request did not offer; None when every call was offered.

    Honcho's memory chat runs any of its tools the model names, offered or not, and one it never offers under a
    session filter (get_recent_observations) reads every conversation, the owner's private chat included. So a
    reply may call only tools its request offered. An unreadable reply cannot be checked and counts as unoffered.
    The request's stream flag picks how to read the reply, as Honcho's OpenAI client does, whatever the provider's
    Content-Type says."""
    offered = set()
    for item in [*(payload.get('tools') or []), *(payload.get('functions') or [])]:
        function = item.get('function', item) if isinstance(item, dict) else None
        if isinstance(function, dict) and isinstance(function.get('name'), str):
            offered.add(function['name'])
    streamed = payload.get('stream') is True
    try:
        if streamed:
            data = [line[5:].removeprefix(b' ') for line in content.splitlines() if line.startswith(b'data:')]
            chunks = [json.loads(line) for line in data if line.strip() != b'[DONE]']
            if not chunks:
                raise ValueError()
            parts = [(choice.get('index', 0), choice.get('delta')) for chunk in chunks for choice in chunk.get('choices') or []]
        else:
            parts = [(choice.get('index', 0), choice.get('message')) for choice in json.loads(content).get('choices') or []]
        # A streamed call's name may arrive in pieces, joined per choice and call as the SDK does; a whole reply lists each call.
        names, joined = [], {}
        for index, part in parts:
            if not isinstance(part, dict):
                continue
            calls = [(call.get('index', position), call.get('function')) for position, call in enumerate(part.get('tool_calls') or [])]
            if part.get('function_call') is not None:
                calls.append(('function_call', part['function_call']))
            for position, function in calls:
                if function is None and streamed:
                    continue
                if not isinstance(function, dict):
                    raise TypeError()
                name = function.get('name')
                if name is None:
                    continue  # a streamed continuation carries only arguments
                if not isinstance(name, str):
                    raise TypeError()
                if streamed:
                    joined[(index, position)] = joined.get((index, position), '') + name
                else:
                    names.append(name)
    except (ValueError, AttributeError, TypeError):
        return ['unreadable']
    called = {name if name in HONCHO_TOOLS else 'other' for name in [*names, *joined.values()] if name not in offered}
    return sorted(called) or None


def refusal_words(body):
    """What a provider's refusal says of itself, from its parsed body or its plain text. Some providers wrap it in a list,
    and a gateway may pass on another provider's whole answer as text."""
    words, parts = [], list(body) if isinstance(body, list) else [body]
    for part in parts:
        if isinstance(part, str):
            try:
                inner = json.loads(part) if part.lstrip().startswith(('{', '[')) else None
            except (ValueError, RecursionError):
                inner = None
            if isinstance(inner, (dict, list)):
                parts.extend(inner if isinstance(inner, list) else [inner])
            else:
                words.append(part[:2000])
        elif isinstance(part, dict):
            parts.extend(part[name] for name in REFUSAL_PARTS if name in part)
    return ' '.join(words)


def out_of_credit(status, words):
    """Whether a refusal with this HTTP status, None when unknown, and these words says that the provider account is out of
    credit or at a limit."""
    return status == 402 or (status is None or status >= 400) and OUT_OF_CREDIT.search(words) is not None \
        and not SHORT_QUOTA.search(words)


def reason(route, status, error):
    """Log why the provider refused a request: its error type and message, never the request. Answers whether the
    provider account is out of credit."""
    try: body=error.read(REFUSAL+1)
    except Exception: body=b''
    # A longer answer is no plain refusal: cut, it is not JSON any more, and may repeat the request.
    body=body.decode('utf-8','replace') if len(body)<=REFUSAL else ''
    try: body=json.loads(body)
    except (ValueError,RecursionError): pass
    said=body[0] if isinstance(body,list) and body else body
    detail=said.get('error') or said if isinstance(said,dict) else said
    if not isinstance(detail,dict): detail={'message':detail}
    told=detail.get('message') or detail.get('detail')
    print(json.dumps({'event':'honcho_upstream_rejected','route':route,'status':status,
                      'type':str(detail.get('type') or detail.get('code') or '')[:80],
                      'message':told[:300] if isinstance(told,str) else ''}),file=sys.stderr,flush=True)
    return out_of_credit(status,refusal_words(body))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs): return None


class Egress:
    def __init__(self, ledger, token, paid_key, opener=None, prepare=None, embedding=None,
                 reasoning_key=None, reasoning_url=None, providers=None):
        self.ledger,self.token,self.paid_key = ledger,token,paid_key
        # Settings provider ids by route, for the usage tracker's rows.
        self.providers=providers or {}
        # The HTTPS provider the owner chose for memory in Settings › Models. Without
        # one the meter still starts: embeddings work and reasoning is refused.
        reasoning_url=(reasoning_url or '').strip().rstrip('/')
        if reasoning_url and not reasoning_url.startswith('https://'):
            raise Rejected('reasoning_route_denied')
        self.reasoning_key=(reasoning_key or '').strip()
        if reasoning_url and not self.reasoning_key: raise Rejected('reasoning_key_missing')
        self.reasoning_url=reasoning_url
        self.opener=opener or urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
        self.prepare=prepare
        self.embedding=embedding or embeddings({})

    def send(self, route, payload, workspace=None, background=False):
        payload=validate(route,payload,self.embedding)
        if self.prepare:
            if not isinstance(workspace,str) or not workspace: raise Rejected('memory_context_required')
            payload=validate(route,self.prepare(workspace,route,payload,background),self.embedding)
        paid=route=='/v1/embeddings'
        if not paid and not self.reasoning_url: raise Rejected('provider_not_configured')
        # The Messages API, with its prompt cache, is Anthropic's own: another provider answers on the OpenAI-compatible
        # route, which the caller then uses instead (ADR-0380).
        messages=route=='/v1/messages'
        if messages and urllib.parse.urlsplit(self.reasoning_url).hostname!='api.anthropic.com': raise Rejected('messages_route_unavailable')
        # Anthropic's OpenAI-compatible endpoint refuses response_format json_object (and
        # ignores the field). Honcho's json_object mode already puts the schema in the
        # prompt and repairs the reply, so the format is dropped there.
        if (not paid and urllib.parse.urlsplit(self.reasoning_url).hostname=='api.anthropic.com'
                and isinstance(payload.get('response_format'),dict) and payload['response_format'].get('type')=='json_object'):
            payload={k:v for k,v in payload.items() if k!='response_format'}
        if paid and not self.paid_key: raise Rejected('temporary_embedding_key_missing')
        data=json.dumps(payload,ensure_ascii=False).encode()
        if len(data)>1024*1024: raise Rejected('request_too_large')
        # Each reasoning call is held and priced at its own model, the memory model or the lookup model (ADR-0431).
        model=None if paid else payload.get('model') or REASONING_MODEL
        call=self.ledger.reserve(route,data,self.embedding,model)  # fsync transaction BEFORE any egress
        start=time.monotonic();status=502;usage=None;outcome='transport_error';no_credit=False
        url=self.embedding.url if paid else (self.reasoning_url+route.removeprefix('/v1'))
        try:
            key={'x-api-key':self.reasoning_key,'anthropic-version':'2023-06-01'} if messages else \
                {'Authorization':'Bearer '+(self.paid_key if paid else self.reasoning_key)}
            request=urllib.request.Request(url,data=data,headers={**key,'Content-Type':'application/json',
                # Providers behind browser checks reject Python's default client name.
                'User-Agent':'Nocheh'})
            with self.opener.open(request,timeout=180) as response:
                status=response.status;content=response.read(16*1024*1024+1)
                if len(content)>16*1024*1024: raise Rejected('response_too_large')
                kind=response.headers.get('Content-Type','application/json')
            outcome='response' if 200<=status<300 else 'http_error'
            try:
                if 'event-stream' in kind:
                    for line in content.splitlines():
                        if line.startswith(b'data: ') and line != b'data: [DONE]':
                            candidate=json.loads(line[6:]).get('usage')
                            if candidate: usage=candidate
                else: usage=json.loads(content).get('usage')
            except (ValueError,AttributeError): pass
            # A Messages request offers no tools, so its answer cannot call one.
            if not paid and not messages and outcome=='response':
                # The provider answered and is paid for, but Honcho never sees a call to a tool it did not offer.
                refused=unoffered_tools(payload,content)
                if refused:
                    print(json.dumps({'event':'honcho_unoffered_tool_refused','tools':refused}),file=sys.stderr,flush=True)
                    raise UnofferedTool()
            return status,kind,content
        except UnofferedTool:
            raise
        except urllib.error.HTTPError as error:
            status=error.code;outcome='http_error'
            no_credit=reason(route,status,error)
            error.close()
            # A 402 whatever the provider's own status, so no client asks again at once: learning waits (outage.py).
            if no_credit: return 402,'application/json',json.dumps({'error':{'message':NO_CREDIT,'code':status}}).encode()
            return status,'application/json',json.dumps({'error':{'message':'honcho_upstream_rejected','code':status}}).encode()
        except Exception:
            status=502
            return 502,'application/json',b'{"error":{"message":"honcho_upstream_unavailable"}}'
        finally:
            self.ledger.finish(call,status,time.monotonic()-start,usage,outcome,provider=self.providers.get(route,''),
                               model=self.embedding.model if paid else model,no_credit=no_credit)


def handler(egress):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args): pass
        def respond(self,status,kind,body,retry_after=None,retry=True):
            self.send_response(status);self.send_header('Content-Type',kind)
            if retry_after is not None:self.send_header('Retry-After',str(retry_after))
            if not retry:self.send_header('X-Should-Retry','false')
            self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
        def do_GET(self):
            if self.path=='/health': return self.respond(200,'application/json',b'{"ok":true}')
            if not hmac.compare_digest(self.headers.get('Authorization',''),'Bearer '+egress.token): return self.respond(401,'application/json',b'{}')
            if self.path!='/ledger': return self.respond(404,'application/json',b'{}')
            self.respond(200,'application/json',json.dumps(egress.ledger.report()).encode())
        def do_POST(self):
            if not hmac.compare_digest(self.headers.get('Authorization',''),'Bearer '+egress.token): return self.respond(401,'application/json',b'{}')
            try:
                length=int(self.headers.get('Content-Length','0'))
                if not 0 < length <= 1024*1024 or self.headers.get('Transfer-Encoding'): raise Rejected('request_bound_exceeded')
                status,kind,body=egress.send(self.path,json.loads(self.rfile.read(length)),self.headers.get('X-Nocheh-Workspace'),
                                             self.headers.get('X-Nocheh-Priority')=='background')
            except UnofferedTool:
                # A 5xx, so Honcho's own retry asks again (three attempts in all). The header stops its client from
                # also resending each attempt, which would pay for the same refused answer again.
                return self.respond(502,'application/json',b'{"error":{"message":"honcho_unoffered_tool_refused"}}',retry=False)
            except (CoolingDown,PreparationUnavailable) as error:
                return self.respond(503,'application/json',json.dumps({'error':{'message':str(error)}}).encode(),error.seconds)
            except OutOfCredit as error:
                return self.respond(402,'application/json',json.dumps({'error':{'message':str(error)}}).encode())
            except (Rejected,ValueError) as error:
                status,kind,body=403,'application/json',json.dumps({'error':{'message':str(error) if isinstance(error,Rejected) else 'invalid_json'}}).encode()
            self.respond(status,kind,body)
    return Handler


# Archive refusals that describe a race with a concurrent change, not the request: among them the safety epoch
# moving on or still being published during the request, as when the owner saves a memory (ADR-0220).
RETRYABLE_PREPARATION=frozenset({'audience_context_changed','runtime_context_conflict','guard_context_changed','guard_transition_pending'})


class ArchivePreparation:
    def __init__(self,url,token):
        self.url=url.rstrip('/')+'/internal/memory/prepare';self.token=token
        self.opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
    def __call__(self,workspace,route,payload,background=False):
        body={'workspace':workspace,'route':route,'payload':payload,**({'background':True} if background else {})}
        # Plain UTF-8, as Honcho sent it: escaped, Persian text takes three times the bytes, and a request within
        # the archive's 512 KiB guard could exceed its 1 MiB body limit.
        request=urllib.request.Request(self.url,data=json.dumps(body,ensure_ascii=False).encode(),
            headers={'Authorization':'Bearer '+self.token,'Content-Type':'application/json'})
        try:
            with self.opener.open(request,timeout=180) as response:
                content=response.read(2*1024*1024+1)
        except urllib.error.HTTPError as error:
            code=error.code
            try: reason=json.loads(error.read(4096)).get('error')
            except Exception: reason=None
            finally: error.close()
            # Only the archive's own refusals are final, such as a hidden message or a
            # request it may not prepare. Honcho drops a batch it is refused, but retries
            # an outage, and the guard epoch moving on mid-request is retried the same way.
            retry=code>=500 or isinstance(reason,str) and reason in RETRYABLE_PREPARATION
            # Which answer it was, as the archive's own code: Honcho's task keeps only the gateway's word.
            print(json.dumps({'event':'memory_preparation_'+('unavailable' if retry else 'refused'),'route':route,'status':code,
                              'reason':reason if isinstance(reason,str) and re.fullmatch(r'[a-z][a-z0-9_]{0,63}',reason) else None}),
                  file=sys.stderr,flush=True)
            if reason==NO_CREDIT: raise OutOfCredit() from None
            if retry: raise PreparationUnavailable() from None
            raise Rejected('memory_preparation_refused') from None
        except Exception: raise PreparationUnavailable() from None
        try:
            if len(content)>2*1024*1024: raise ValueError()
            return json.loads(content)['payload']
        except Exception: raise Rejected('memory_preparation_refused') from None


if __name__=='__main__':
    token=Path('/state/internal_token').read_text().strip()
    paid=Path('/run/secrets/temporary_embedding_key').read_text().strip()
    # The memory part's provider and key arrive in meter.env; both are empty until
    # a provider is chosen in Settings › Models.
    reasoning=os.environ.get('NOCHEH_REASONING_KEY','').strip()
    if not token: raise SystemExit('internal_token_missing')
    archive=os.environ.get('NOCHEH_ARCHIVE_URL')
    prepare=ArchivePreparation(archive,token) if archive else None
    ThreadingHTTPServer(('0.0.0.0',8790),handler(Egress(Ledger('/ledger/budget.sqlite'),token,paid,prepare=prepare,
        embedding=embeddings(os.environ),reasoning_key=reasoning,reasoning_url=os.environ.get('NOCHEH_REASONING_URL',''),
        providers={'/v1/embeddings':os.environ.get('NOCHEH_EMBEDDING_PROVIDER','openai'),
                   '/v1/chat/completions':os.environ.get('NOCHEH_REASONING_PROVIDER',''),
                   '/v1/messages':os.environ.get('NOCHEH_REASONING_PROVIDER','')}))).serve_forever()
