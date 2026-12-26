"""Saved secrets in an approved action (ADR-0519): their values go in as it runs, and come out again in what it gives back.

Nocheh's start answer names each placeholder the action uses and its value, only for an action the owner approved. The
values replace the placeholders in the action's input; in its result each value, and each common way of writing it
(base64, URL quoting, hex), becomes its placeholder again before anything is kept or a model reads it."""
import base64
import binascii
import urllib.parse

# Shorter values are hidden only as written: their encodings are too short to be told from ordinary text.
ENCODED_MIN = 6


def _walk(value, change, depth=0):
    if depth > 60:
        return value
    if isinstance(value, str):
        return change(value)
    if isinstance(value, list):
        return [_walk(item, change, depth + 1) for item in value]
    if isinstance(value, dict):
        return {change(key) if isinstance(key, str) else key: _walk(item, change, depth + 1) for key, item in value.items()}
    return value


def put_in(value, secrets):
    """value with each placeholder of secrets replaced by its value."""
    if not secrets:
        return value

    def change(text):
        for name, secret in secrets.items():
            text = text.replace(name, secret)
        return text
    return _walk(value, change)


def spellings(secret):
    """The ways a value is often written in a command's output, longest first, the value itself included."""
    raw = secret.encode()
    found = {secret}
    if len(secret) >= ENCODED_MIN:
        for encoded in (base64.b64encode(raw), base64.urlsafe_b64encode(raw)):
            text = encoded.decode()
            found.update((text, text.rstrip('=')))
        found.update((urllib.parse.quote(secret, safe=''), urllib.parse.quote_plus(secret), binascii.hexlify(raw).decode(),
                      binascii.hexlify(raw).decode().upper()))
    return sorted(found, key=len, reverse=True)


def hide(value, secrets):
    """value with each secret of secrets, in any of its spellings, replaced by its placeholder."""
    if not secrets:
        return value
    pairs = sorted(((spelling, name) for name, secret in secrets.items() if secret for spelling in spellings(secret)),
                   key=lambda pair: len(pair[0]), reverse=True)

    def change(text):
        for spelling, name in pairs:
            text = text.replace(spelling, name)
        return text
    return _walk(value, change)
