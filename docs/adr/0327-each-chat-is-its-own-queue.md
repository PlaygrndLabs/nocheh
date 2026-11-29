# ADR-0327: Each chat is its own queue

<status>
Accepted on 2026-11-29. The owner, after learning that a member's turns waited for each other across their private
chat and their groups: "better to split the private chat queue of each group". Amends
[ADR-0262](0262-member-private-chat.md) (Turn order) and keeps [ADR-0321](0321-a-message-waits-for-the-running-turn.md).
</status>

## Context

- Under ADR-0262 Hermes ran a member's turns one at a time: a pass a member's message started carried a `lane` claim
  (the member id), and Hermes took `lane:<member>` before the chat's own lane. A member's group message waited while
  their private turn ran, and the other way round.
- Hermes's own gateway keeps one queue per session (`busy_input_mode` queue, ADR-0321): each chat or topic waits only
  for itself.

## Decision

1. **One queue per chat.** Each private chat, group General chat and topic is its own queue, a member's too. A
   message waits only for an earlier turn in the same chat or topic; turns in other chats run side by side, up to the
   reply limit (three by default).
2. **No `lane` claim.** Nocheh no longer signs it, and Hermes, storage and the bot no longer read or check it. A
   pass's person (ADR-0305) still names the member whose message started the turn.
3. **Unchanged:** arrival order per chat (ADR-0125, ADR-0136), the reply and run limits (ADR-0126), and each message
   its own turn and reply (ADR-0321).

## Consequences

- A member's private chat and their groups no longer wait for each other.
- One member writing in several chats at once can use several of the reply slots; the owner then waits only while
  every slot is busy, as with several members.
