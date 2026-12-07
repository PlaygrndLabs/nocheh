"""What a chat turn is doing now, as one word for each kind of tool it starts (ADR-0343): Nocheh shows it in a private
chat while the reply is written. Only the kind leaves the turn, never a tool's arguments or result, so a step carries no
message content and no tool name an attacker could shape.

A turn binds it once, before its agent is made (assistant_turn.run); Hermes's pre_tool_call hook then writes one
`{"event":"step","step":<kind>}` line each time the kind changes. Inert unless bound.
"""
import threading

# Each kind Nocheh can name in a chat. turn_process accepts no other.
STEPS=('memory','messages','web','notion','github','gmail','sheets','tasks','schedule','tools')
# Nocheh's data tools by kind; anything else the turn may run is "tools".
_KINDS={
    'memory':('memory','session_search','mcp__nocheh__memory_search','mcp__nocheh__memory_recall'),
    'messages':('mcp__nocheh__archive_search','mcp__nocheh__archive_read','mcp__nocheh__archive_page','mcp__nocheh__owner_read',
                'mcp__nocheh__ask_member_chat','mcp__nocheh__knowledge_inspect','mcp__nocheh__knowledge_status'),
    'web':('mcp__nocheh__browser',),
    'notion':('mcp__nocheh__notion',),
    'github':('mcp__nocheh__github',),
    'gmail':('mcp__nocheh__gmail',),
    'sheets':('mcp__nocheh__sheets',),
    'tasks':('mcp__nocheh__tasks',),
    'schedule':('cronjob_manage','mcp__nocheh__my_time_zone'),
}
KIND={tool:kind for kind,tools in _KINDS.items() for tool in tools}
_LOCK=threading.Lock()
_EMIT=None
_LAST=None


def kind(tool_name):
    """The step a tool is part of; "tools" for any other."""
    return KIND.get(tool_name,'tools') if isinstance(tool_name,str) else 'tools'


def bind(emit):
    """Report this process's chat turn steps through `emit`; once, before its agent is made."""
    global _EMIT,_LAST
    if not callable(emit):raise ValueError('invalid_turn_steps')
    with _LOCK:
        if _EMIT is not None:raise ValueError('invalid_turn_steps')
        _EMIT,_LAST=emit,None


def tool_call(tool_name='',**_):
    """pre_tool_call: a new kind of step. Never blocks the tool, and a lost line is cosmetic."""
    if _EMIT is None:return None
    global _LAST
    try:
        with _LOCK:
            step=kind(tool_name)
            if step==_LAST:return None
            _LAST=step
        _EMIT({'event':'step','step':step})
    except Exception:pass
    return None
