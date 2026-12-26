"""A short summary of a file, written once from the text read from it when the file is saved (ADR-0425).

It is asked of the secret check's own provider and model, which already reads every file's text to check it, so like
that check it sends the text as it is. Nocheh puts the summary at the top of the file's text, where the secret check
checks it before any other model or person reads it, archive search finds it, and the agent reads it first. Nocheh keeps
the file without a summary when this fails.

Once the local finder takes the secret check's place (NOCHEH_FINDER=on, ADR-0517), no outside model reads a secret to
check it, so neither does this one: the finder reads the parts first and each secret it finds goes as ***. A finder that
cannot answer means no summary."""
import json

from .prompts import text as prompt_text
from .subscription import _call_subscription

# The summary is written from at most this many characters of the file's text: the whole text, or a long file's start,
# middle and end, in at most this many parts.
SHOWN = 20000
PARTS = 3
# A summary is kept to this many characters; it asks for two or three sentences.
KEPT = 600


def summarize(credentials, model, body):
    """Two or three sentences on what one file is, from its read text, counted under its own usage part."""
    from .request_boundary import trusted_detector
    from .usage import error_cause, error_reason, record, response_usage
    parts, name, characters = _parts(body.get('parts')), body.get('name', ''), body.get('characters')
    if parts is None or not isinstance(name, str) or len(name) > 1000 or type(characters) is not int \
            or characters < parts[-1]['from'] + len(parts[-1]['text']):
        raise ValueError('invalid_file_summary_input')
    response, failed, reason, cause = None, True, None, None
    try:
        parts = hidden(parts)
        with trusted_detector(credentials.base_url):
            response = _call_subscription(credentials, model, [
                {'role': 'system', 'content': prompt_text(body.get('prompts'), 'files.summarize')},
                {'role': 'user', 'content': json.dumps({'name': name, 'characters': characters, 'parts': parts}, ensure_ascii=False)}])
        summary = ' '.join(str(response.choices[0].message.content or '').split())
        if not summary:
            reason = 'bad_answer'
            raise ValueError('empty_file_summary')
        failed = False
        return {'summary': summary if len(summary) <= KEPT else summary[:KEPT - 1].rstrip() + '…'}
    except Exception as error:
        if reason is None:
            reason, cause = error_reason(error), error_cause(error)
        raise
    finally:
        # Nocheh's usage tracker: the provider's reported tokens, priced by Hermes. It never fails the summary.
        record('file_summaries', response_usage(response, model, credentials.base_url) if response is not None else {'calls': 1},
               model, failed, reason=reason, cause=cause)


def _parts(parts):
    """The parts as Nocheh sends them, each with the character it starts at, in order and apart, or None."""
    if not isinstance(parts, list) or not 1 <= len(parts) <= PARTS:
        return None
    kept, after = [], 0
    for part in parts:
        if not isinstance(part, dict) or set(part) != {'from', 'text'}:
            return None
        start, text = part['from'], part['text']
        if type(start) is not int or start < after or (not kept and start != 0) or not isinstance(text, str) or not text.strip():
            return None
        kept.append({'from': start, 'text': text})
        after = start + len(text)
    return kept if sum(len(part['text']) for part in kept) <= SHOWN else None


def hidden(parts):
    """The parts with each secret the local finder finds written as ***, once the finder is the secret check; as they are
    before that, when the secret check's model reads them whole anyway."""
    from .finder_client import find, mode
    if mode() != 'on':
        return parts
    found, _ = find([part['text'] for part in parts])
    return [{'from': part['from'], 'text': masked(part['text'], spans)} for part, spans in zip(parts, found)]


def masked(text, spans):
    """text with every span, merged where they meet, written as ***."""
    merged = []
    for start, end in sorted((int(start), int(end)) for start, end in spans):
        if merged and start <= merged[-1][1]: merged[-1][1] = max(merged[-1][1], end)
        else: merged.append([start, end])
    for start, end in reversed(merged): text = text[:start] + '***' + text[end:]
    return text
