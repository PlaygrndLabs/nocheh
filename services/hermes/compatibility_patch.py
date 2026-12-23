"""Small pinned-Hermes gate: unsupported transports cannot bypass HTTPX guarding."""
from functools import wraps
from .request_boundary import GuardUnavailable

SUPPORTED_API_MODES={'codex_responses','chat_completions','anthropic_messages'}


def check_route(agent):
    if getattr(agent,'api_mode',None) not in SUPPORTED_API_MODES or getattr(agent,'provider',None)=='moa':
        raise GuardUnavailable('unsupported_model_transport')


def install():
    from agent import chat_completion_helpers as calls
    from agent import auxiliary_client as aux
    from agent.transports.codex_app_server_session import CodexAppServerSession
    originals=[]
    for name in ('direct_api_call','interruptible_api_call','interruptible_streaming_api_call'):
        original=getattr(calls,name)
        def wrap(fn):
            @wraps(fn)
            def call(agent,*args,**kwargs):
                check_route(agent)
                return fn(agent,*args,**kwargs)
            return call
        originals.append((calls,name,original));setattr(calls,name,wrap(original))
    original_resolve=aux.resolve_provider_client
    @wraps(original_resolve)
    def resolve(provider,*args,**kwargs):
        normalized=aux._normalize_aux_provider(provider)
        if normalized in ('bedrock','moa') or (kwargs.get('api_mode') is not None and kwargs['api_mode'] not in SUPPORTED_API_MODES):
            raise GuardUnavailable('unsupported_auxiliary_transport')
        return original_resolve(provider,*args,**kwargs)
    originals.append((aux,'resolve_provider_client',original_resolve));aux.resolve_provider_client=resolve
    def deny(*args,**kwargs):
        raise GuardUnavailable('unsupported_model_transport')
    # The app-server subprocess and Bedrock do not use the inspected HTTPX seam.
    # Refuse them before startup instead of pretending a general hook covers them.
    originals.append((CodexAppServerSession,'__init__',CodexAppServerSession.__init__))
    CodexAppServerSession.__init__=deny
    originals.append((aux._BedrockCompletionsAdapter,'create',aux._BedrockCompletionsAdapter.create))
    aux._BedrockCompletionsAdapter.create=deny
    # At the step limit Hermes asks for a summary without tools, but on Anthropic's Messages
    # API it keeps the turn's tool calls, which Anthropic refuses. Build that request like
    # every other call of the turn, as Hermes does on the chat route.
    def anthropic_summary(agent,api_messages,api_request_id):
        request=agent._build_api_kwargs(api_messages)
        def attempt(retry_count):
            response=calls._managed_summary_call(agent,api_request_id,request,agent._interruptible_api_call,retry_count=retry_count)
            return calls._summary_text(agent,response,strip_tool_prefix=agent._is_anthropic_oauth)
        return attempt
    originals.append((calls,'_SUMMARY_ATTEMPT_BUILDERS',calls._SUMMARY_ATTEMPT_BUILDERS))
    calls._SUMMARY_ATTEMPT_BUILDERS={**calls._SUMMARY_ATTEMPT_BUILDERS,'anthropic_messages':anthropic_summary}
    # Hermes reads only the text of a closing answer. The turn's tools go with the request, so the model can still ask for
    # one, and the words beside it announce a step that never comes; and one the provider refused part-way is no answer.
    original_text=calls._summary_text
    @wraps(original_text)
    def summary_text(agent,response,**kwargs):
        text=original_text(agent,response,**kwargs)
        answer=agent._get_transport().normalize_response(response,**kwargs) if text else None
        return '' if answer and (answer.tool_calls or answer.finish_reason=='content_filter') else text
    originals.append((calls,'_summary_text',original_text));calls._summary_text=summary_text
    def restore():
        for target,name,original in reversed(originals):setattr(target,name,original)
    return restore
