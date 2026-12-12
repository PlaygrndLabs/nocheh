# ADR-0379: A claim said again where it is read adds no revision

<status>
Extends [ADR-0368](0368-a-claim-said-again-adds-no-revision.md) and [ADR-0366](0366-learning-sees-saved-guesses-and-never-writes-over-an-unseen-claim.md).
Proposed on 2026-12-12, after a read-only check of a running install found three project participation claims still
gaining a revision with most learned messages, and a repeated guess about one person's role. Accepted once the owner
merges it.
</status>

## Context

- Code writes a "participates" claim for the speaker of every learned message in a project chat. ADR-0368 skips a
  revision with the same words only while the new message is in exactly the same chat or topic as the saved evidence.
- On that install the project had a group with topics and a plain group, sharing memory. Topics shared memory too. Each
  move to another topic or group made a new revision with the same words: 201, 157 and 155 revisions, about 50 of them
  since ADR-0368, none for a hidden message.
- A guess (not a rule) reaches learning only in the chat's 30 newest guesses (ADR-0366). A message learned again had a
  guess resting on it ranked about 32nd, so learning did not see it and saved the same meaning in new words.

```mermaid
flowchart LR
  A[Same claim words from a new message] --> B{Saved evidence hidden?}
  B -- yes --> R[New revision on the new message]
  B -- no --> C{New message's chat reads the saved claim?}
  C -- yes --> K[Keep the saved revision]
  C -- no --> R
```

## Decision

1. A claim written again with the same words, attribution, uncertainty, speaker and relationship adds no revision while
   none of its saved evidence is hidden and every chat the new evidence comes from already reads that evidence: the
   same chat, another topic of a group whose topics share memory, or another group of a project whose groups share
   memory. Readability is the one read check every reader uses.
2. Otherwise the claim follows the new evidence, as before: a chat that cannot read it, or hidden saved evidence.
3. The saved guesses a learning question lists put those resting on the messages being learned, any revision of them,
   first, as saved claims are (ADR-0372). The rest are the newest, as before; still at most 30.

## Consequences

- Participation claims keep their first revision across topics and sharing groups while it stands. Who reads a claim
  never widens: the saved evidence still decides it, and the chat that said it again reads it already.
- In a project whose groups do not share memory, a person active in two of its groups still moves the claim between
  them, so each group reads it after its own latest message.
- A message learned again sees its own earlier guesses and can revise them instead of adding a reworded copy; whether it
  does stays the model's judgment. Copies saved before this change stay until the owner retires them.
