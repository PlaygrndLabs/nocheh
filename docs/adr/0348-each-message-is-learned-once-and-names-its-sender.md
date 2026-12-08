# ADR-0348: Each message is learned once, and names its sender

<status>
Accepted on 2026-12-08. A new install's long-term memory showed three faults before the owner imported two large group
histories: facts named people by their participant id (`person_…`), learned notes came back as facts about made-up
participants (`evidence_…`), and each group message was learned two or more times (one fact eleven times). Amends
[ADR-0056](0056-connected-entity-memory.md)'s separate entity evidence,
[ADR-0274](0274-people-names-everywhere-and-private-notes.md)'s name in memory records,
[ADR-0275](0275-honcho-3-6-2-and-reading-instructions.md)'s reading instructions,
[ADR-0280](0280-learned-notes-keep-their-date-and-kind.md)'s learned-note writes and
[ADR-0342](0342-a-correction-sweep-queues-only-projections-that-can-be-written.md)'s learned stage.
</status>

## Context

```
before                                              after
message ─┬─► speaker, chat session      learned     message ──► speaker, chat session    learned once
         ├─► speaker, project session   learned               project + named people join it, learn nothing
         └─► speaker, person session    learned
learned note ──► evidence_…, own session  learned     learned note ──► stays in Nocheh
```

- Honcho learns about a message's writer. A copy of the message for its project and for each person it named was
  written by the same speaker, so Honcho learned the same facts once per copy.
- A learned note (an interpretation, or the owner's correction of one) was written back as a message of its own.
  Honcho learned it again, and named it after the note's made-up participant.
- Only a People name went into a record. A person with none was known to Honcho only as `person_<hex>`.
- Honcho keeps the role a participant had when it first joined a session. A person named before they ever wrote joined
  as a subject that is never learned, and stayed so.

## Decision

1. **Once.** A message is written once, by its writer, in its chat's session (or the owner's forwards session,
   ADR-0257). The project and the people it names join that session as participants with `observe_me` on and
   `observe_others` off: nothing is learned for them from others' words, and a person named before they write is still
   learned once they do. No separate entity-evidence record or session is written.
2. **No learned notes.** Learned notes are not written to Honcho. They stay in Nocheh, and recall serves the owner's
   corrections from there as before. The correction sweep checks message writes only. A `projection:` job left from
   before only removes the note's earlier write.
3. **Named sender.** Each record of a person's or the owner's message carries `sender_name`: the People name, else the
   name their People entry shows (the Telegram name seen live). A Telegram Desktop export's contact name and the
   automatic fallback name are never used. A group calls the owner "the owner". Someone else whose name reads as "the
   owner" or as the owner's People name gets no `sender_name`. The reading instructions say to write `sender_name`,
   never the participant id, wherever a conclusion names the sender.
4. **Unchanged.** A message with no single sender (an anonymous admin's or a channel's post) keeps its own participant.
   A source written in the earlier form keeps its form and identity.

## Consequences

- A group message in a project costs one write and one learning pass instead of two or more.
- Duplicates, `person_…` names and `evidence_…` facts learned before stay until the owner replaces long-term memory
  ("Replace long-term memory"), which also resets participants stuck as subjects. "Re-learn chats" does not: it writes
  the same earlier records again.
- A person known only from a desktop import, with no People name, has no `sender_name`. Setting People names before an
  import avoids that.
- Honcho no longer holds the owner's corrections of learned notes: an earlier fact Honcho learned from the message stays
  until the owner hides it. Recall still puts the owner's correction first when a question names its subject.
- The fresh-reset acceptance names no Honcho receipt for learned recall.
