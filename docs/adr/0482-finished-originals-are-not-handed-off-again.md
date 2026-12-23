# ADR-0482: Finished originals are not handed off again

<status>

Proposed on 2026-12-23, after a check of the database's load on 99,000 made-up messages: an idle install spent two
thirds of every second handing off messages that were finished long ago. Accepted once the owner merges it. Refines the
`reconciliation` path of [ADR-0120](0120-loops-outside-inngest.md).

</status>

<context>

Once a second the app walks 100 more originals of the archive and hands each off to the work that follows a capture:
intake, chat records, reactions, workflow requests, files. The walk finds an original whose hand-off was lost, such as
one captured while the control database was away, and starts over at the end. Nearly every original was handed off when
it came in, so nearly every write changed nothing: 1,526 statements and 0.67 s for each 100 originals, without end. The
walk also wrote back the publication records of closed work that the clean-up of old work history had removed.

</context>

<decision>

- One statement tells which of the 100 originals are finished: the intake is ready and the hand-off is recorded, both for
  this very original; its chat records are written, where its kind has them, since those can fail alone; and each of its
  files is listed. The rest of a hand-off commits with its record. The walk hands off only the others.
- After a start every original is handed off, as before, until one full walk is done: the rest of the walk that was
  under way, then a whole one. So a kind of work that an update brings reaches the originals from before it, also where
  restarts come one after another. No version has to be kept for that, and none can be forgotten.
- An original whose record names other content is not finished: it fails the walk as before, and the log says so
  each second.
- A repeated request for a workflow writes its publication record only together with the workflow's own record.
- The walk keeps its pace of 100 originals a second.

</decision>

<consequences>

- A pass costs 6 statements and 8 ms instead of 1,526 and 0.67 s, on the same 99,000 messages. After a start the old
  cost comes back until a full walk is done, 17 to 33 minutes there.
- A lost piece is found as soon as before: within one walk.
- A kind of work that is added to the hand-off reaches old originals at the next start. One that can fail alone, as chat
  records can, needs its own condition in the check.
- Checks: a live message, one with a file, a reaction, a poll batch and an imported message cost a finished walk nothing
  of their own; each lost piece is written by the next walk, for its original only; an original captured alone is handed
  off; other content fails the walk; publication records that the clean-up removed stay removed.

</consequences>
