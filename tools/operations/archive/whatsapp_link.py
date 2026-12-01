"""Settings › WhatsApp › Linked phone: the link's state, a pairing code for the spare phone, and Unlink.

Each asks the running nocheh-whatsapp through its own pairing command (src/whatsapp/pair.ts), with `compose exec`, so
it works from the dashboard container and from the host alike and the door publishes no port. Only fixed codes, the
door's own account and the pairing code come back: never the door's output as it was, which the dashboard would show."""
import json
import re
import subprocess

from tools.operations.installation.configuration import compose, load

# The door waits up to 60 s for WhatsApp to give a pairing code (pair.ts); compose exec adds its own start.
TIMEOUT = 90
OUTPUT_LIMIT = 64 * 1024
PHONE = re.compile(r'[1-9]\d{6,14}')
STATES = ('disabled', 'unlinked', 'pairing', 'starting', 'connected', 'recovering', 'paused', 'logged_out', 'failed')
CODE = re.compile(r'[a-z][a-z0-9_]{0,63}')
# WhatsApp's pairing code: eight letters and digits, shown to the owner to type on the phone.
PAIRING = re.compile(r'[A-Z0-9]{8}')
ACCOUNT = re.compile(r'pn:[1-9]\d{4,19}')
TIME = re.compile(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)')


def phone_digits(value):
    """The spare phone's number as WhatsApp's pairing wants it: digits with the country code. The owner may type it
    with +, spaces, dashes or brackets; anything else is refused."""
    if not isinstance(value, str) or len(value) > 40: raise ValueError('whatsapp_phone_invalid')
    digits = re.sub(r'[\s().\-]', '', value.strip())
    digits = digits[1:] if digits.startswith('+') else digits[2:] if digits.startswith('00') else digits
    if not PHONE.fullmatch(digits): raise ValueError('whatsapp_phone_invalid')
    return digits


def _run(state, arguments):
    """The door's one JSON line for `pair.js <arguments>`. The door's own refusals come back as {'error': code}; a door
    that cannot be asked raises whatsapp_door_unavailable."""
    command, env = compose(state)
    try:
        result = subprocess.run(command + ['exec', '-T', 'nocheh-whatsapp', 'node', 'dist/src/whatsapp/pair.js', *arguments],
                                env=env, capture_output=True, text=True, timeout=TIMEOUT, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise ValueError('whatsapp_door_unavailable') from None
    output = result.stdout or ''
    if len(output) > OUTPUT_LIMIT: raise ValueError('whatsapp_door_unavailable')
    lines = [line for line in output.splitlines() if line.strip()]
    try: answer = json.loads(lines[-1]) if lines else None
    except ValueError: answer = None
    # A stopped container answers on stderr with no line at all.
    if not isinstance(answer, dict): raise ValueError('whatsapp_door_unavailable')
    return answer


def _code(value):
    return value if isinstance(value, str) and CODE.fullmatch(value) else None


def _time(value):
    return value if isinstance(value, str) and TIME.fullmatch(value) else None


def _refused(answer):
    """The door's refusal as a code the dashboard can name; anything unknown becomes one fixed code."""
    raise ValueError(_code(answer.get('error')) or 'whatsapp_link_failed')


def _pairing(value):
    if not isinstance(value, dict): return None
    code, expires = value.get('code'), _time(value.get('expires_at'))
    # WhatsApp may give the code with a dash between its halves; the owner types it without.
    code = code.replace('-', '').upper() if isinstance(code, str) else ''
    return {'code': code, 'expires_at': expires} if PAIRING.fullmatch(code) and expires else None


def status(state, run=_run):
    """Where the link is. While WhatsApp is off in the saved settings, the door is not asked."""
    if load(state).get('WHATSAPP_ENABLED') != 'true':
        return {'state': 'disabled', 'error_code': None, 'account': None, 'account_name': None, 'pairing': None, 'retry_at': None}
    answer = run(state, ['status'])
    if 'error' in answer: _refused(answer)
    state_value = answer.get('state')
    if state_value not in STATES: raise ValueError('whatsapp_link_failed')
    account = answer.get('account')
    name = answer.get('account_name')
    return {'state': state_value, 'error_code': _code(answer.get('error_code')),
            'account': account if isinstance(account, str) and ACCOUNT.fullmatch(account) else None,
            # The linked account's own profile name, as WhatsApp shows it; one line, bounded.
            'account_name': ' '.join(name.split())[:100] or None if isinstance(name, str) else None,
            'pairing': _pairing(answer.get('pairing')) if state_value == 'pairing' else None,
            'retry_at': _time(answer.get('retry_at'))}


def pair(state, phone, run=_run):
    """Starts linking the spare phone by its number: a code to type on that phone, under Linked devices."""
    digits = phone_digits(phone)
    values = load(state)
    if values.get('WHATSAPP_ENABLED') != 'true': raise ValueError('whatsapp_off')
    # Linked to the owner's own number, Nocheh would speak as the owner, and never see the owner's messages.
    if values.get('WHATSAPP_OWNER_ID') == 'pn:' + digits: raise ValueError('whatsapp_phone_is_owner')
    answer = run(state, ['pair', digits])
    if 'error' in answer: _refused(answer)
    pairing = _pairing(answer)
    if answer.get('state') != 'pairing' or not pairing: raise ValueError('whatsapp_link_failed')
    return {'state': 'pairing', **pairing}


def unlink(state, run=_run):
    """Ends the link and wipes its keys. With WhatsApp off the door holds no connection, but its keys are still wiped."""
    answer = run(state, ['unlink'])
    if 'error' in answer: _refused(answer)
    state_value = answer.get('state')
    if state_value not in STATES: raise ValueError('whatsapp_link_failed')
    return {'state': state_value}
