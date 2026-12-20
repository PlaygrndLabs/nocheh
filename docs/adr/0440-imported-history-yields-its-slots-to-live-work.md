# ADR-0440: Imported history yields its slots to live work

<status>
Refines [ADR-0080](0080-reply-admission-and-honcho-derivation.md) and [ADR-0087](0087-live-background-admission-handoff.md).
Proposed on 2026-12-20, after a running install's live task reads took 128-256 s instead of about 20 s while a Telegram
history import read its files. Accepted once the owner merges it.
</status>

## Context

- The workflow process runs at most two domain operations at once. Reply-side families (preparation, replies, approved
  jobs) may take both; background families (memory, imports, organizing) start only when nothing else runs, so a live
  message always finds a slot (ADR-0080, ADR-0087).
- Preparation is a reply-side family because a reply waits for its message's files to be read and its secrets checked.
  Each message an import brings is prepared in the same family, and reading a file can take tens of seconds.
- During an import, a couple of hundred imported messages wait to be prepared and each asks again every 2 s. Two of them
  held both slots, and a live message competed with all of them for the next free one, so its preparation, and the reply
  or task read waiting for it, waited minutes.
- The secret check already puts an import's checks behind those for replies; the operation slots did not.

## Decision

1. Preparing a message whose origin is an import is imported history. While any live operation (a reply-side operation
   that is not imported history) asked for a slot in the last 5 minutes, imported history is admitted as background
   work: it starts only when no other operation runs, one at a time, and asks again after 10 s when refused.
2. When no live operation asked for 5 minutes, imported history may take both slots, as before. A waiting import read
   takes the slot another one frees.
3. A live operation that finds both slots taken while imported history holds one waits in the process for the first
   slot freed, up to 30 s, instead of asking the engine again behind every waiting import run. One live operation waits
   so at a time; it goes before any waiting background work.
4. Live messages, replies, approved jobs and every other reply-side operation keep both slots, as before. An event's
   origin never changes, so each process looks it up once per event; a failed lookup leaves the work where it was.

## Alternatives

- Imported history always as background work (the first version of this decision): live work never waits, but an
  import reads one file at a time all night, so a big import takes about twice as long.
- Imports keep both slots and a refused live operation marks the next free slot as its own: the refused live run asks
  again through the same engine queue as the waiting imports, and with dozens of them it came back too late. In the
  probe below, live messages' preparation still took 128-187 s.

## Consequences

Measured with a probe that runs the real admission code and engine functions on a local engine: 50 imported files of
8 s each; with chat, 8 live messages 10 s apart, each a 1.5 s preparation and a 3 s reply.

| | Live preparation | Reply | 50 files, with chat | 50 files, no chat |
|---|---|---|---|---|
| Before | median 164 s, max 211 s | median 157 s, max 168 s | 233 s | 212 s |
| Always background (alternative 1) | median 1.8 s, max 3.8 s | median 3.3 s, max 5.4 s | 516 s | - |
| This decision | median 1.8 s, max 3.8 s | median 3.3 s, max 6.9 s | 478 s | 264 s |

- A live message no longer waits behind an import's file reads: at most for one read in progress, when it is the first
  after a quiet time.
- During chat and for 5 minutes after, an import reads one file at a time and shares the background slot with memory
  work, which no longer waits for the whole import. With no chat it reads two at a time: 264 s against 212-233 s
  before in the probe, as memory work now gets its turns. An import's cost does not change.
