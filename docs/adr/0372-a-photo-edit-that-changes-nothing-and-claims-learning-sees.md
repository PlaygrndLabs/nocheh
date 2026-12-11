# ADR-0372: A photo edit that changes nothing, and the claims learning sees

<status>
Proposed on 2026-12-11, after a read-only check of a running install found People claims repeated under other labels:
three from photo messages "edited" with nothing changed, one from two messages learned one after the other. The same
edits also sent a day-old screenshot to Honcho again as new, which drew conclusions with the wrong date. Accepted once
the owner merges it. Extends [ADR-0365](0365-an-edit-that-changes-nothing-leaves-memory-alone.md),
[ADR-0358](0358-a-repeated-message-adds-no-new-fact-or-claim.md) and
[ADR-0366](0366-learning-sees-saved-guesses-and-never-writes-over-an-unseen-claim.md).
</status>

## Context

- Telegram sent edits of photo messages a day after they were sent. Only the edit time and each photo size's `file_id`
  differed; `file_unique_id`, sizes and everything else were the same. A `file_id` can change between updates of the same
  file, so ADR-0365 counted these as real edits: each was written to Honcho again and learned again.
- The learning question lists the newest 30 saved claims about the people and projects here. The project had about
  107, so the claims those very photos had given were not listed, and the model saved them again under other labels.
- The list was made when the question was prepared. Two messages prepared together, then learned one after the other
  (ADR-0366), each missed the claim the other saved.

## Decision

1. When ADR-0365 compares an edit with the revision before it, `file_id` values are left out; `file_unique_id` still
   tells one file from another.
2. The saved claims a learning question lists put first those resting on the messages being learned, any revision of
   them, then the newest, at most 30 as before.
3. The list is read again when the question is asked, as saved guesses are (ADR-0366).

## Consequences

- An edit that only re-sends the same files leaves memory alone: no new write, date or learning.
- A message learned again sees the claims it gave before, whatever else was said since about the same people.
- A claim repeated in other words from an unrelated message still rests on the model following the prompt.
