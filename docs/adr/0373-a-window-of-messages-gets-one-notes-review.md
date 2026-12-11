# ADR-0373: A window of messages gets one notes review

<status>
Proposed on 2026-12-11, after a read-only check of a running install found a 9-photo album queuing 72 notes reviews.
Accepted once the owner merges it. Extends [ADR-0124](0124-native-review-once-per-source.md) and
[ADR-0173](0173-waiting-native-reviews-keep-their-place.md).
</status>

## Context

- A source's notes review reads the source, the message it replies or reacts to, and every other reply and reaction to
  that message (`LearningContextRepository.prepare`, up to 30).
- Telegram sends an album as one message per photo. An album sent as a reply makes every photo a reply to the same
  message, so each photo's review read the same 12 messages: the 9 photos with their screenshots' text, the message they
  answered and its 2 edits.
- ADR-0124 reviews each source once, so all 9 photos were reviewed. Each input began with its own photo, so the 9 were
  not identical, and each was 66,000 characters: 8 fragments. That made 72 reviews, about 9 times the model runs needed,
  one at a time for over an hour.
- Any group of replies to one message, each queued after the others arrived, did the same on a smaller scale.

## Decision

1. When a source is queued and has no review of its own yet, it gets none if another source's review in this
   installation generation already holds all of its messages and file texts unchanged (each prepared dependency's
   `source_id` and `value_hash`). That review counts when it started, finished or may have run, or when it waits under
   the current binding. Paused and failed reviews never count.
2. A waiting review is withdrawn before it starts when another source's review that already started or finished holds
   all of its messages and file texts unchanged. Its workflow closes as superseded. Only a started review counts here,
   so two waiting copies never withdraw each other.
3. Candidates are found by `provenance.events`, which lists every message a review reads. Reviews queued before
   provenance existed are never counted.

## Consequences

- An album sent as a reply, or a burst of replies, is reviewed once for the messages it covers, in fragments when long.
- A later reply that widens the window, or a message or file text that changed, still gets its own review.
- A covered source's own review would have read the batch's rules for a smaller batch. The covering review's batch is a
  superset, so its notes are never labelled as more the owner's own than the smaller batch's would be.
- If the covering review is later withdrawn before it runs (its source hidden, or its sender no longer allowed), the
  covered sources are not queued again in that generation.
