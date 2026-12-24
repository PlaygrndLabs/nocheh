# ADR-0484: A new message is picked up at once

<status>

Proposed on 2026-12-23, after a review measured where a reply waits outside the model. Accepted once the owner merges it.
Refines [ADR-0080](0080-reply-admission-and-honcho-derivation.md), [ADR-0120](0120-loops-outside-inngest.md) and
[ADR-0440](0440-imported-history-yields-its-slots-to-live-work.md).

</status>

<context>

Between a message and the agent's first word lie three waits that do nothing:

- The app looks into the front doors' spool once a second, and publishes the work for what it found at its next look at
  the outbox, up to a second later.
- At most two operations run at once ([ADR-0080](0080-reply-admission-and-honcho-derivation.md)). A live one that
  found both places taken was sent away for 2 s, unless imported history held one. This hit 6 of 12 messages in the
  test below, as a message's own preparation and reply ask at nearly the same time.
- Each reply starts Python anew on a read-only root, twice: for the sealed turn and for the bridge to it. The image
  holds the compiled code of Hermes and its libraries, but not of Python's own library, which every start compiled
  again.

</context>

<decision>

- The app looks into the spool every 250 ms, which reads one folder. A file it has not seen starts the capture at
  once, and a capture that took something in starts the publishing at once, or once more if it is under way. A look at
  the outbox publishes 25 events, new ones first; a full one that ends with a new one starts the next at once. An
  event that the engine accepted but has not received is sent again every 30 s, as before, and never starts the next
  look: with a long queue in the engine such looks would follow each other without a pause. The one-second looks stay:
  they retry what failed, at the pace of before, and find what a look missed. The new look, `arrivals`, joins the
  paths of ADR-0120 that run outside Inngest, for the reason `capture` does.
- A live operation that finds both places taken waits in the process for the first one free, whoever holds it, up to
  30 s. One waits at a time, as with imported history before; the next is still sent away for 2 s. One that waits when
  the app stops is refused, not started.
- The agent's image compiles Python's own library too, and the build fails if it did not.
- The first two go together: a faster look alone makes the two operations of a message meet more often, and with the 2 s
  pause it made replies slower.

</decision>

<consequences>

Measured with a local work engine, a secret check of 1.5 s and a scripted agent, 12 messages each:

| | Before | After |
|---|---|---|
| Message written to the agent asked, median | 3.8 s | 2.1 s |
| The same, longest | 5.9 s | 2.2 s |
| Messages sent away for 2 s | 6 of 12 | 0 of 12 |
| Python up with the turn's modules | 2.03 s | 1.43 s |
| Python up with the bridge's modules | 0.25 s | 0.06 s |

- A reply comes about 2.5 s sooner. The model's own time does not change.
- The agent's image grows by 22 MB, and its health checks use less processor time.
- A waiting live operation keeps one of the worker's eight places for up to 30 s, as it could during an import before.
- A reply's stage timings count that wait as part of the step that waited, not as a pause before it.
- Checks: a look tells of each file once and not of one that stays because it failed; a woken stage runs at once, once
  more after a run under way, and never after shutdown; twelve messages written at once are captured and all their
  work published well before the next interval, while 120 events that are sent again wait for that interval, also when
  more work is asked for in the middle of a look; a live operation takes the freed place before memory work, only one
  waits, and one that gave up, or that waits when the app stops, never runs.

</consequences>
