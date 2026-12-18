"""Auto update's question about one message (ADR-0395), through the native subscription client, with no tools."""
import json
from .subscription import _call_subscription
from .prompts import text

# The answer as a schema, for providers that hold a model to one. Every field is always present and plain, and `set`
# names the fields a change sets, so no field needs to be null.
ANSWER_FORMAT = {"type": "json_schema", "json_schema": {"name": "task_changes", "strict": True, "schema": {
    "type": "object", "properties": {"changes": {"type": "array", "items": {
        "type": "object", "properties": {
            "task": {"type": "string"}, "set": {"type": "array", "items": {"type": "string"}},
            "title": {"type": "string"}, "stage": {"type": "string"}, "priority": {"type": "integer"},
            "waits_on": {"type": "array", "items": {"type": "string"}},
            "blocked_by": {"type": "array", "items": {"type": "string"}}, "due": {"type": "string"},
            "sure": {"type": "boolean"}, "why": {"type": "string"}},
        "required": ["task", "set", "title", "stage", "priority", "waits_on", "blocked_by", "due", "sure", "why"],
        "additionalProperties": False}}},
    "required": ["changes"], "additionalProperties": False}}}
LIMIT = 60000


def answer_format(base_url):
    """The schema on Anthropic, as the secret check asks for its own; other providers keep the prompt's contract alone."""
    from urllib.parse import urlsplit
    return ANSWER_FORMAT if urlsplit(base_url or '').hostname == 'api.anthropic.com' else None


def read_tasks(credentials, model, body):
    """Ask what one group message changes in its project's tasks. Nocheh checks the answer and writes the changes;
    this only asks, and counts the call under its own usage part."""
    from .request_boundary import install
    from .compatibility_patch import install as native_gate
    from .usage import record, response_usage
    import httpx
    if not getattr(httpx.Client._send_single_request, '_nocheh_boundary', False):
        install();native_gate()
    question = body.get('question')
    if not isinstance(question, dict) or len(json.dumps(question)) > LIMIT:
        raise ValueError('invalid_task_read_input')
    from .archive_tools import ARCHIVE_CREDENTIAL
    binding = ARCHIVE_CREDENTIAL.set(body.get('archive_credential'))
    base_url = getattr(credentials, 'base_url', '')
    response, failed = None, True
    try:
        response = _call_subscription(credentials, model, [
            {'role': 'system', 'content': text(body.get('prompts'), 'tasks.auto_update')},
            {'role': 'user', 'content': json.dumps(question, ensure_ascii=False)}], answer_format(base_url))
        result = json.loads(response.choices[0].message.content)
        if not isinstance(result, dict) or set(result) != {'changes'} or not isinstance(result['changes'], list):
            raise ValueError('task_read_contract_rejected')
        failed = False
        return {'changes': result['changes']}
    finally:
        ARCHIVE_CREDENTIAL.reset(binding)
        # Nocheh's usage tracker: the provider's reported tokens, priced by Hermes. It never fails the read.
        record('task_updates', response_usage(response, model, base_url) if response is not None else {'calls': 1}, model, failed,
               reason=None if not failed else 'bad_answer' if response is not None else 'provider_error')
