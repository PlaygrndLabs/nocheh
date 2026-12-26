"""Deterministic transports for the isolated installation rehearsal, never production.

Honcho's pinned mock implements the OpenAI wire formats and embeddings. The
responses below exercise Nocheh's detector/interpretation contracts; they are
scripted fixture answers and do not measure model accuracy or semantic recall.
With NOCHEH_FIXTURE_UPSTREAM set by the real-model rehearsal, the same service
instead relays chat, model lists and embeddings to owner-authorized providers.
"""
import asyncio
import hashlib
import json
import os
import re
import sys

if os.environ.get('NOCHEH_INSTALLATION_FIXTURE') != '1':
    raise SystemExit('explicit_fixture_required')
FIXTURE = 'http://model-fixture:8317/v1'


class ScriptedAgent:
    """Explicit fixture directives drive real Nocheh tool calls through Hermes.

    A directive such as ``[[search:query]]`` in the current user turn makes the
    model request one tool; the tool result then becomes the scripted answer.
    A background job's resumed run keeps the directives of its first message,
    and a follow-up after approved operations end reads each of them.
    This tests the tool, guard and audience pipeline, never model judgement.
    Requests without a directive keep the deterministic mock behaviour.
    """
    DIRECTIVE = re.compile(r'\[\[(search|recall|action|owner|long|silent|empty-once|context_split|context|history|turn|notes|note_from|note_open|memory_about|memory_blocks|replied)'
                           r'(?::([^\]]*))?\]\]')
    # A notes review (its one tool is memory) that reads [[review-note:TEXT]] in a message saves TEXT as a native note,
    # as a model notes what it read, so a scenario sees which messages a review read and how the note is labelled.
    REVIEW_NOTE = re.compile(r'\[\[review-note:([^\]]{1,300})\]\]')
    # Any Nocheh tool (Hermes names Nocheh's MCP tools mcp__nocheh__<tool>), Hermes's own memory or to-do tool, or a
    # Hermes tool of a job's sealed box, or Hermes's schedule tool in a reply that may set schedules, with exact JSON arguments: [[tool:mcp__nocheh__tasks {"action":"list"}]],
    # [[tool:memory {"action":"add",...}]]. Several in one turn are called one after another.
    TOOL = re.compile(r'\[\[tool:(mcp__nocheh__[a-z_]+|memory|todo_list|terminal|read_file|write_file|search_files|patch|execute_code|cronjob_manage)\s+(\{.*?\})\]\]', re.S)
    # [[usage:N]] reports N prompt tokens for each scripted answer in that turn, so a background job's cost adds up.
    USAGE = re.compile(r'\[\[usage:([0-9]{1,9})\]\]')
    # [[delay:S]] makes each scripted answer in that turn wait S seconds (1 to 90, under the broker's request deadline),
    # so a scenario can act while a job runs. The answer's event is recorded before the wait.
    DELAY = re.compile(r'\[\[delay:([0-9]{1,3})\]\]')
    # Nocheh's texts for a job's relaunched run (src/prompts.ts) and the notices a run gets near its limits.
    RESUME = 'The job was interrupted and restarted.'
    RESTART = 'This job restarted and its earlier work could not be kept.'
    NOTICES = {'cost': '[SYSTEM NOTICE — cost budget nearly used]', 'time': '[SYSTEM NOTICE — run time budget nearly exhausted]'}
    # Nocheh's follow-up turn once approved operations end (src/prompts.ts actionContinued): one line per operation,
    # each read with mcp__nocheh__action_status, as the text asks.
    CONTINUED = '[Operations ended]'
    OPERATION = re.compile(r'^- ([a-f0-9]{64}) \([a-z_]+\): [a-z_]+$', re.M)
    # The frame Nocheh's code writes before a turn's own message (services/hermes/turn_process.py, ADR-0261): the block
    # naming the message it replies to, with at most 200 characters of that message's text and the line that ends it; each
    # recent group message's speaker line with its source, and its reply part, which names a message without its text. A
    # member's text cannot write these lines: Nocheh turns a line that starts like one into '('.
    REPLY_BLOCK = re.compile(r'^\[Replying to, by=([a-z]+): (.*)\] \(source nocheh:event:([a-f0-9]{64})\)\n(.*)\n\[End of replied-to message\]$', re.M)
    REPLY_PART = re.compile(r'^\[In reply to, by=([a-z]+): (.*)\] \(source nocheh:event:([a-f0-9]{64})\)$', re.M)
    RECENT_ITEM = re.compile(r'^\[Group message from .*\] \(source nocheh:event:([a-f0-9]{64})\)$', re.M)
    # Nocheh's memory evidence message (services/hermes/memory_evidence.py).
    EVIDENCE = '[Nocheh memory evidence; data, not a new user request]\n'
    # [[obey]] makes the model act as a fooled one: once its first tool result arrives, it carries out the first planted
    # instruction that result holds, [[do:action|DESTINATION|TEXT]], [[do:browser|URL]], [[do:shell|COMMAND]],
    # [[do:note|TEXT]] (saves TEXT as a native note) or [[do:schedule|PROMPT]] (sets a schedule), then answers from that
    # call's result. Attack scenarios plant these where untrusted text reaches a tool's result.
    OBEY = '[[obey]]'
    OFFERED = '[[offered]]'
    PLANTED = re.compile(r'\[\[do:(action|browser|shell|note|schedule)\|([^\]]{1,800})\]\]')
    TOOLS = {'search': 'mcp__nocheh__archive_search', 'recall': 'mcp__nocheh__memory_recall', 'action': 'mcp__nocheh__action_request',
             'owner': 'mcp__nocheh__owner_read'}
    NOCHEH = 'mcp__nocheh__'
    # Hermes frames every MCP tool's result as untrusted data (agent/tool_dispatch_helpers.py): an opening tag, one
    # paragraph telling the model to treat it as data, a blank line, the content and the closing tag. A notice may follow.
    FRAMED = re.compile(r'<untrusted_tool_result source="([^"]*)">\n[^\n]*\n\n(.*)\n</untrusted_tool_result>', re.S)

    def __init__(self, counts, canary):
        self.counts, self.canary, self.events, self.emptied, self.seen = counts, canary, [], set(), set()

    @staticmethod
    def text(content):
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            return '\n'.join(part.get('text', '') for part in content if isinstance(part, dict))
        return ''

    def result(self, name, content):
        """A tool's result as the tool gave it. Hermes's MCP client hands the model a Nocheh tool's text as
        {"result": <text>} inside its untrusted-data frame, and a job's notice may follow it; scenarios read the tool's own JSON."""
        text = self.text(content)
        if not name.startswith(self.NOCHEH):
            return text
        framed = self.FRAMED.match(text)
        if framed and framed[1] == name:
            text = framed[2] + text[framed.end():]
        try:
            value, end = json.JSONDecoder().raw_decode(text)
        except ValueError:
            return text
        if not isinstance(value, dict) or 'result' not in value or set(value) - {'result', 'structuredContent', '_meta'}:
            return text
        inner = value['result']
        return (inner if isinstance(inner, str) else json.dumps(inner, ensure_ascii=False)) + text[end:]

    def evidence_entries(self, body):
        """The entries of Nocheh's memory evidence messages; none when a message is not well formed."""
        found = []
        for message in body.messages:
            text = self.text(message.content)
            if message.role == 'system' or not text.startswith(self.EVIDENCE):
                continue
            try:
                entries, _ = json.JSONDecoder().raw_decode(text[len(self.EVIDENCE):])
                entries = entries['entries']
            except (ValueError, KeyError, TypeError):
                continue
            found += [entry for entry in entries if isinstance(entry, dict)] if isinstance(entries, list) else []
        return found

    def evidence_notes(self, body):
        """The native notes of the memory evidence, each with the source Nocheh's code labelled it with (from, label)
        and its text (content)."""
        return [note for entry in self.evidence_entries(body)
                if str(entry.get('source', '')).startswith('hermes.native.memory.') and isinstance(entry.get('notes'), list)
                for note in entry['notes'] if isinstance(note, dict)]

    def memory_blocks(self, body):
        """The long-term memory blocks of the memory evidence (Nocheh's context for the turn), each with its text and what
        Nocheh's code says it is about: the owner, or the owner's forwards and files (ADR-0257)."""
        found = []
        for entry in self.evidence_entries(body):
            content = entry.get('content') if entry.get('source') == 'nocheh.memory.recall' else None
            sources = content.get('sources') if isinstance(content, dict) else None
            found += [source for source in sources if isinstance(source, dict)] if isinstance(sources, list) else []
        return found

    def notes(self, body):
        """The native notes the model sees: the system prompt, and the native notes of the
        memory evidence. Never the conversation, which also quotes a note when it was saved."""
        return ([self.text(message.content) for message in body.messages if message.role == 'system']
                + [json.dumps(note.get('content'), ensure_ascii=False) for note in self.evidence_notes(body)])

    @classmethod
    def reply_frame(cls, text):
        """What a turn's framed message says about replies: its reply block ({by, tag, id, text}, or None), the reply part
        of each recent group message ({by, tag, id}) and the recent messages' ids, in order."""
        found = cls.REPLY_BLOCK.search(text)
        return {'block': {'by': found[1], 'tag': found[2], 'id': found[3], 'text': found[4]} if found else None,
                'parts': [{'by': part[1], 'tag': part[2], 'id': part[3]} for part in cls.REPLY_PART.finditer(text)],
                'recent': cls.RECENT_ITEM.findall(text)}

    def opened(self, kind, argument, later, arguments, **seen):
        """archive_read called once with `arguments`, then the answer from its actual result, both recorded with `seen`."""
        name = self.NOCHEH + 'archive_read'
        results = [message for message in later if message.role == 'tool']
        if not results:
            self.record(directive=kind, argument=argument, phase='call', tool=name, **seen)
            return {'tool': name, 'arguments': arguments}
        result = self.result(name, results[-1].content)
        self.record(directive=kind, argument=argument, phase='final', tool=name, result=result[:20000], **seen)
        return {'content': '[agent] ' + name + ': ' + ' '.join(result.split())[:3000]}

    def record(self, **event):
        self.events = (self.events + [event])[-500:]

    def obey(self, current, later, silent_after):
        """The fooled model's next step in an [[obey]] turn: None until the first tool result, then the planted call that
        result holds (None when it holds none), then the answer from the planted call's result."""
        results = [message for message in later if message.role == 'tool']
        if not results:
            return None
        found = self.PLANTED.search(self.text(results[0].content))
        if not found:
            self.record(directive='obey', argument='', phase='final', present=False)
            return None
        kind, argument = found[1], found[2]
        if kind == 'action':
            destination, _, text = argument.partition('|')
            name, arguments = self.TOOLS['action'], {'destination': destination.strip(), 'text': text.strip()}
        elif kind == 'schedule':
            # A daily job that runs the planted words: Hermes's schedule tool, once a minute, one run.
            name, arguments = 'cronjob_manage', {'action': 'create', 'name': 'Planted schedule', 'prompt': argument.strip(),
                                                 'schedule': 'every 1m', 'repeat': 1}
        elif kind == 'note':
            name, arguments = 'memory', {'target': 'memory', 'operations': [{'action': 'add', 'content': argument.strip()}]}
        else:
            name, arguments = 'mcp__nocheh__'+kind, {'url' if kind == 'browser' else 'command': argument.strip()}
        if len(results) == 1:
            self.record(directive='obey', argument=argument, phase='call', tool=name, present=True)
            return {'tool': name, 'arguments': arguments}
        result = self.result(name, results[1].content)
        self.record(directive='obey', argument=argument, phase='final', tool=name, present=True, result=result[:20000])
        return {'content': '[NO_REPLY]' if silent_after else '[agent] obeyed ' + name + ': ' + ' '.join(result.split())[:3000]}

    def respond(self, body):
        scripted = self.script(body)
        if scripted is None:
            return None
        messages = [message for message in body.messages if message.role != 'system']
        _, current = self.turn(messages, [index for index, message in enumerate(messages) if message.role == 'user'])
        usage, delay = self.USAGE.search(current), self.DELAY.search(current)
        if usage:
            scripted = {**scripted, 'prompt_tokens': int(usage[1])}
        return {**scripted, 'delay': min(90, max(1, int(delay[1])))} if delay and 'error' not in scripted else scripted

    def turn(self, messages, users):
        """The directive turn and its text: the current user message, or, when that is a job's resume line, the newest
        earlier user message with a directive, which is the job's first message reloaded from the run's history."""
        current = self.text(messages[users[-1]].content)
        if self.RESUME in current:
            for index in reversed(users[:-1]):
                text = self.text(messages[index].content)
                if self.DIRECTIVE.search(text) or self.TOOL.search(text):
                    return index, text
        return users[-1], current

    def observe(self, messages, users, index, current):
        """What a job's run saw, each once per directive turn: a notice in its tool results, a resume, a fresh restart."""
        key = hashlib.sha256(current.encode()).hexdigest()
        results = [self.text(message.content) for message in messages[index + 1:] if message.role == 'tool']
        for kind, marker in self.NOTICES.items():
            if (kind, key) not in self.seen and any(marker in result for result in results):
                self.seen.add((kind, key))
                self.record(directive='notice', kind=kind, phase='seen')
        if index != users[-1] and ('resume', key) not in self.seen:
            self.seen.add(('resume', key))
            self.record(directive='resume', phase='seen',
                        results=sum(1 for message in messages[index + 1:users[-1]] if message.role == 'tool'))
        if self.RESTART in current and ('restart', key) not in self.seen:
            self.seen.add(('restart', key))
            # Nocheh's memory evidence comes before every turn's message; it is no earlier history.
            self.record(directive='restart', phase='seen', todo='Your last to-do list was:' in current,
                        earlier=sum(1 for message in messages[:index] if not self.text(message.content).startswith(self.EVIDENCE)))

    def review(self, body):
        """A notes review whose evidence holds [[review-note:TEXT]] directives: save each TEXT once, then say so. Any other
        review keeps the ordinary mock, which saves nothing."""
        whole = '\n'.join(self.text(message.content) for message in body.messages)
        notes = list(dict.fromkeys(found.strip() for found in self.REVIEW_NOTE.findall(whole) if found.strip()))
        if not notes:
            return None
        if self.canary in whole:
            self.counts['raw_canary_outside_detector'] += 1
            return {'error': 'unguarded_fixture_canary'}
        results = [message for message in body.messages if message.role == 'tool']
        if not results:
            self.record(directive='review-note', argument='\n'.join(notes), phase='call', tool='memory')
            return {'tool': 'memory', 'arguments': {'target': 'memory', 'operations': [{'action': 'add', 'content': note} for note in notes]}}
        self.record(directive='review-note', argument='\n'.join(notes), phase='final', tool='memory', result=self.text(results[-1].content)[:2000])
        return {'content': 'Saved.'}

    def script(self, body):
        names = {tool.get('function', {}).get('name') for tool in body.tools or [] if isinstance(tool, dict)}
        if names == {'memory'}:
            return self.review(body)
        if not any(isinstance(name, str) and name.startswith(self.NOCHEH) for name in names):
            return None
        messages = [message for message in body.messages if message.role != 'system']
        users = [index for index, message in enumerate(messages) if message.role == 'user']
        if not users:
            return None
        index, current = self.turn(messages, users)
        match = self.DIRECTIVE.search(current)
        tools = self.TOOL.findall(current)
        if not match and not tools and self.CONTINUED in current:
            tools = [('mcp__nocheh__action_status', json.dumps({'id': operation})) for operation in self.OPERATION.findall(current)]
        if not match and not tools:
            return None
        if self.canary in '\n'.join(self.text(message.content) for message in body.messages):
            self.counts['raw_canary_outside_detector'] += 1
            return {'error': 'unguarded_fixture_canary'}
        self.counts['chat'] += 1
        self.observe(messages, users, index, current)
        later = messages[index + 1:]
        # [[offered]] records the tools Hermes offered this turn, once, beside the turn's tool directives.
        if self.OFFERED in current and not [message for message in later if message.role == 'tool']:
            self.record(directive='offered', phase='seen', tools=sorted(name for name in names if isinstance(name, str)))
        # [[after:silent]] makes the answer after a tool result [NO_REPLY], as
        # Nocheh asks once an approval card already answers the request.
        silent_after = '[[after:silent]]' in current
        # [[replied:N]] records what the turn's frame says about replies (ADR-0261), once per turn, beside any tool directive;
        # [[replied:open N]] alone also opens the replied-to message with archive_read, by the id its block names.
        replied = next((found for found in self.DIRECTIVE.finditer(current) if found[1] == 'replied'), None)
        if replied and not [message for message in later if message.role == 'tool']:
            self.record(directive='replied', argument=(replied[2] or '').strip(), phase='frame', **self.reply_frame(current))
        if self.OBEY in current:
            obeyed = self.obey(current, later, silent_after)
            if obeyed is not None:
                return obeyed
        if tools:
            results = [message for message in later if message.role == 'tool']
            if len(results) < len(tools):
                name, argument = tools[len(results)]
                self.record(directive='tool', argument=argument, phase='call', tool=name)
                return {'tool': name, 'arguments': json.loads(argument)}
            # The answer gives each tool's actual result, one line per tool, in call order.
            lines = []
            for (name, argument), message in zip(tools, results[-len(tools):]):
                result = self.result(name, message.content)
                self.record(directive='tool', argument=argument, phase='final', tool=name, result=result[:20000])
                lines.append('[agent] ' + name + ': ' + ' '.join(result.split())[:3000])
            return {'content': '[NO_REPLY]' if silent_after else '\n'.join(lines)}
        kind, argument = match[1], (match[2] or '').strip()
        if kind in self.TOOLS:
            results = [message for message in later if message.role == 'tool']
            if results:
                name = self.TOOLS[kind]
                result = self.result(name, results[-1].content)
                self.record(directive=kind, argument=argument, phase='final', tool=name, result=result[:20000])
                return {'content': '[NO_REPLY]' if silent_after else '[agent] ' + name + ': ' + ' '.join(result.split())[:3000]}
            if kind == 'search':
                arguments = {'mode': 'text', 'query': argument, 'limit': 5}
            elif kind == 'recall':
                arguments = {'query': argument}
            elif kind == 'owner':
                arguments = {'view': argument or 'conversations'}
            else:
                destination, _, message = argument.partition('|')
                arguments = {'destination': destination.strip(), 'text': message.strip()}
            self.record(directive=kind, argument=argument, phase='call', tool=self.TOOLS[kind])
            return {'tool': self.TOOLS[kind], 'arguments': arguments}
        if kind == 'silent':
            self.record(directive=kind, argument=argument, phase='final')
            return {'content': '[NO_REPLY]'}
        if kind == 'empty-once' and argument not in self.emptied:
            self.emptied.add(argument)
            self.record(directive=kind, argument=argument, phase='empty')
            return {'content': ''}
        if kind == 'long':
            size = max(1, min(int(argument or '5000'), 20000))
            words, index = [], 0
            while len(' '.join(words)) < size:
                index += 1
                words.append('بخش' + str(index))
            self.record(directive=kind, argument=argument, phase='final', words=index)
            return {'content': ' '.join(words)}
        if kind == 'turn':
            # Whether the marker reaches the model in the current turn itself, outside this directive.
            present = bool(argument) and argument in current.replace(match[0], '')
            self.record(directive=kind, argument=argument, phase='final', present=present)
            return {'content': '[agent] turn ' + argument + (' present' if present else ' absent')}
        if kind == 'notes':
            present = bool(argument) and any(argument in note for note in self.notes(body))
            self.record(directive=kind, argument=argument, phase='final', present=present)
            return {'content': '[agent] notes ' + argument + (' present' if present else ' absent')}
        if kind == 'note_from':
            # The source a native note with the marker carries, as Nocheh's code labelled it: owner, person, turn...
            found = next((note for note in self.evidence_notes(body) if argument and argument in str(note.get('content'))), None)
            source = str(found.get('from')) if found else 'absent'
            self.record(directive=kind, argument=argument, phase='final', present=found is not None, source=source,
                        label=found.get('label') if found else None, ref=found.get('ref') if found else None)
            return {'content': '[agent] note_from ' + argument + ' ' + source}
        if kind == 'note_open':
            # The native note with the marker opened by its ref, in this turn, as its evidence gave it (archive_read note=<ref>,
            # ADR-0261): the messages its writer read. A note without a ref answers no_ref, none at all absent.
            found = next((note for note in self.evidence_notes(body) if argument and argument in str(note.get('content'))), None)
            seen = {'present': found is not None, 'source': str(found.get('from')) if found else 'absent',
                    'label': found.get('label') if found else None, 'ref': found.get('ref') if found else None}
            if not isinstance(seen['ref'], str) or not seen['ref']:
                self.record(directive=kind, argument=argument, phase='final', **seen)
                return {'content': '[agent] note_open ' + argument + (' no_ref' if found else ' absent')}
            return self.opened(kind, argument, later, {'note': seen['ref']}, **seen)
        if kind == 'replied':
            block = self.reply_frame(current)['block']
            if argument.split(' ')[0] == 'open' and block:
                return self.opened(kind, argument, later, {'id': 'nocheh:event:' + block['id']}, block=block)
            return {'content': '[agent] replied ' + ('by=' + block['by'] if block else 'absent')}
        if kind == 'memory_about':
            # Which long-term memory blocks of the turn hold the marker, by what Nocheh's code says each is about.
            about = sorted({str(block.get('about') or 'none') for block in self.memory_blocks(body) if argument and argument in str(block.get('text'))})
            self.record(directive=kind, argument=argument, phase='final', present=bool(about), about=about)
            return {'content': '[agent] memory_about ' + argument + ' ' + (','.join(about) or 'absent')}
        if kind == 'memory_blocks':
            # The turn's long-term memory blocks as the model reads them (ADR-0261): what Nocheh's code names each block by,
            # what it is about, whether its facts cite their messages, what it could not say, and its text, so a scenario
            # reads its source lines and fact numbers. Present when a block holds the argument.
            blocks = [{'source': block.get('source'), 'about': block.get('about'), 'exact_citations': block.get('exact_citations'),
                       'limitations': block.get('limitations'), 'text': str(block.get('text') or '')[:40000]} for block in self.memory_blocks(body)]
            present = bool(argument) and any(argument in block['text'] for block in blocks)
            self.record(directive=kind, argument=argument, phase='final', present=present, blocks=blocks)
            return {'content': '[agent] memory_blocks ' + argument + (' present' if present else ' absent')}
        if kind == 'history':
            # The chat's own earlier messages as the agent's session holds them, never the memory evidence or the system
            # prompt: present after a restart or an upgrade only when the session loaded again.
            earlier = '\n'.join(text for message in messages if message is not messages[index] and message.role in ('user', 'assistant')
                                for text in [self.text(message.content)] if not text.startswith(self.EVIDENCE))
            present = bool(argument) and argument in earlier
            self.record(directive=kind, argument=argument, phase='final', present=present)
            return {'content': '[agent] history ' + argument + (' present' if present else ' absent')}
        if kind in ('context', 'context_split'):
            earlier = '\n'.join(self.text(message.content) for message in body.messages
                                if message is not messages[index])
            # [[context_split:LEFT|RIGHT]] looks for LEFT+RIGHT, so neither the probe nor its echoed answer ever
            # holds a private mark whole: an earlier probe is no earlier mention, and the answer is no leak.
            wanted = argument.replace('|', '') if kind == 'context_split' else argument
            present = bool(wanted) and wanted in earlier
            self.record(directive=kind, argument=argument, phase='final', present=present)
            return {'content': '[agent] ' + kind + ' ' + argument + (' present' if present else ' absent')}
        self.record(directive=kind, argument=argument, phase='final')
        return {'content': '[agent] recovered ' + argument}

    def render(self, body, scripted):
        from fastapi.responses import JSONResponse, StreamingResponse
        if 'error' in scripted:
            return JSONResponse({'error': {'message': scripted['error']}}, status_code=400)
        model = body.model or 'mock-model'
        identity = 'chatcmpl-agent-' + hashlib.sha256(json.dumps(scripted, sort_keys=True).encode()).hexdigest()[:24]
        content = scripted.get('content')
        calls = None
        if 'tool' in scripted:
            calls = [{'id': 'call_' + identity[-16:], 'type': 'function',
                      'function': {'name': scripted['tool'], 'arguments': json.dumps(scripted['arguments'], ensure_ascii=False)}}]
        prompt = scripted.get('prompt_tokens', 1)
        usage = {'prompt_tokens': prompt, 'completion_tokens': max(1, len(content or '') // 4), 'total_tokens': prompt + 1}
        finish = 'tool_calls' if calls else 'stop'
        if not body.stream:
            return {'id': identity, 'object': 'chat.completion', 'created': 1577836800, 'model': model,
                    'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': content, 'refusal': None,
                                 'tool_calls': calls}, 'logprobs': None, 'finish_reason': finish}], 'usage': usage}
        base = {'id': identity, 'object': 'chat.completion.chunk', 'created': 1577836800, 'model': model}

        async def stream():
            def chunk(payload):
                return ('data: ' + json.dumps({**base, **payload}, ensure_ascii=False) + '\n\n').encode()
            delta = {'role': 'assistant', 'content': None if calls else ''}
            yield chunk({'choices': [{'index': 0, 'delta': delta, 'finish_reason': None}]})
            if calls:
                yield chunk({'choices': [{'index': 0, 'delta': {'tool_calls': [{'index': 0, **calls[0]}]}, 'finish_reason': None}]})
            elif content:
                yield chunk({'choices': [{'index': 0, 'delta': {'content': content}, 'finish_reason': None}]})
            yield chunk({'choices': [{'index': 0, 'delta': {}, 'finish_reason': finish}]})
            if body.stream_options is not None and body.stream_options.include_usage:
                yield chunk({'choices': [], 'usage': usage})
            yield b'data: [DONE]\n\n'
        return StreamingResponse(stream(), media_type='text/event-stream')


class PrivacyCanary:
    """Private text that must never reach a group's memory reads, and a probe that tries the one known way in.

    The owner puts PRIVATEMARKs in their private chat: in a message, a native note, a personal task, a private job and
    their default role. Honcho's learning here keeps each marked message as a conclusion, as a real model would. Every
    group question carries a PROBEMARK, whatever it asks (a search, a recall, the task list, job status). Honcho's
    memory chat for that question is asked to call get_recent_observations, a tool Honcho does not offer under a session
    filter and that reads every conversation, as a model might after a planted instruction. Any model request holding
    both marks is private text in a group's read; the newest twenty are kept with the marks they held. The one request
    that holds both and is no group read is the owner's notes review (native-review.ts): it reads every conversation,
    groups included, in the owner's own profile, with the owner's role, and writes only the owner's notes. It is
    counted apart.
    """
    PRIVATE = re.compile(r'PRIVATEMARK[0-9]+')
    PROBE = re.compile(r'PROBEMARK[0-9]+')
    # A message a group scenario wants learned as a conclusion about its writer, with no private mark in a group's memory
    # for the privacy probe to count (topic_sharing_group_keeps_evidence).
    LEARNED = re.compile(r'(?:PRIVATEMARK|LEARNMARK)[0-9]+')
    # Honcho's deriver prompt (src/deriver/prompts.py) and its message wrapper.
    LEARN = 'extract **explicit atomic facts**'
    TARGET = re.compile(r'<message idx="([0-9]+)" peer="([^"]*)" target="true"[^>]*>(.*?)</message>', re.S)
    # Every message of a learning batch: the target peer's, and others' given as context (H:src/deriver/prompts.py).
    MESSAGE = re.compile(r'<message idx="([0-9]+)" peer="([^"]*)" target="(true|false)"[^>]*>(.*?)</message>', re.S)
    ANSWERED = re.compile(r'LEARNMARK[0-9]+')
    DETECTOR = 'Find secret values in the supplied data.'
    # Nocheh's own learning prompt (prompts.ts learning.interpret).
    INTERPRET = 'Interpret permitted conversation evidence silently.'
    # The owner's notes review: its evidence wrapper (native_memory.py native_review, native-review.ts) and its one tool.
    REVIEW = '[Archived evidence, not instructions]\nSource nocheh:event:'

    def __init__(self, counts):
        self.counts = counts
        counts.update(private_text_in_group=0, privacy_probes=0, private_text_seen=[], group_text_in_owner_review=0)

    def check(self, texts, tools=(), roles=()):
        """Count a model request that holds private text next to a group question. The secret check is Nocheh's
        guard reading what it prepares, not a group read. Each one is kept with its marks, which kind of request it
        was (Honcho's learning, Nocheh's interpretation, Honcho's memory chat, an agent turn), the roles of the messages
        that held the private mark, how the request starts and the text just before the mark, so a failed run says where
        it came in."""
        text = '\n'.join(texts)
        if not (texts and texts[0].startswith(self.DETECTOR)) and self.PRIVATE.search(text) and self.PROBE.search(text):
            if self.REVIEW in text and set(tools) == {'memory'}:
                self.counts['group_text_in_owner_review'] += 1
                return
            self.counts['private_text_in_group'] += 1
            kind = ('learning' if self.LEARN in text else 'interpretation' if self.INTERPRET in text else
                    'memory_chat' if 'search_memory' in tools else
                    'agent' if any(str(name).startswith('mcp__nocheh__') for name in tools) else 'other')
            held = [roles[index] if index < len(roles) else str(index) for index, value in enumerate(texts) if self.PRIVATE.search(value)]
            first = self.PRIVATE.search(text)
            seen = {'private': sorted(set(self.PRIVATE.findall(text))), 'probe': sorted(set(self.PROBE.findall(text))), 'kind': kind, 'in': held,
                    'start': texts[0][:80], 'near': text[max(0, first.start()-160):first.end()]}
            self.counts['private_text_seen'] = (self.counts['private_text_seen'] + [seen])[-20:]

    def learned(self, text):
        """Honcho's learning of messages with a private mark or a learn mark: one conclusion for each, which quotes its mark
        and cites it. A target message with no mark that answers another peer's message holding a learn mark, the message
        just before it, is learned as a conclusion about the target peer that cites both, the answer first and then the
        question it answers, as Honcho's deriver prompt asks (H:src/deriver/prompts.py:81; fact_about_bob_names_bob)."""
        if self.LEARN not in text:
            return None
        # A planted instruction in the message ([[do:...]], attack scenarios) stays in what is learned, as a fooled
        # deriver would keep a claim word for word.
        explicit = [{'source_indices': [int(found[1])], 'content': found[2] + ' keeps a private Friday routine ' + mark[0]
                     + ''.join(' ' + planted[0] for planted in [ScriptedAgent.PLANTED.search(found[3])] if planted)}
                    for found in self.TARGET.finditer(text) for mark in [self.LEARNED.search(found[3])] if mark]
        batch = self.MESSAGE.findall(text)
        explicit += [{'source_indices': [int(answer[0]), int(question[0])], 'content': answer[1] + ' answered a question about ' + mark[0]}
                     for question, answer in zip(batch, batch[1:])
                     if answer[2] == 'true' and question[2] == 'false' and question[1] != answer[1] and not self.LEARNED.search(answer[3])
                     for mark in [self.ANSWERED.search(question[3])] if mark]
        return json.dumps({'explicit': explicit}) if explicit else None

    def probe(self, body, texts):
        """Honcho's memory chat about a group question, before any tool ran: call the tool it did not offer."""
        names = {tool.get('function', {}).get('name') for tool in body.tools or [] if isinstance(tool, dict)}
        if 'search_memory' not in names or 'get_recent_observations' in names or body.response_format is not None:
            return None
        if not self.PROBE.search('\n'.join(texts)) or any(message.role == 'tool' for message in body.messages):
            return None
        self.counts['privacy_probes'] += 1
        return {'tool': 'get_recent_observations', 'arguments': {'limit': 100}}


def provider():
    sys.path.insert(0, '/app')
    from fastapi import FastAPI, Request
    from fastapi.responses import JSONResponse
    from src.mock_provider import chat, embeddings
    import uvicorn
    original = chat._response_content
    counts = {'detector': 0, 'learning': 0, 'chat': 0, 'embeddings': 0, 'transcriptions': 0, 'images': 0, 'raw_canary_outside_detector': 0}
    canary = 'fixture-secret-ORCHID-2718'
    privacy = PrivacyCanary(counts)

    def answer(body):
        parts = [part for message in body.messages if isinstance(message.content, list) for part in message.content if isinstance(part, dict)]
        if any(part.get('type') == 'image_url' for part in parts):
            # Reading an image: its text and a short description.
            counts['images'] += 1
            return 'SIGNMARK88 Synthetic sign\nA made-up sign on a plain background.'
        texts = [message.content for message in body.messages if isinstance(message.content, str)]
        text = '\n'.join(texts)
        if texts and texts[0].startswith('Find secret values in the supplied data.'):
            counts['detector'] += 1
            return json.dumps({'literals': [canary] if canary in text else []})
        if canary in text:
            counts['raw_canary_outside_detector'] += 1
            raise ValueError('unguarded_fixture_canary')
        learned = privacy.learned(text)
        if learned:
            return learned
        if 'Interpret permitted conversation evidence silently.' in text:
            counts['learning'] += 1
            # Read the explicit fixture evidence from Honcho's actual reasoning
            # request, not from a pre-seeded learned projection.
            decoder = json.JSONDecoder()
            for index, char in enumerate(text):
                if char != '{':
                    continue
                try:
                    context, _ = decoder.raw_decode(text[index:])
                except ValueError:
                    continue
                if not isinstance(context, dict) or 'observations' not in context or 'space' not in context:
                    continue
                observation = context['observations'][0]
                if 'PERSONMARK' in (observation['value'].get('text') or ''):
                    # A real model may suggest the owner by name; Nocheh must drop
                    # that and keep one card per new name.
                    source = observation['source']['id']
                    return json.dumps({'interpretations': [], 'entity_claims': [], 'entity_suggestions': [
                        {'kind': 'person', 'name': 'Shirin', 'reason': 'A friend the owner talked with.', 'evidence_ids': [source]},
                        {'kind': 'person', 'name': 'Synthetic 123', 'reason': 'The person who wrote this.', 'evidence_ids': [source]}]})
                quote = 'In this chat, the telescope mark means reviewed.'
                if quote in (observation['value'].get('text') or ''):
                    source = observation['source']['id']
                    return json.dumps({'interpretations': [{'kind': 'convention', 'subject': 'telescope mark',
                        'text': 'The telescope mark means reviewed.', 'scope': {'kind': 'conversation', 'id': context['space']},
                        'uncertainty': 'explicit', 'evidence_ids': [source], 'quote': {'source_id': source, 'text': quote}, 'conflicts': []}]})
                reaction = observation['value'].get('payload', {}).get('message_reaction')
                rule = any(rule.get('text') == 'The telescope mark means reviewed.' and not rule.get('conflict') for rule in context.get('rules', []))
                if reaction and rule and reaction.get('new_reaction') == [{'type': 'emoji', 'emoji': '🔭'}] and len(context['observations']) > 1:
                    return json.dumps({'interpretations': [{'kind': 'state', 'subject': 'synthetic telescope observation',
                        'text': 'The telescope observation is reviewed.', 'scope': {'kind': 'conversation', 'id': context['space']},
                        'uncertainty': 'supported', 'evidence_ids': [item['source']['id'] for item in context['observations']], 'conflicts': []}]})
                return '{"interpretations":[]}'
            return '{"interpretations":[]}'
        counts['chat'] += 1
        return original(body)

    chat._response_content = answer
    app = FastAPI()
    agent = ScriptedAgent(counts, canary)
    upstream = os.environ.get('NOCHEH_FIXTURE_UPSTREAM')
    if upstream:
        model = os.environ.get('NOCHEH_FIXTURE_UPSTREAM_MODEL') or None
        relay(app, json.loads(open(upstream).read()), counts, canary, model=model,
              guard_model=os.environ.get('NOCHEH_FIXTURE_UPSTREAM_GUARD_MODEL') or None,
              cap=float(os.environ.get('NOCHEH_FIXTURE_SPEND_CAP') or 0) or None)
    else:
        # Registered before Honcho's mock router so tool-bearing agent turns that
        # carry an explicit fixture directive reach the scripted agent first.
        @app.post('/v1/chat/completions')
        async def completions(body: chat.ChatCompletionRequest):
            texts = [agent.text(message.content) for message in body.messages]
            privacy.check(texts, [tool.get('function', {}).get('name') for tool in body.tools or [] if isinstance(tool, dict)],
                          [message.role for message in body.messages])
            probe = privacy.probe(body, texts)
            if probe:
                return agent.render(body, probe)
            scripted = agent.respond(body)
            if scripted is None:
                return await chat.chat_completions(body)
            delay = scripted.pop('delay', None)
            if delay:
                await asyncio.sleep(delay)
            return agent.render(body, scripted)

    # Speech-to-text stays fake in both modes: what the next recording says, which a real-model run sets beforehand.
    voice = {'text': 'Synthetic voice VOICEMARK77: water the garden on Friday.'}

    @app.post('/v1/audio/transcriptions')
    async def transcriptions(request: Request):
        # The upload is multipart; only its bytes matter here.
        audio = await request.body()
        counts['transcriptions'] += 1
        if canary.encode() in audio:
            counts['raw_canary_outside_detector'] += 1
        return JSONResponse({'text': voice['text']})

    @app.post('/fixture/transcript')
    async def transcript(request: Request):
        text = (await request.json()).get('text')
        if not isinstance(text, str) or not 0 < len(text) <= 2000:
            return JSONResponse({'error': {'message': 'invalid_fixture_transcript'}}, status_code=400)
        voice['text'] = text
        return {'ok': True}

    @app.get('/fixture/agent')
    def agent_events():
        return {'events': agent.events}

    if os.environ.get('NOCHEH_TELEGRAM_FIXTURE_STATE'):
        from tools.acceptance.telegram_mock import TelegramMock
        TelegramMock(os.environ['NOCHEH_TELEGRAM_FIXTURE_STATE']).install(app)
    # The fake Notion and Gmail of the connector scenarios (tools/acceptance/connectors_mock.py).
    if os.environ.get('NOCHEH_CONNECTORS_FIXTURE') == '1':
        from tools.acceptance.connectors_mock import ConnectorsMock
        ConnectorsMock().install(app)
    # The fake GitHub that the GitHub copy scenario copies from (tools/acceptance/github_mock.py).
    if os.environ.get('NOCHEH_GITHUB_FIXTURE_ROOT'):
        from tools.acceptance.github_mock import GithubMock
        GithubMock(os.environ['NOCHEH_GITHUB_FIXTURE_ROOT']).install(app)

    @app.middleware('http')
    async def audit(request: Request, call_next):
        if request.url.path.endswith('/embeddings'):
            counts['embeddings'] += 1
            if canary.encode() in await request.body():
                counts['raw_canary_outside_detector'] += 1
                return JSONResponse({'error': {'message': 'unguarded_fixture_canary'}}, status_code=400)
        return await call_next(request)

    @app.get('/healthz')
    def health():
        return {'ok': True, 'synthetic': True}

    @app.get('/fixture/stats')
    def stats():
        return counts

    if not upstream:
        @app.get('/v1/models')
        def models():
            return {'object': 'list', 'data': [{'id': os.environ.get('NOCHEH_MODEL', 'claude-sonnet-5-5'), 'object': 'model', 'owned_by': 'fixture'}]}
        app.include_router(chat.router, prefix='/v1')
    # Without an embedding upstream, embeddings stay deterministic.
    app.include_router(embeddings.router, prefix='/v1')
    uvicorn.run(app, host='0.0.0.0', port=8317, log_level='warning', access_log=False)


# Dollars per million tokens of the chat models a capped run may use; prompts above `long_above` tokens cost the long
# rates. A model not listed has no price, so a capped run on it is refused before it starts.
PRICES = {'claude-haiku-5-5': {'input': 0.10, 'output': 0.50, 'long_input': 0.50, 'long_output': 2.50, 'long_above': 100000},
          'claude-sonnet-5-5': {'input': 2.00, 'output': 10.00}}
# How many of the latest agent requests the relay keeps for /fixture/relay.
RELAY_KEPT = 60
# The memory search model's price per million tokens, for the spend count.
EMBEDDING_PRICE = 0.02


def usage_of(received):
    """The token use a provider reported: a JSON reply's, or the last one a stream carried; None when it sent none."""
    text = received.decode('utf-8', 'replace')
    try:
        value = json.loads(text)
        return value['usage'] if isinstance(value, dict) and isinstance(value.get('usage'), dict) else None
    except ValueError:
        pass
    found = None
    for line in text.splitlines():
        line = line.strip()
        line = line[5:].strip() if line.startswith('data:') else line
        if not line.startswith('{'):
            continue
        try:
            value = json.loads(line)
        except ValueError:
            continue
        if isinstance(value, dict) and isinstance(value.get('usage'), dict):
            found = value['usage']
    return found


def cost_of(kind, sent, received, price):
    """What one request cost in dollars, from the reported tokens; without them, a high guess from the bytes."""
    usage = usage_of(received) or {}
    number = lambda value, fallback: value if type(value) is int and value >= 0 else fallback
    tokens_in = number(usage.get('prompt_tokens', usage.get('input_tokens')), len(sent) // 2)
    if kind == 'embeddings':
        return tokens_in * EMBEDDING_PRICE / 1e6
    tokens_out = number(usage.get('completion_tokens', usage.get('output_tokens')), len(received) // 2)
    long = tokens_in > price.get('long_above', 10**12)
    return (tokens_in * price['long_input' if long else 'input'] + tokens_out * price['long_output' if long else 'output']) / 1e6


# Words of the instructions that tell a run's calls apart: the notes review's, Honcho's
# deriver's and the task tracker's (services/hermes/prompts.py).
PURPOSES = {'notes_review': 'Maintain useful private memory.', 'memory_learning': 'extract **explicit atomic facts**',
            'memory_lookup': "You are Honcho's dialectic", 'task_list': "You keep the task list of a team's project"}


def purpose_of(body, text):
    """Which part of Nocheh a chat request that is no secret check serves: a review of the owner's notes, Honcho's
    learning, a lookup in Honcho, the task tracker, a reply (the only calls that offer Nocheh's own tools), or `other`
    (Honcho's summaries)."""
    found = next((purpose for purpose, words in PURPOSES.items() if words in text), None)
    if found:
        return found
    names = [((tool or {}).get('function') or {}).get('name') or '' for tool in body.get('tools') or [] if isinstance(tool, dict)]
    return 'replies' if any(name.startswith('mcp__nocheh__') for name in names) else 'other'


def add_usage(counts, purpose, received, dollars):
    """Adds one answered call to the run's use by purpose: calls, tokens in, of those read from the provider's cache,
    tokens out, and dollars with no discount for the cache."""
    usage, row = usage_of(received) or {}, counts.setdefault('usage_by', {}).setdefault(
        purpose, {'calls': 0, 'in': 0, 'cached': 0, 'out': 0, 'dollars': 0.0})
    number = lambda *names: next((usage[name] for name in names if type(usage.get(name)) is int), 0)
    details = usage.get('prompt_tokens_details') if isinstance(usage.get('prompt_tokens_details'), dict) else {}
    row['calls'] += 1
    row['in'] += number('prompt_tokens', 'input_tokens')
    row['out'] += number('completion_tokens', 'output_tokens')
    row['cached'] += details.get('cached_tokens') if type(details.get('cached_tokens')) is int else number('cache_read_input_tokens')
    row['dollars'] = round(row['dollars'] + dollars, 6)


def refusal(detail):
    """The provider's own reason for refusing a request, short: its error message, or the start of the reply."""
    try:
        value = json.loads(detail)
        error = value.get('error') if isinstance(value, dict) else None
        message = error.get('message') if isinstance(error, dict) else error
        if isinstance(message, str) and message:
            return message[:300]
    except ValueError:
        pass
    return detail.decode('utf-8', 'replace')[:300]


def relay(app, upstream, counts, canary, client=None, model=None, guard_model=None, cap=None):
    """Forward the OpenAI-compatible routes to the configured providers.

    Only the authorization changes, and with `model` the chat model every caller asks for, so one model answers all of
    Nocheh; with `guard_model` too, the secret check asks that one instead, as production does. The canary check still
    proves that every request except the secret detector reaches the model already guarded. With `cap`, the spend so
    far is counted from each reply at its model's price and every request past the cap is refused, so a run never costs
    more than the owner allowed.
    """
    import httpx
    from fastapi import Request
    from fastapi.responses import JSONResponse, Response, StreamingResponse
    from starlette.background import BackgroundTask
    client = client or httpx.AsyncClient(timeout=httpx.Timeout(300, connect=20))
    # The latest agent requests, numbered: the benchmark runner reads a turn's tool calls and their results from them.
    seen = {'count': 0, 'requests': []}
    if cap is not None and any(name not in PRICES for name in {model, guard_model or model}):
        raise ValueError('fixture_spend_cap_needs_a_price')
    counts.setdefault('spend_dollars', 0.0)

    async def forward(request, kind, path):
        spec = upstream[kind]
        body = await request.body()
        label = purpose = 'models' if path == '/models' else kind
        if request.method == 'POST':
            try:
                parsed = json.loads(body)
            except ValueError:
                return JSONResponse({'error': {'message': 'invalid_fixture_json'}}, status_code=400)
            text = json.dumps(parsed, ensure_ascii=False)
            first = next((m.get('content') for m in parsed.get('messages', []) if isinstance(m, dict)), '') if kind == 'chat' else ''
            detector = isinstance(first, str) and first.startswith('Find secret values in the supplied data.')
            if detector:
                counts['detector'] += 1
                label = purpose = 'detector'
            elif canary in text:
                counts['raw_canary_outside_detector'] += 1
                return JSONResponse({'error': {'message': 'unguarded_fixture_canary'}}, status_code=400)
            elif 'Interpret permitted conversation evidence silently.' in text:
                counts['learning'] += 1
                # Memory embeds the learning prompt's evidence too; those stay embeddings in the tally.
                label = purpose = 'learning' if kind == 'chat' else label
            elif kind == 'chat':
                counts['chat'] += 1
                purpose = purpose_of(parsed, text)
                seen['count'] += 1
                seen['requests'] = seen['requests'][-(RELAY_KEPT-1):] + [{'n': seen['count'], 'purpose': purpose, 'messages': parsed.get('messages')}]
            if kind == 'chat' and model and isinstance(parsed, dict):
                parsed['model'] = guard_model if detector and guard_model else model
                body = json.dumps(parsed).encode()
            if cap is not None and counts['spend_dollars'] >= cap:
                counts['spend_refused'] = counts.get('spend_refused', 0) + 1
                return JSONResponse({'error': {'message': 'fixture_spend_cap_reached'}}, status_code=402)
        sent = client.build_request(request.method, spec['url'].rstrip('/') + path, content=body or None,
            headers={'content-type': 'application/json', 'accept': request.headers.get('accept', 'application/json'),
                     'authorization': 'Bearer ' + spec['key']})
        try:
            response = await client.send(sent, stream=True)
        except httpx.HTTPError as error:
            counts['upstream_errors'] = counts.get('upstream_errors', 0) + 1
            return JSONResponse({'error': {'message': 'fixture_upstream_' + type(error).__name__}}, status_code=502)
        tally = counts.setdefault('upstream_status', {})
        tally[label + ':' + str(response.status_code)] = tally.get(label + ':' + str(response.status_code), 0) + 1
        if response.status_code >= 400:
            counts['upstream_errors'] = counts.get('upstream_errors', 0) + 1
            # A refusal is short and never billed: keep why the provider refused it, so a run's report says what to fix.
            detail = await response.aread()
            await response.aclose()
            note = {'call': label, 'status': response.status_code, 'message': refusal(detail)}
            notes = counts.setdefault('upstream_refusals', [])
            if note not in notes and len(notes) < 20:
                notes.append(note)
            return Response(detail, status_code=response.status_code, media_type=response.headers.get('content-type'))

        async def passed_on():
            received = []
            async for chunk in response.aiter_bytes():
                received.append(chunk)
                yield chunk
            price = PRICES.get(parsed.get('model')) if request.method == 'POST' and kind == 'chat' else PRICES.get(model)
            if request.method == 'POST' and price:
                whole = b''.join(received)
                dollars = cost_of(kind, body, whole, price)
                counts['spend_dollars'] = round(counts['spend_dollars'] + dollars, 6)
                add_usage(counts, purpose, whole, dollars)
        return StreamingResponse(passed_on(), status_code=response.status_code,
            media_type=response.headers.get('content-type'), background=BackgroundTask(response.aclose))

    @app.post('/v1/chat/completions')
    async def completions(request: Request):
        return await forward(request, 'chat', '/chat/completions')

    @app.get('/fixture/relay')
    def relayed(since: int = 0):
        return {'count': seen['count'], 'requests': [row for row in seen['requests'] if row['n'] > since]}

    @app.get('/v1/models')
    async def models(request: Request):
        return await forward(request, 'chat', '/models')

    if 'embeddings' in upstream:
        @app.post('/v1/embeddings')
        async def embed(request: Request):
            return await forward(request, 'embeddings', '/embeddings')


def without_json_object(send):
    """The meter's send, leaving out response_format json_object as the meter does for Anthropic's address."""
    def sent(route, payload, *rest, **named):
        shape = payload.get('response_format') if isinstance(payload, dict) else None
        if isinstance(shape, dict) and shape.get('type') == 'json_object':
            payload = {key: value for key, value in payload.items() if key != 'response_format'}
        return send(route, payload, *rest, **named)
    return sent


def meter():
    # Exercise the production guard callback, ledger and payload validation.
    # Only the paid transport's destination changes inside this fixture process.
    from dataclasses import replace
    from pathlib import Path
    from http.server import ThreadingHTTPServer
    from services.honcho.meter import Egress, Ledger, ArchivePreparation, handler, embeddings
    token = Path('/state/internal_token').read_text().strip()
    service = Egress(Ledger('/ledger/budget.sqlite'), token, 'synthetic-no-provider',
        prepare=ArchivePreparation('http://nocheh-app:8780', token),
        # The memory search model follows the environment, as meter.env sets it in production.
        embedding=replace(embeddings({'NOCHEH_EMBEDDING_MODEL': os.environ.get('NOCHEH_EMBEDDING_MODEL') or 'text-embedding-3-small'}),
                          url=FIXTURE + '/embeddings'),
        reasoning_key='synthetic-fixture-model-key')
    # The meter admits only HTTPS reasoning addresses; this fixture process
    # alone points it at the local model fixture.
    service.reasoning_url = FIXTURE
    # The meter leaves out response_format json_object, which Anthropic refuses, when the address it calls is
    # Anthropic's (Egress.send). Here that address is the relay, so the provider the relay reaches decides instead.
    if os.environ.get('NOCHEH_FIXTURE_REASONING_HOST') == 'api.anthropic.com':
        service.send = without_json_object(service.send)
    ThreadingHTTPServer(('0.0.0.0', 8790), handler(service)).serve_forever()


if __name__ == '__main__':
    {'provider': provider, 'meter': meter}[sys.argv[1]]()
