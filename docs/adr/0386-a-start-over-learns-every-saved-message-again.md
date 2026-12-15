# ADR-0386: A start-over learns every saved message again

<status>
Proposed on 2026-12-15, before cleaning an install whose memory holds wrong Facts, repeated claims and noisy notes from
earlier learning bugs. Extends the fresh start from the archive and [ADR-0292](0292-chat-notes-carry-into-new-guard-epochs.md)
(notes kept across owner changes). Accepted once the owner merges it.
</status>

<context>
- The owner wants memory learned once more under today's rules, without losing saved messages, chats, members, People,
  projects, cards or schedules.
- A fresh start from the archive replaces only the memory engine's workspace. Nocheh's own Facts and People claims stay.
- Finished learning is reused when its inputs match. The inputs leave out the workspace, so after a fresh start every
  saved message would reuse its old result and learn nothing new.
- Retiring an item as the owner, as the dashboard does, makes the owner's version authoritative: learning may never write
  that Fact or claim again.
</context>

<decision>
- `GET /v1/memory/longterm/start-over` says what a start-over takes back: how many current Facts and People claims memory
  learned by itself, and how many saved messages it would learn again. Nothing changes.
- `POST /v1/memory/longterm/start-over {expected_revision, operation_id, keep_notes?}`, owner only:
  - takes back every current Fact and People claim whose author is not the owner, and no imported Fact: a retired
    revision under the same automatic author, in one owner command that moves the guard epoch once and asks for no sweep;
  - then fresh-starts from the archive with `relearn_facts`, which sets `memory_engine_connection.relearn_from`. Learning
    finished before that time is never reused;
  - `keep_notes: false` also starts every chat's Hermes notes empty. Notes are kept by default.
- The operation id names both steps, so running the same request again after a cut-off changes nothing twice.
- `./bin/nocheh memory start-over` shows the plan; `--commit` runs it; `--empty-notes` empties the notes.
</decision>

<consequences>
- Saved messages, chats, members, People and their names and private notes, projects, cards, schedules and everything
  the owner wrote or corrected stay.
- Every saved message is learned again, at the cost of one learning run each. Until it is, memory knows less than before.
- A taken-back item learned again gets a new revision of the same Fact or claim.
- The dashboard has no button for it yet.
</consequences>
