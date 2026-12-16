# ADR-0389: The owner's other names are the owner

<status>
Proposed 2026-12-16 (a group reply named the owner twice, by a nickname members use and by
the People name, as if they were two people). Extends 0318.
</status>

## Context

- Outside the owner's private chat the agent calls the owner by the People name (0318), and
  speaker lines tag the owner's own messages `[the owner]`.
- Members often call the owner by a nickname, in another script, or by @username. Those names
  reach the agent in members' messages and in memory, and nothing told the agent they are the
  owner. It spoke of the nickname and the People name as two people.
- The owner can already confirm other names for a person on the People page (a confirmed
  mention name), and Nocheh knows the owner's own chat accounts.

## Decision

1. `ownerNames` (entities.ts) gives a turn the owner's People name and the owner's other
   names: each name the owner confirmed for their own People entry, then the @username of
   each of the owner's own chat accounts. At most 10, one line each, at most 100 characters,
   none repeating the People name (compared as `nameKey`). No hard-coded names.
2. Every turn carries them as `owner_aliases` beside `owner_name` (`agentWithPrompts`).
   Hermes passes them on only when the turn's scope is not the owner
   (`turn_process.owner_aliases`); a retry may carry other names.
3. Outside the owner's private chat the reply rules add a new editable text,
   `reply.owner_aliases` (Settings › Assistant, "Your other names"), which must keep `{name}`
   and `{aliases}`: people may call `{name}` these names, or write them in another script or
   spelling; each is `{name}`, one person; never speak of them as two people, and call them
   `{name}`. Without a People name `{name}` reads "the owner".
4. Source labels, notes and memory text are unchanged (0152, 0355).

## Consequences

- A nickname the owner has not confirmed on the People page is not listed; a different
  script of a listed name is left to the model.
- The agent sees the owner's confirmed other names in groups, members' chats and private
  answers. It is told to call the owner by the People name, not by them.
- The Telegram display name is not added: when the owner chose another People name, others
  do not read the Telegram name (0341).
