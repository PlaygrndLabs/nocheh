# ADR-0474: A message stays in memory when its earlier text leaves

<status>
Proposed on 2026-12-23, after a correction sweep on a running install took a message out of long-term memory that no one
had changed or removed. Accepted once the owner merges it. Extends
[ADR-0365](0365-an-edit-that-changes-nothing-leaves-memory-alone.md) and
[ADR-0461](0461-memory-survives-a-removal-and-an-outage.md); repairs a consequence of
[ADR-0462](0462-a-reaction-or-a-hide-asks-again-only-for-its-own-messages.md).
</status>

<context>
- Memory writes only the last revision of an edited message. A correction sweep that meets the write of an earlier one
  takes it out, and left it to that last revision's own learning to write the message (ADR-0357).
- An edit that changes nothing is no revision (ADR-0365). An edit already learned can become one later. A reply carries a
  copy of the message it answers; when that message is removed for good, the copy is cut to its ids in every revision of
  the reply (ADR-0405), and an edit that differed only there then equals the original. This is what happened on the
  install. An edit learned before ADR-0365 is the other way.
- The edit's write had replaced the original's. The original is the last revision again, so the edit's write counts as an
  earlier text, and the original's own learning ended long ago.
- Taking the edit's write out then left the message with no write at all. Until ADR-0462 the archive pass that followed
  each sweep asked for every message memory did not hold, and so brought it back unseen. A hide asks for no such pass any
  more.
- A replaced session lost such a message as well. It asked for the message by the edit's id, and an earlier text is never
  written again.
</context>

<decision>
1. A sweep that takes an earlier text out asks, in the same transaction, for its message to be learned again.
2. An `ingest:` job reads the message it names as it is now, by its last revision. So a sweep, a replaced session and a
   removal ask by the write that leaves, whichever revision it holds.
</decision>

<consequences>
- Such a message leaves memory for a few minutes and is learned once more, at the cost of one message. Its facts may be
  worded differently.
- An edit that still waits to be learned is asked for twice. The second ask finds the first one's writes and learning.
- A message lost before this comes back with the next archive pass, which follows a change of access, consent, sharing or
  settings.
- Checks: a store test repeats the install's case, an edited reply to a message that is removed for good; another does it
  for an edit learned before ADR-0365, for a sweep and for a replaced session.
</consequences>
