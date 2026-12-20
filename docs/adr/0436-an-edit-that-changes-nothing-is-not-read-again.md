# ADR-0436: An edit that changes nothing is not read again

<status>
Proposed on 2026-12-20, after a read-only check of a running install found Telegram sending edits of group messages up
to two days old with nothing changed in them, which auto update read as new messages. Refines
[ADR-0395](0395-tasks-follow-what-the-groups-say.md). Accepted once the owner merges it.
</status>

<context>
- Within five minutes Telegram sent ten edits of one member's older messages. Each was the message as it was before but
  for its edit time; a few also differed in their files' ids or in the message they quote. Why Telegram sent them is
  not known.
- Memory already passes over such an edit ([ADR-0365](0365-an-edit-that-changes-nothing-leaves-memory-alone.md),
  [ADR-0372](0372-a-photo-edit-that-changes-nothing-and-claims-learning-sees.md)). Auto update read each one as a new
  message, at model cost: one added a task from a question answered long before, and two moved another task back and
  forth between waiting and in progress.
</context>

<decision>
- A read of an edit compares the edited message with the version before it, the newest earlier update of the same
  message. When the two are the same but for the edit time, the files' ids (`file_id`) and the message it quotes
  (`reply_to_message`, `quote`, `external_reply`), which change when that other message is edited, the read is skipped as
  `edit_unchanged`, before any model call.
- An edit that changes the message's words, its to-do list, its files or anything else of its own is read as before.
- What such edits changed before stays, each change with Undo; a list built again from the messages reads them again
  and skips them.
</decision>

<consequences>
- An edit that changes nothing costs nothing and moves no task.
- A real edit still has the whole message read as it is now.
- Checks: a store test that an edit with nothing changed is skipped with no model call and that a reworded edit is read.
</consequences>
