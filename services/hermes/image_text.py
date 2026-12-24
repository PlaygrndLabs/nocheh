"""Text and a short description of an image for Nocheh's preparation step, by Hermes's own vision tool.

Nocheh keeps the original image and checks this text for secrets; this only reads it.
The picture is decoded by nocheh-reader, away from every key, in a process and login of its
own (ADR-0285); only the PNG it made again, at most 2048 pixels a side, reaches the vision
tool. The provider and model are the Images part of Settings › Models. That PNG is read in
a child process that holds only that provider's key, bounded in time and memory, with a
Hermes home of its own; Hermes's own usage accounting reports its tokens.
A read that fails because a write found no room in the memory /tmp or was refused by the
locked-down container (ADR-0251) is no model call: it is counted for the owner's problem
notice instead.
"""
import asyncio
import base64
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from . import reader_client, usage
from .prompts import text as prompt_text

LIMIT = 50 * 1024 * 1024
TEXT_LIMIT = 100_000
SECONDS = 240
MEMORY = 2 * 1024 * 1024 * 1024
ROUTE = 'NOCHEH_IMAGE_ROUTE_'
KEY = 'NOCHEH_IMAGE_KEY'
# A provider that is busy or unreachable may answer a moment later.
TRANSIENT = ('429', 'rate limit', 'overloaded', '500', '502', '503', '504', 'timed out', 'timeout', 'connection')
# Hermes's vision tool reports the SDK's error after its own words, such as "Error analyzing image: Error code: 529 - ...".
TOLD = 'Error analyzing image: '


def route():
    """The Settings › Models choice for images, or None while it has none."""
    url, key, model = (os.environ.get(ROUTE + name, '').strip() for name in ('URL', 'KEY', 'MODEL'))
    return {'url': url.rstrip('/'), 'key': key, 'model': model,
            'provider': os.environ.get(ROUTE + 'PROVIDER', '').strip()} if url and key and model else None


def read_image(body):
    selected = route()
    if selected is None:
        return {'state': 'not_configured'}
    data = base64.b64decode(body['bytes_base64'], validate=True)
    if len(data) > LIMIT:
        return {'state': 'too_large'}
    instruction = prompt_text(body.get('prompts'), 'images.read')
    # The picture is decoded away from every key; only the PNG the reader made from it goes on to the model.
    hint = {name: body.get(name) for name in ('name', 'mime_type') if isinstance(body.get(name), str)}
    made, data = reader_client.read('image', data, hint)
    if made.get('state') != 'done':
        return {'state': 'too_large' if made.get('state') == 'too_large' else 'unreadable'}

    def bounded():
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY, MEMORY))
    failure = None
    try:
        with tempfile.TemporaryDirectory(prefix='nocheh-image-') as home:
            # Every provider is reached through its OpenAI-compatible API. Hermes would switch an
            # Anthropic address to its Messages API now that the image has that SDK; a one-shot image
            # read gains nothing from it.
            Path(home, 'config.yaml').write_text(json.dumps({'auxiliary': {'vision': {
                'provider': 'custom', 'model': selected['model'], 'base_url': selected['url'], 'api_key': '${env:' + KEY + '}',
                'api_mode': 'chat_completions'}}}))
            environment = {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'PYTHONPATH': os.environ.get('PYTHONPATH', ''),
                           'HOME': home, 'TMPDIR': home, 'HERMES_HOME': home, KEY: selected['key'],
                           **{name: os.environ[name] for name in ('HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy',
                                                                  'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE') if name in os.environ}}
            try:
                child = subprocess.run([sys.executable, '-m', 'services.hermes.image_text', json.dumps({'prompt': instruction})], input=data,
                                       capture_output=True, timeout=SECONDS, env=environment, preexec_fn=bounded, check=False)
                result = json.loads((child.stdout.strip().splitlines() or [b''])[-1])
            except subprocess.TimeoutExpired:
                result = {'state': 'failed', 'reason': 'timed_out'}
            except ValueError:
                result = {'state': 'failed', 'reason': 'nocheh_error'}
            if not isinstance(result, dict) or result.get('state') not in ('done', 'failed', 'unreadable'):
                result = {'state': 'failed', 'reason': 'nocheh_error'}
            # A read that did not get as far as the model, while /tmp has no room for the image, failed for want of room.
            if result['state'] == 'unreadable' or result.get('reason') == 'nocheh_error':
                failure = result.get('write_failure') if result.get('write_failure') in usage.WRITE_FAILURES else \
                    'temp_full' if usage.temp_full(home, len(data)) else None
    except OSError as error:
        failure = usage.write_failure(error)
        if failure is None:
            raise
    if failure:
        usage.reader_failed('image', failure)
        return {'state': 'unreadable'}
    if result['state'] in ('done', 'failed'):
        spent = {name: value for name, value in (result.get('usage') or {}).items() if name in (*usage.TOKENS, 'cost_usd')} \
            if isinstance(result.get('usage'), dict) else {}
        if 'cost_usd' not in spent and (spent.get('input_tokens') or spent.get('output_tokens')):
            try:
                cost = usage.price([{'model': selected['model'], 'base_url': selected['url'], 'calls': 1, **spent}])[0]
            except Exception:
                cost = None
            if cost is not None:
                spent['cost_usd'] = cost
        usage.record('image', {'calls': 1, **spent}, selected['model'], failed=result['state'] == 'failed',
                     provider=selected['provider'], reason=result.get('reason'), cause=result.get('cause'))
    if result['state'] == 'done':
        usage.reader_done('image')
    return {**{key: value for key, value in result.items() if key in ('state', 'text', 'reason')}, **usage.credit_code(result.get('cause'))}


class Accounting:
    """Collects what Hermes's auxiliary client reports for the one vision call."""
    def __init__(self):
        self.usage = {}

    def record_auxiliary_usage(self, session_id, task, *, estimated_cost_usd=None, **amounts):
        for name in usage.TOKENS:
            self.usage[name] = self.usage.get(name, 0) + (amounts.get(name) or 0)
        if isinstance(amounts.get('model'), str):
            self.usage['model'] = amounts['model']
        if estimated_cost_usd is not None:
            self.usage['cost_usd'] = self.usage.get('cost_usd', 0.0) + float(estimated_cost_usd)


def refusal(error):
    """The provider's HTTP status in the vision tool's error, or None, and whether its account is out of credit."""
    return usage.told_refusal(error.removeprefix(TOLD))


def reason(error):
    # An account out of credit may answer again later, with any status (ADR-0485).
    if refusal(error)[1]:
        return 'rate_limited'
    lowered = error.lower()
    if any(hint in lowered for hint in ('content_policy', 'refus', 'safety')):
        return 'refused'
    return 'provider_error' if any(hint in lowered for hint in TRANSIENT) else 'bad_answer'


def cause(error):
    """The provider's exact error as one of the usage tracker's causes, such as `overloaded:529`, or None."""
    status, credit = refusal(error)
    if status or credit:
        return usage.cause('billing' if credit else None, status)
    lowered = error.lower()
    if 'timed out' in lowered or 'timeout' in lowered:
        return 'timeout'
    return 'connection' if 'connection error' in lowered else None


def read(data, hint):
    from agent.aux_accounting import set_accounting_context
    from tools.vision_tools import vision_analyze_tool
    accounting = Accounting()
    set_accounting_context(accounting, 'nocheh-image')
    with tempfile.TemporaryDirectory(prefix='image-') as work:
        path = Path(work, 'image')
        path.write_bytes(data)
        result = json.loads(asyncio.run(vision_analyze_tool(str(path), hint['prompt'])))
    spent = accounting.usage
    analysis = result.get('analysis') if isinstance(result, dict) else None
    if isinstance(result, dict) and result.get('success') and isinstance(analysis, str) and analysis.strip():
        return {'state': 'done', 'text': analysis[:TEXT_LIMIT], 'usage': spent}
    error = str(result.get('error') or '') if isinstance(result, dict) else ''
    why = reason(error)
    if not spent and why != 'rate_limited' and 'analyzing image' in error.lower() and not any(hint in error.lower() for hint in TRANSIENT):
        return {'state': 'unreadable'}
    return {'state': 'failed', 'reason': why, 'cause': cause(error), 'usage': spent}


def answer(data, hint):
    """The child's answer: a write that found no room or was refused says so; any other error fails the read."""
    try:
        return read(data, hint)
    except Exception as error:
        failure = usage.write_failure(error)
        if failure is None:
            raise
        return {'state': 'unreadable', 'write_failure': failure}


if __name__ == '__main__':
    import logging
    logging.disable(logging.CRITICAL)
    print(json.dumps(answer(sys.stdin.buffer.read(LIMIT + 1), json.loads(sys.argv[1])), ensure_ascii=False))
