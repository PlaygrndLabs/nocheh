# ADR-0355: Memory reads name people, not participant ids

<status>
Proposed on 2026-12-08. After a full "Replace long-term memory" on a new install, 72 of 80 Honcho facts still named
their person `person_…`, although every record carried `sender_name`. Extends
[ADR-0348](0348-each-message-is-learned-once-and-names-its-sender.md) and
[ADR-0274](0274-people-names-everywhere-and-private-notes.md); keeps [ADR-0225](0225-member-safety-rules.md) (no peer cards).
</status>

## Context

- Nocheh's Honcho participant for a person is `person_` and the People entry's id.
- Honcho's learning prompt (v3.6.2, `src/deriver/prompts.py`) puts Nocheh's reading instructions first, then says:
  "Write `{peer_id}` as the subject of every observation about this peer". The last word wins, so a fact reads
  "person_3f… prefers tea" whatever `sender_name` says. Its summaries and answers name people the same way.
- Honcho has no display name for a participant, and peer cards stay off.

## Decision

```
Honcho read ─► text with person_<id> ─► People name ─► Nocheh's reader (agent, dashboard)
```

1. Every text a memory read gives back (context summary and representation, profile, answer, each listed or hidden
   fact) has each `person_<id>` replaced, at read time, by that person's name (`namedParticipants`,
   `src/memory/named-participants.ts`), and `nocheh_assistant` by "Nocheh". Honcho keeps its text as it is.
2. The name (`memoryPeopleNames`, `src/stores/entities.ts`), the same for every reader, since a People name is public:
   - the owner's own entry: "the owner", as group memory already calls the owner;
   - anyone else: the name their People entry shows, the owner's choice or the Telegram name it follows;
   - "a person" for the automatic fallback name (it holds the account's id), for someone else's name that reads as the
     owner's, and for an entry that is gone. A merged entry is named by the one it was merged into.
3. An answer in a set format (learning results) stays as Honcho gave it: code reads it.
4. A failed name lookup leaves the text as it was, and is logged as `memory_participant_names_failed`.

## Consequences

- Facts, summaries and answers name people, and a rename shows at the next read with no re-learn.
- Honcho's own search and answers still reason over participant ids; the answers Nocheh reads back are named.
- The forwards-and-files participant keeps its id: its block's header says what it is.
