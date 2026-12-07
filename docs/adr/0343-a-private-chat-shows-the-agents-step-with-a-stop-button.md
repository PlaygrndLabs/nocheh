# ADR-0343: A private chat shows the agent's step, with a Stop button

<status>
Accepted on 2026-12-07, after the owner said yes to a live "what Nocheh is doing" line in private chats, with a Stop
button, that the answer replaces. Step names only; groups stay as they are. Extends
[ADR-0188](0188-typing-status-while-a-turn-works.md) and [ADR-0211](0211-hermes-working-reactions-on-the-answered-message.md)
for Nocheh's own bot ([ADR-0235](0235-nocheh-owns-the-telegram-bot.md)).
</status>

## Context

- A reply that uses tools can take a minute. The chat showed only "typing…" and 👀, so the owner could not tell what
  Nocheh was doing or stop a reply that went the wrong way.
- Telegram's Bot API has message drafts: `sendMessageDraft` shows a short text in a private chat as if the bot were
  writing it, for about 30 seconds, until the bot's next message there. With `can_stop` the chat shows a Stop button;
  a press arrives as a `stopped_message_generation` update naming the chat and the draft. Drafts work only in private
  chats.
- Hermes runs each turn in a child process and calls plugin hooks before every tool. Nocheh's core observes a running
  turn about every second and renews presence at each check (`telegram.presence`).

## Decision

1. **Hermes names the kind of tool, nothing else.** The plugin's `pre_tool_call` hook (`services/hermes/turn_steps.py`)
   maps the tool name to one of ten kinds: `memory`, `messages`, `web`, `notion`, `github`, `gmail`, `sheets`, `tasks`,
   `schedule`, and `tools` for any other. A chat turn's child writes `{"event":"step","step":<kind>}` each time the kind
   changes; never the tool's name, arguments or result. Background jobs and memory reviews write none.
   `turn_process` refuses any other step shape or kind (`assistant_output_invalid`). `AgentTurns` keeps each running
   turn's latest kind in memory, and a running receipt carries it as `step`.
2. **Nocheh picks the words.** At each check of a running Telegram reply or follow-up, core turns `step` into the
   owner's line from `telegram.step_texts` (Settings › Instructions, "Live preview while a reply is written"; one
   "name: text" line per kind, built-in lines by default), as one plain line of at most 200 characters, and, for a
   private chat, sends it as `status` with `telegram.presence`. Before the first tool there is no line. WhatsApp and an owner's ask about a
   member keep plain typing.
3. **The bot shows it only in a private chat.** With a `status` in a private chat, the bot sends a draft
   (`sendMessageDraft`, `can_stop`, one draft id per reply attempt) instead of typing, again when the line changes or
   after 20 seconds. A group or its topics, a presence without a line, or a draft Telegram refuses shows typing as before.
   The answer is a normal message, so Telegram replaces the draft with it. The "Show typing while working" switch
   turns both off. Drafts, like typing, are not recorded as sends ([ADR-0238](0238-record-every-send-to-a-chat-app.md)).
4. **Stop stops the reply.** The poller asks Telegram for `stopped_message_generation`. A press that names a live draft
   in that chat marks its presence; the bot shows nothing more for it, and the next renewal answers `stop_asked`.
   Core then cancels the turn. It ends `cancelled`: no reply, the working reaction cleared, never run again. The press
   is archived under its chat and is never a turn.

## Consequences

- The owner sees what kind of work runs ("🔎 Searching messages…") and can stop it, without any tool input reaching
  the chat.
- A turn that fails may leave its last draft showing until Telegram drops it, about 30 seconds.
- While a second reply in the same chat waits for its turn, its typing can briefly show over the first one's draft.
- Stop only cancels the turn. Work the agent already handed off, such as an approved action or a background job,
  goes on; those have their own cards and Stop buttons.
