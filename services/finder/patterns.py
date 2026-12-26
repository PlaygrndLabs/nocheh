"""The finder's fixed rules (ADR-0516): key formats providers publish, and a secret value written after its label.

Labels are English, Persian and Persian typed in Latin letters ("ramz"). A label takes the first word after it, within
WINDOW characters, that looks like a value and not a plain word: a 4 to 8 digit code, or a word with letters and digits,
or a word of 8 or more with a symbol. "code" and "pin" alone take digits only, since "code" is also an ordinary word.
Nocheh's own ids and UUIDs are never a finding: they name rows, not access."""
import re

DIGITS = '0-9۰-۹٠-٩'
WINDOW = 60
PROVIDER = tuple(re.compile(rule) for rule in (
    r'\bsk-(?:proj-|ant-(?:api|admin)\d\d-)?[A-Za-z0-9_-]{20,}',
    r'\bAKIA[A-Z0-9]{16}\b',
    # A cloud secret key: 40 characters of base64 with every kind in it, standing alone.
    r'(?<![A-Za-z0-9/+])(?=[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+]))(?=[^ ]*[A-Z])(?=[^ ]*[a-z])(?=[^ ]*[0-9])(?=[^ ]*[/+])[A-Za-z0-9/+]{40}',
    r'\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{36,})',
    r'\bxox[abprs]-[A-Za-z0-9-]{10,}',
    r'\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}',
    r'\bAIza[0-9A-Za-z_-]{30,}',
    # A chat bot's token: its number, a colon, then the key.
    r'\b\d{8,10}:AA[A-Za-z0-9_-]{30,}',
    r'\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{10,}',
    r'\bhf_[A-Za-z0-9]{30,}',
    r'-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+?-----END [A-Z ]*PRIVATE KEY-----',
))
# The value part only: the password in a link, and the key after an access header.
VALUES = tuple(re.compile(rule) for rule in (
    r'\b[a-z][a-z0-9+.-]*://[^\s:/@]+:(?P<v>[^\s@/]+)@',
    r'(?i)\b(?:x-api-key|api-key|authorization)\s*:\s*(?:bearer\s+|basic\s+|token\s+)?(?P<v>[^\s\'"]{8,})',
    r'(?i)(?:recovery|seed|mnemonic)\s+phrase\s*[:=-]?\s*(?P<v>(?:[a-z]+\s+){11,23}[a-z]+)',
))
LABELS = ('password|passwd|passcode|pass|pwd|api[_ -]?key|secret|token|access[_ -]?code|verification code|'
          'one[- ]time code|otp|pin|code|ramz|'
          'رمز(?:\\s*عبور|\\s*دوم|\\s*اول)?|پسورد|گذرواژه|کلمه\\s*عبور|کد\\s*(?:تایید|تأیید|ورود|یکبار\\s*مصرف|امنیتی)|'
          'کد|توکن|کلید(?:\\s*api|\\s*ای\\s*پی\\s*آی)?|سکرت')
LABEL = re.compile(r'(?i)(?<![\w])(?:' + LABELS + r')(?![\w])')
DIGITS_ONLY = ('code', 'pin', 'کد')
WORD = re.compile(r'[^\s،,;"\'<>()\[\]{}]+')
CODE = re.compile(f'[{DIGITS}]{{4,8}}')
NOT_SECRET = re.compile(r'(?i)[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')


def ours(value):
    """Whether value is an id of Nocheh's own or a UUID, with at most a short word beside it such as "id": the model
    may take one for a key."""
    rest = NOT_SECRET.sub('', value)
    return rest != value and not re.search(r'\w{4,}', rest)


def value(word, label):
    """The part of word that looks like a secret value after label, or None."""
    word = word.lstrip('=:-').rstrip('.:!?؟')
    if not 4 <= len(word) <= 256 or ours(word):
        return None
    if CODE.fullmatch(word):
        return word
    if label.lower() in DIGITS_ONLY:
        return None
    letters = re.search(r'[^\W\d_]', word)
    if letters and re.search(f'[{DIGITS}]', word):
        return word
    if letters and len(word) >= 8 and re.search(r'[!@#$%^&*_\-]', word):
        return word
    return None


def spans(text):
    """Where text holds a secret, as (start, end) pairs, in no order; pairs may overlap."""
    found = [match.span() for rule in PROVIDER for match in rule.finditer(text)]
    found += [match.span('v') for rule in VALUES for match in rule.finditer(text)]
    for label in LABEL.finditer(text):
        for word in WORD.finditer(text, label.end()):
            if word.start() > label.end() + WINDOW:
                break
            if (secret := value(word.group(), label.group())):
                start = word.start() + word.group().index(secret)
                found.append((start, start + len(secret)))
                break
    return found
