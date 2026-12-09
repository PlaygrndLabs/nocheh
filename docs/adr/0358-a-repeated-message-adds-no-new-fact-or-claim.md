# ADR-0358: A repeated message adds no new fact or claim

<status>
Proposed on 2026-12-09, after a read-only check of a running install found one sentence posted four times in a topic
saved as four Facts and four People claims, and one claim saved seven times under seven labels. Accepted once the owner
merges it. Extends [ADR-0082](0082-evidence-based-learning-deduplication.md) (learning deduplicated by evidence) and
[ADR-0056](0056-connected-entity-memory.md) (People claims); keeps [ADR-0257](0257-learned-memory-names-its-source.md).
</status>

## Context

- An explicit fact or convention is keyed by its scope, kind, subject and the message it rests on, so each message
  stating it keeps its own entry. A re-post is another message, so the same rule became a second, third and fourth
  Fact under the same subject. Learning had shown the model the earlier Facts as rules, and it restated them anyway.
- Rules that share a subject but differ in wording read as a conflict with no text, so the re-posts also blurred the
  rule they repeated.
- A People claim is keyed by its subject, predicate and object. The model chooses the predicate freely and never saw the
  claims already saved, so each new message about the same request restated a claim under a new label: one request
  became seven claims, two pairs of them word for word.
- An automatic revision of a Fact starts a guard epoch and a memory refresh; a claim's revision starts neither.

## Decision

```
new explicit Fact ──► same scope + kind group + subject as an active Fact from another message,
                      readable in this chat, and not named in conflicts? ── yes ──► not saved (the Fact stands)
new People claim  ──► same subject + object + words as a readable saved claim? ── yes ──► not saved
learning question ──► entities.claims: newest saved claims about the people and projects here (at most 30)
```

1. Before saving a new explicit Fact or convention, learning looks for an active Fact in the same scope and kind group
   (a convention goes with meanings, as rules group them) under the same subject, case aside. One this chat reads as a
   rule, resting on another message or written by the owner, means the new one repeats it: it is not saved and the job
   points at the existing Fact. When the model names that Fact in `conflicts`, the new one is a change and is saved as
   before. The check reads the database at run time, so two re-posts learned at once still end with one Fact.
2. The learning question lists, as `entities.claims`, the newest active People claims (at most 30) about the speaker,
   the participants, the owner, the people and projects mentioned and the chat's project, with every piece of their
   evidence readable in this chat. They change as learning goes, so like waiting cards they stay out of the context
   hash and never make a finished message learn again, and they are the first thing trimmed when a question is too long.
3. The prompt says to leave out an interpretation a rule already says and a claim a saved one already makes, even in
   other words; to cite a changed rule in `conflicts`; and to write a changed claim with that claim's exact subject,
   predicate and object, which revises it in place.
4. A model claim whose words (compared without case, punctuation or a few filler words) match a readable saved claim
   about the same subject and object under another predicate is not saved.
5. Inferred facts, Honcho's own conclusions and the code's participation and mention claims are unchanged.

## Consequences

- A re-post or a restatement leaves Memory as it was: no new Fact or claim, no epoch and no memory refresh.
- Paraphrases of a claim rest on the model following the prompt; only same-subject Facts and word-for-word claims are
  caught by code.
- A repeat's message is not added as evidence of the Fact or claim it repeats. If the message the Fact rests on is later
  hidden, the Fact goes with it, though the repeat still says it.
- An owner prompt saved before this change keeps its old wording until the owner resets it.
- Duplicates saved before this change stay until the owner retires them; nothing here removes them.
</content>
</invoke>
