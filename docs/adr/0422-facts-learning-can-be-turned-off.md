# ADR-0422: The owner can turn Facts learning off

<status>
Extends [ADR-0380](0380-learning-gets-memory-notes-then-makes-one-cached-call.md) and
[ADR-0418](0418-learning-checks-what-it-took-before-saving.md); changes no default. Proposed on 2026-12-18, after an
assessment of what still reads Nocheh's own learned layer, so that a trial can show whether long-term memory alone is
enough before anything is removed. Accepted on 2026-12-24 after a four-day trial with it off on the company install.
</status>

## Context

- Every new message is learned twice: long-term memory (Honcho) writes its own notes, and Nocheh's learning call, with
  its check, saves Facts, People facts and "Remember?" cards.
- Replies read long-term memory only. Facts learned automatically never enter a reply's context; only Facts the owner
  wrote do. Facts reach the agent mainly through notes reviews, which read them as rules learned in a place.
- On the same real messages, Facts were wrong about as often as long-term memory's notes, and Nocheh's learning cost
  four to eight times what long-term memory's own learning cost.
- Removing the layer cannot be undone cheaply. A switch lets the owner compare replies and notes with and without it on
  real traffic, and turn it back on at once.

## Decision

1. One owner setting, `memory_facts_learning.enabled`, on by default: "Learn Facts and People facts" on Memory › Facts,
   saved at once under its revision (`GET`/`POST /v1/memory/facts-learning`, owner only).
2. Off, a new message is still written to long-term memory. Its long-term memory step then completes with the note
   `facts_off` and asks no learning question: no Facts, People facts, claims or "Remember?" cards come from it.
3. Off, a learning job that an authorization epoch stopped is not asked again. A job already queued when it was turned
   off finishes as before.
4. Off, every notes review reads only the rules the owner wrote. Leaving out the others is not counted as left out for
   the owner's label, since it does not depend on whose messages the review reads.
5. Facts, People facts and cards saved before stay as they are: the dashboard shows them, the owner can correct or retire
   them, and the owner's own Facts still join recall.
6. Turned on again, new messages are learned as before. Messages that arrived while it was off are not learned later.

## Consequences

- Off costs nothing for learning beyond long-term memory's own notes.
- Off, no new "Remember?" card is offered, so a person first named while it is off is not suggested for People.
- The recall link between related people, built from People facts, stops growing while it is off.
- Whether to remove the layer is a later decision, made on what the trial shows.
