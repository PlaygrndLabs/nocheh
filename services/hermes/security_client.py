"""Trusted parent-side streaming bridge; only scoped credentials reach the turn."""
import json
import os
import re
import sys
from urllib.error import HTTPError,URLError
from urllib.request import Request,build_opener,ProxyHandler

LAUNCHER='http://hermes-agent-sb:8787'
CAUSE=re.compile(r'[a-z][a-z0-9_]{0,47}(?::[1-5][0-9]{2})?')


def refused(error):
    """Why the launcher refused the turn: its cause, or its HTTP status alone."""
    try:cause=json.loads(error.read(4096)).get('cause')
    except Exception:cause=None
    finally:error.close()
    return cause if isinstance(cause,str) and CAUSE.fullmatch(cause) else f'launcher_refused:{error.code}' if 100<=error.code<=599 else 'launcher_refused'


def report(cause):
    """The bridge's last stderr line: the cause alone, which its parent reads with child_cause."""
    print(json.dumps({'cause':cause}),file=sys.stderr,flush=True)


def child_cause(stderr):
    """The cause a failed bridge reported as its last stderr line, or None: a code, never other output."""
    lines=(stderr or b'')[-4096:].strip().splitlines()
    try:cause=json.loads(lines[-1]).get('cause') if lines else None
    except Exception:return None
    return cause if isinstance(cause,str) and CAUSE.fullmatch(cause) else None


def main():
    raw=sys.stdin.buffer.read(2*1024*1024+1)
    if len(raw)>2*1024*1024:raise ValueError('turn_size_limit')
    request=Request(LAUNCHER+'/v1/turn',data=raw,headers={
      'Authorization':'Bearer '+os.environ['AGENT_KEY'],'Content-Type':'application/json'})
    try:response=build_opener(ProxyHandler({})).open(request,timeout=235)
    except HTTPError as error:report(refused(error));raise SystemExit(1) from None
    except (URLError,TimeoutError,ConnectionError):report('launcher_unreachable');raise SystemExit(1) from None
    with response:
        size=0
        for line in response:
            size+=len(line)
            if size>8*1024*1024:raise ValueError('turn_output_limit')
            json.loads(line)
            sys.stdout.buffer.write(line);sys.stdout.buffer.flush()

if __name__=='__main__':main()
