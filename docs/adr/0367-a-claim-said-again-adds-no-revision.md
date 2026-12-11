# ADR-0367: A claim said again adds no revision

<status>
Proposed on 2026-12-11, after a read-only check of a running install found project participation claims at 125 to 161
revisions, every one with the same words. Accepted once the owner merges it. Extends
[ADR-0358](0358-a-repeated-message-adds-no-new-fact-or-claim.md).
</status>

## Context

- Code writes a "participates" claim for the speaker of every learned message in a project chat, resting on that
  message. A claim's revision was skipped only when its words and its evidence were both unchanged, so each new message
  added a revision with the same words.
- A model claim put a date in its predicate, so each dated statement became a claim of its own.

## Decision

1. A claim written again with the same words, attribution, uncertainty, speaker and relationship adds no revision when
   its saved evidence is none of it hidden and sits in the same chats as the new evidence. The saved evidence stays.
2. Owner corrections are unchanged. Evidence from another chat, or saved evidence that was hidden, still makes a new
   revision, so who can read the claim follows the new evidence, as before.
3. The learning prompt says a predicate names a kind of fact that stays true over time, never a date, time, amount or
   other changing detail, which belongs in the content.

## Consequences

- A busy project's participation claims keep their first revision while their evidence stands.
- A claim's evidence names where it was first said in a chat, not where it was said last.
- An owner prompt saved before this change keeps its old wording until the owner resets it.
