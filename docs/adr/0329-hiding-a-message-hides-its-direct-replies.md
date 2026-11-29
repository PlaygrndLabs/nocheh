# ADR-0329: Hiding a message hides its direct replies

<status>
Accepted on 2026-11-29 by the owner ("Yes, tick them by default"), after a live test: the owner
hid a message that named a place, and Nocheh's reply that repeated the name stayed in use, so the
assistant still knew it. Amends the owner retirement rule that related replies are offered and
only hidden when the owner ticks them. Keeps 0319.
</status>

## Context

- Messages offered the replies to a message under "Also hide these assistant replies?", all
  unticked. One press hid only the message.
- A reply often repeats what the message said. Left in use, it keeps the hidden fact available
  to replies and learning.

## Decision

1. While a message is in use, `HideControl` ticks its direct replies (`relation='reply'`). The
   owner can untick any. Replies that only quote the message stay unticked.
2. After a hide, the replies still in use stay unticked: the owner left them in use.
3. Undo hiding brings the message back, then its hidden direct replies, each with its own
   revision check. The button and toast say how many.
4. Storage is unchanged: each reply is still its own owner decision, and hiding one message
   never hides another in storage.

## Consequences

- One press hides a message and what Nocheh said about it.
- Undo also brings back a direct reply the owner hid on its own earlier. The owner can hide it
  again.
