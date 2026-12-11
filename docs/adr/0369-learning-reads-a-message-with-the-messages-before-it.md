# ADR-0369: Learning reads a message with the messages before it

<status>
Proposed on 2026-12-11, after a read-only check of a running install found a Fact that said the opposite of a casual
group message. Accepted once the owner merges it. Extends [ADR-0275](0275-honcho-3-6-2-and-reading-instructions.md)
(reading instructions) and [ADR-0358](0358-a-repeated-message-adds-no-new-fact-or-claim.md); keeps
[ADR-0348](0348-each-message-is-learned-once-and-names-its-sender.md).
</status>

## Context

- A member wrote a short Persian reply that runs two sentences together, in the shape of
  «مثل اینکه سالم بوده سرور قطع نشون میداد» ("apparently it was fine; the server was showing it as down"). The word
  for "fine" also means "correct", so alone it reads "apparently the server was right to show it as down".
- Honcho's learning read it alone: Honcho adds at most the one message before a batch, and only when someone else wrote
  it. Its 5 earlier messages ("are you sure it was pushed right?", "these changes are not in it", "push it", "I pulled")
  were the sender's own. Nocheh's Facts learning, which reasons through Honcho, read only the message and copied the
  reversed reading into a Fact and a People claim.
- A real-model replay (Sonnet, 5 runs each, old and new reading rules) read the message wrongly 10 of 10 times alone
  and rightly 10 of 10 times after its 6 earlier messages. A reading-rules change alone made no difference.

## Decision

Both learning steps read up to 6 earlier messages of the same chat or topic, sent in the 60 minutes before, each cut to
300 characters, marked as context only. Nothing is learned from them again.

1. **Honcho's learning.** Nocheh's Honcho service wraps the deriver's batch (`bind_earlier`, `services/honcho/boundary.py`):
   it reads the earlier messages of the batch's session from Honcho's own store (not deleted, same tenant and workspace)
   and adds them in an `<earlier_messages>` block before the messages to analyse, with the sender's name and words
   only. The block says they were learned already and give no observation on their own. Honcho's code is unchanged.
2. **Nocheh's Facts.** `LearningContextRepository.prepare` with `earlier: true` (Facts learning only) adds the earlier
   messages as observations: people's messages of the same conversation, one version each, that this learning may read
   and learn from, by Telegram's own time. Each keeps only its sender and words. `earlier` lists their ids, oldest first;
   the learning prompt says to read them only to understand the trigger. A Fact still cites the trigger, so one resting
   only on an earlier message is not saved.
3. Honcho's records and the owner's notes review do not change: a record holds only its own message.

## Consequences

- A hidden message is gone from Honcho's store and is not learnable in Nocheh, so later learning never reads it. What was
  learned from a neighbour stays, as it states what the neighbour said.
- A message without Telegram's own time (an old desktop export) is read alone.
- Each learning call reads up to about 6 short lines more; a message with nothing in the hour before costs nothing more.
