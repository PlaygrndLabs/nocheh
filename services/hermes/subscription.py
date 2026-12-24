"""Resolve the reasoning transport of each part: the provider chosen in Settings › Models."""

from dataclasses import dataclass, field
import os
import threading
import time

# The security broker relays every isolated model call to the configured reply provider.
BROKER_URL = "http://nocheh-security:8786/v1"
# The broker's route to Anthropic's own Messages API, the only Anthropic API with prompt
# caching. Hermes appends /v1/messages to it.
BROKER_ANTHROPIC_URL = "http://nocheh-security:8786/anthropic"
# Anthropic's address in Settings › Models; replies there use its Messages API.
ANTHROPIC_URL = "https://api.anthropic.com/v1"
# Installation rehearsals serve models from this local fixture; nothing else may use http.
FIXTURE_URL = "http://model-fixture:8317/v1"
# Wait before the secret check's one retry after a provider server error.
RETRY_SECONDS = 2
# Provider clients by address and key, shared by every check in this process.
CLIENTS = {}
CLIENTS_LOCK = threading.Lock()
# Nocheh joins the texts of one secret check with one of these separators.
FRAGMENT = '\n<NOCHEH_FRAGMENT>\n'
FIELD = '\n⟪NOCHEH_FIELD_BOUNDARY⟫\n'
# The secret check's answer as a schema. Anthropic's OpenAI-compatible endpoint accepts only a
# strict json_schema, and holds the model to it; other providers keep the prompt's contract alone.
LITERALS_FORMAT = {"type": "json_schema", "json_schema": {"name": "literals", "strict": True, "schema": {
    "type": "object", "properties": {"literals": {"type": "array", "items": {"type": "string"}}},
    "required": ["literals"], "additionalProperties": False}}}


class DetectorContractError(ValueError):
    """A detector reply outside the contract. `shape` describes the reply without its content."""

    def __init__(self, kind, shape=None):
        super().__init__(kind)
        self.shape = shape or {}


def reply_shape(content, finish_reason=None):
    """Lengths and flags only: what a rejected detector reply looked like, never what it said."""
    if not isinstance(content, str):
        return {'type': type(content).__name__, 'finish_reason': finish_reason}
    stripped = content.strip()
    start, end = stripped.find('{'), stripped.rfind('}')
    return {'length': len(content), 'fence': '```' in content, 'object': start >= 0 and end > start,
            'prose_before': start > 0 if start >= 0 else bool(stripped),
            'prose_after': 0 <= end < len(stripped) - 1, 'finish_reason': finish_reason}


def embedded(content, name):
    """The single distinct {name: ...} object inside prose or a fence. No object, or two different ones, is not an answer."""
    import json
    decoder, found = json.JSONDecoder(), []
    for index, char in enumerate(content):
        if char != '{':
            continue
        try:
            value, _ = decoder.raw_decode(content, index)
        except ValueError:
            continue
        if isinstance(value, dict) and set(value) == {name} and value not in found:
            found.append(value)
    return found[0] if len(found) == 1 else None


def detector_reply(content, text, finish_reason=None):
    """The literals of a detector reply, or a contract error. Some models wrap the JSON
    in a Markdown code fence or a sentence; the one {"literals": [...]} object inside is used.
    A provider safety filter that declined the request is its own error, not a format one."""
    import json
    if finish_reason == 'content_filter':
        raise DetectorContractError('detector_refused', reply_shape(content, finish_reason))
    try:
        parsed = json.loads(content)
    except (ValueError, TypeError):
        parsed = embedded(content, 'literals') if isinstance(content, str) else None
        if parsed is None:
            raise DetectorContractError('detector_json_rejected', reply_shape(content, finish_reason)) from None
    if not isinstance(parsed, dict) or set(parsed) != {"literals"}:
        raise DetectorContractError('detector_shape_rejected', reply_shape(content, finish_reason))
    candidates = parsed["literals"]
    if not isinstance(candidates, list) or any(
        not isinstance(value, str) or not value or value not in text for value in candidates
    ):
        raise DetectorContractError('detector_literal_rejected', reply_shape(content, finish_reason))
    return candidates


class ProviderNotConfigured(RuntimeError):
    """The part has no provider; it is chosen in Settings › Models."""

    def __init__(self):
        super().__init__("provider_not_configured")


@dataclass(frozen=True)
class SubscriptionCredentials:
    access_token: str = field(repr=False)
    base_url: str = BROKER_URL
    provider: str = "openai"
    api_mode: str = "chat_completions"

    def __post_init__(self):
        allowed = {BROKER_URL} | configured_urls()
        # Anthropic's Messages API is reached only through the broker, which sends it to Anthropic.
        native = (self.provider, self.api_mode) == ("anthropic", "anthropic_messages") and self.base_url == BROKER_ANTHROPIC_URL
        if (not isinstance(self.access_token, str) or not self.access_token.strip()
                or not (native or (self.base_url.rstrip("/") in allowed
                                   and (self.provider, self.api_mode) == ("openai", "chat_completions")))):
            raise ValueError("A configured reasoning transport is required")

    def runtime(self):
        return {"api_key": self.access_token, "base_url": self.base_url,
                "provider": self.provider, "api_mode": self.api_mode}


# Settings › Models gives replies and the secret check each an OpenAI-compatible
# HTTPS provider and its key.
PARTS = {"reply": "NOCHEH_REPLY_ROUTE", "guard": "NOCHEH_GUARD_ROUTE"}


def fixture_enabled() -> bool:
    return os.environ.get("NOCHEH_INSTALLATION_FIXTURE") == "1"


def configured_urls():
    """Provider addresses the owner chose: HTTPS only, or the rehearsal fixture inside a fixture."""
    urls = set()
    for prefix in PARTS.values():
        url = os.environ.get(prefix + "_URL", "").rstrip("/")
        if (url.startswith("https://") and "@" not in url.split("/")[2]) or (url == FIXTURE_URL and fixture_enabled()):
            urls.add(url)
    return urls


def part_model(part: str) -> str:
    """The model of a part; replies use NOCHEH_MODEL, which Compose sets to the reply model."""
    fallback = os.environ.get("NOCHEH_MODEL", "claude-sonnet-5-5")
    return (os.environ.get(PARTS[part] + "_MODEL") or fallback) if part == "guard" else fallback


def resolve_credentials(part: str = "reply") -> SubscriptionCredentials:
    """The part's provider and key; ProviderNotConfigured until one is chosen."""
    if part not in PARTS:
        raise ValueError("unknown_model_part")
    url = os.environ.get(PARTS[part] + "_URL", "").strip().rstrip("/")
    if not url:
        raise ProviderNotConfigured()
    key = os.environ.get(PARTS[part] + "_KEY", "").strip()
    if not key or url not in configured_urls():
        raise ValueError("Configured provider credential is unavailable")
    return SubscriptionCredentials(key, url, "openai", "chat_completions")


def detector_format(base_url: str):
    """The answer format a secret check asks for: the literals schema on Anthropic, else none."""
    from urllib.parse import urlsplit
    return LITERALS_FORMAT if urlsplit(base_url).hostname == "api.anthropic.com" else None


def _client(credentials):
    """The provider client for one address and key, kept for the life of the process. Checks reuse
    its open connections: a new HTTPS connection for every check costs a handshake each time, and on
    a shaky network each new connection is one more chance to fail."""
    import httpx
    from openai import OpenAI

    key = (credentials.base_url, credentials.access_token)
    with CLIENTS_LOCK:
        client = CLIENTS.get(key)
        if client is None:
            if len(CLIENTS) >= 8:
                # Settings changes restart the process, so only tests get here; a call still
                # running on a dropped client finishes on it.
                CLIENTS.clear()
            client = CLIENTS[key] = OpenAI(
                api_key=credentials.access_token, base_url=credentials.base_url,
                http_client=httpx.Client(trust_env=False), timeout=90, max_retries=0,
            )
        return client


def _call_subscription(credentials: SubscriptionCredentials, model: str, messages: list, response_format=None, timeout=90):
    """Call the part's configured provider with retries disabled. No tools field: Anthropic's
    OpenAI-compatible endpoint rejects an empty tools list."""
    return _client(credentials).chat.completions.create(
        model=model, messages=messages, timeout=timeout,
        extra_body={"reasoning_effort": "low"},
        **({"response_format": response_format} if response_format else {}),
    )


def detect_literals(text: str, credentials: SubscriptionCredentials, model: str, prompts=None):
    """Return validated literal candidates, never rewritten text. A provider safety filter can
    decline a check at random and pass the same text a moment later, so a declined check is
    asked once more; a batch still declined is checked again in halves. A single text declined
    twice on its own is returned whole as a secret, so it is hidden rather than sent unchecked."""
    separator = FRAGMENT if FRAGMENT in text else FIELD
    parts = text.split(separator)
    try:
        try:
            return _detect_once(text, credentials, model, prompts)
        except DetectorContractError as error:
            if str(error) != 'detector_refused':
                raise
        return _detect_once(text, credentials, model, prompts)
    except DetectorContractError as error:
        if str(error) != 'detector_refused':
            error.shape.update(input_length=len(text), parts=len(parts))
            raise
    if len(parts) < 2:
        from services.hermes import agent_log
        from services.hermes.usage import note_hidden
        # Declined twice, so it is hidden whole.
        agent_log.line('secret_check_declined', characters=len(text))
        if text:
            note_hidden('guard', model)
        return [text] if text else []
    found = []
    for half in (parts[:len(parts) // 2], parts[len(parts) // 2:]):
        for literal in detect_literals(separator.join(half), credentials, model, prompts):
            if literal not in found:
                found.append(literal)
    return found


def _detect_once(text, credentials, model, prompts):
    from services.hermes import agent_log
    from services.hermes.prompts import text as prompt
    from services.hermes.request_boundary import trusted_detector
    from services.hermes.usage import error_cause, error_reason, record, response_usage
    # A provider waking from idle can refuse its first request with a server error or drop the
    # connection. The check changes nothing, so one quick retry spares the turn the workflow's
    # 30-second retry wait. A timed-out call is not asked again: that would double the wait.
    for attempt in (1, 2):
        response, failed, refused, reason, cause = None, True, False, None, None
        try:
            with trusted_detector(credentials.base_url):
                response = _call_subscription(credentials, model, [
                    {"role": "system", "content": prompt(prompts, "guard.secret_check")},
                    {"role": "user", "content": text},
                ], detector_format(credentials.base_url))
            choice = response.choices[0]
            candidates = detector_reply(choice.message.content, text, getattr(choice, 'finish_reason', None))
            failed = False
            return candidates
        except Exception as error:
            refused = isinstance(error, DetectorContractError) and str(error) == 'detector_refused'
            reason = 'bad_answer' if isinstance(error, DetectorContractError) else error_reason(error)
            cause = None if isinstance(error, DetectorContractError) else error_cause(error)
            status = getattr(error, "status_code", None)
            dropped = type(error).__name__ == "APIConnectionError"
            again = attempt == 1 and (dropped or isinstance(status, int) and status >= 500)
            # Usage keeps only the day's count, so each failed call also leaves a line: when (the log's own time) and
            # why, never the text.
            agent_log.line('secret_check_failed', attempt=attempt, reason=reason, cause=cause, refused=refused, again=again)
            if not again:
                raise
        finally:
            # Nocheh's usage tracker: the provider's reported tokens, priced by Hermes.
            record('guard', response_usage(response, model, credentials.base_url) if response is not None else {'calls': 1},
                   model, failed, refused=refused, reason=reason, cause=cause)
        time.sleep(RETRY_SECONDS)
