# ADR-0321: A message waits for the running turn

<status>
Accepted on 2026-11-29. The owner, after a live test where a forward and "Set this up." sent while the agent worked got
two contradicting answers: "I think better to disable steer, it seems not fit for agent", and "handle it as related to
Hermes approach, if it does not fit and is not built in Hermes don't use it". Replaces
[ADR-0301](0301-a-message-joins-the-running-turn-in-its-chat.md).
</status>

## Context

- Under ADR-0301 a plain message joined the turn running in its chat through Hermes's steer, which the agent read only
  after its next tool step. Most quick replies run no tool, so it rarely joined; when it did, one reply answered
  several messages and quoted only the first, and a follow-up after an approval quoted that first message too.
- A forward that joined a running turn reached the agent by none of the ways the hold on commands and schedules reads
  ([ADR-0293](0293-do-what-i-ask-runs-commands-only-from-the-owners-typed-words.md)), so a command or schedule later
  in that turn was not held for it.
- Hermes's own gateway offers three ways for a message that comes while the agent is busy (`busy_input_mode`):
  interrupt, steer and queue. In queue mode each message waits and runs as its own turn, in arrival order; Hermes
  merges only photo bursts, never queued text.

## Decision

1. **Queue, as Hermes does.** A message sent while the agent works on an earlier one in the same chat or topic waits
   for that turn and then runs as its own turn, with its own reply that quotes it. Nothing joins a running turn.
2. **No steer channel.** The parent no longer keeps a turn's stdin open, the bridge no longer forwards joining
   messages, and the launcher has no `/v1/turn/steer` route. A turn's request is its whole stdin again.
3. **Unchanged:** per-chat arrival order, lanes and capacity (ADR-0125, ADR-0136); the hold reads the whole day's
   conversation, so a forward earlier in the chat holds a command or schedule a later turn asks for (ADR-0293,
   ADR-0294).

## Consequences

- Every message gets its own reply, in order. A message sent right after another sees the earlier reply in its
  history, but the two may still be answered differently.
- Each reply and each follow-up quotes the message that asked.
- The `joined_turn` result code is gone.
- The tester's `message_waits_for_running_turn` scenario checks that a message sent while a turn works gets its own
  reply after it, each quoting its own message.
