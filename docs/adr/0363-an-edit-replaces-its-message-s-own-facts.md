# ADR-0363: An edit replaces its message's own Facts

<status>
Proposed on 2026-12-10, after a read-only check of a running install found an edited group message learned again as a
second Fact beside the one its first text gave. Accepted once the owner merges it. Extends
[ADR-0357](0357-an-edit-replaces-only-its-own-message-in-memory.md) (an edit replaces only its own message in Honcho) and
[ADR-0358](0358-a-repeated-message-adds-no-new-fact-or-claim.md) (a repeat adds no new Fact).
</status>

## Context

- ADR-0357 takes an edited message's earlier text and the conclusions resting on it out of Honcho. Nocheh's own Facts
  (learned entries) are not in Honcho (ADR-0348), so the Fact learned from the earlier text stayed.
- The edit is then learned like a new message. A message's own Facts are never shown to it as rules, so the model learns
  the same thing again, and often words it under another subject or kind. A Fact's id comes from its scope, kind and
  subject, so the new one is a second Fact.
- On the running install a message was edited about 20 hours after it was sent, with the same text. Its first Fact was a
  `state` about the sender; the edit's was a `meaning` under another subject. Both stayed active. ADR-0358's check covers
  only explicit Facts and conventions under the same subject, so it did not apply.

## Decision

```
edit learned ──► Facts whose current wording came from learning an earlier text of this message
             ──► given again by this result? ── yes ──► revised in place, as before
                                             └─ no ──► retired in the same batch
```

1. When learning finishes for a later revision of an edited message, every active automatic Fact whose current version
   came from a learning job on an earlier revision of that message, and that this result does not give again, is
   retired in the same batch as the result's new Facts. Kinds and subjects do not matter.
2. A Fact the owner wrote or corrected, and an imported one, is never retired this way.
3. A Fact that learning of another message has revised since rests on that message, and stays.
4. The retirement rests on the edit, so the Facts page shows when and why it went. It moves the same quiet learning
   epoch as the result's new Facts (ADR-0361), and asks for no sweep.

## Consequences

- An edit leaves memory with the Facts of the message as it now is: none of its earlier text's Facts stay beside them,
  and an edit that no longer says anything takes them away.
- A Fact drawn from the edited message together with others in the same learning job goes with the edit and may not come
  back, as in Honcho (ADR-0357).
- Duplicates saved before this change stay until the owner retires them; nothing here removes them.
