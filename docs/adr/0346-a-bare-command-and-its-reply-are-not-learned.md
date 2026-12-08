# ADR-0346: A bare command and its reply are not learned

<status>
Accepted on 2026-12-08. The owner said yes to keeping long-term memory from learning a bare `/start` (or a similar
bare bot command) and Nocheh's own introduction after it, after a new install learned three useless facts from the
first private chat: two that the person opened the chat with `/start`, and one that repeated the bot's introduction.
Extends [ADR-0256](0256-nochehs-own-messages-carry-a-send-class.md).
</status>

## Context

- Telegram sends `/start` when someone first opens a chat with a bot. The agent answers it like any message, usually
  with an introduction of what it can do.
- Both were learned: the notes review, long-term memory and interpretations read the `/start` as something the person
  said, and the introduction as something Nocheh said about itself.
- Every new member's private chat starts the same way, so each would add the same noise.

## Decision

```
chat message "/start"  ──► access.notLearned ──► bot_command ──► kept, searchable, not learned
Nocheh's reply to it   ──► (answers = that message) ──┘
```

1. A **bare command** is a chat message whose whole text is one bot command, `/name` or `/name@bot` (letters, digits
   and `_`, up to 32), with no other words (`bareCommand` in `src/send-classes.ts`). A command with words after it,
   such as `/start <id>` for a private answer, is an ordinary message.
2. `access.notLearned` answers `bot_command` for a bare command, and for a `reply` whose `answers` names one. It sits
   in the same place as ADR-0256's `nocheh_message`, so the notes review, the long-term memory write, the
   interpretations and every requeue skip it alike.
3. The owner's yes on one message still makes it learnable, as for a card. Its learning setting reads authority
   `bot_command` until then.
4. The agent still answers a bare command as before; only learning changes.

## Consequences

- A new person's first `/start` and Nocheh's introduction stay in the archive and search, and out of every memory.
- What memory learned before this stays; the owner can hide those facts.
- A reply from before send classes has no `answers`, so it is learned as before.
- An introduction Nocheh gives to a message that is not a bare command (such as "hi") is still learned.
