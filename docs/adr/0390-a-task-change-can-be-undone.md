# ADR-0390: A task change can be undone, and an earlier version restored

<status>
Proposed on 2026-12-16, as the first step of a status tracker for a workspace's groups: tasks will be updated
automatically from group messages, so a wrong update has to be easy to take back. Extends
[ADR-0167](0167-tasks-like-a-notion-table.md) (a task's history) and [ADR-0265](0265-member-mini-app.md) (the members'
app). Accepted once the owner merges it.
</status>

<context>
- A task's history (`owner_task_activity`) says who changed what, with the old and new value of the fields it shows.
  Notes, tags, columns, people, links and attachments are only marked as changed, so history alone cannot put them back.
- The owner asked to see a task's change history and to undo a change or go back to an earlier version, as a page
  history does, with each entry saying whether a person or Nocheh made it.
</context>

<decision>
- Every history entry written by a task change also keeps `before`: what the change replaced, stored as the request
  that puts it back (`{title}`, `{status}`, `{properties: {column: old value or null}}`, the earlier list of people,
  links or attachments, and so on). `before` never leaves the store.
- **Undo** puts back what one entry replaced. It is refused while a later entry changed any of the same fields
  (409 `task_changed_since`): undo that one first, or restore a version.
- **Restore** takes the task back to how it was right after an entry: what every later entry replaced is put back,
  the oldest winning. It is refused when a later change kept nothing (409 `task_version_unavailable`).
- A move to another list or under another task changes who sees the task, so it keeps nothing and is never put back
  here. Entries written before this decision keep nothing either. Making a task is not undone; the trash does that.
- Reminders are not part of a version: one may already have been sent. A reminder change neither goes back nor
  stands in the way.
- A put-back is an ordinary change by whoever asks: the same checks, the same revision check, one new history entry
  marked `undone: {mode, entry}`, which can itself be undone. What was kept may no longer fit (a status or column
  removed since, a person gone): that answers 409 `task_version_unavailable` and changes nothing.
- Owner: `POST /v1/tasks/:id/revert` with `operation_id`, `expected_revision`, `activity` (the entry's id) and `mode`
  (`undo` or `restore`). A task's detail marks each history entry with `undo` and `restore` booleans.
- Members' app: `POST /tasks/:id/revert` with `expected_version` in place of the revision. A member reaches only
  entries from when the task joined the board, and only when everything put back is a field a member sets and a
  column the page shows; an assignee, an owner-only column or a message attachment stands in the way. A read-only
  member gets 403 as for any write.
- The same request sent again answers as it did the first time.
- Chats and the agent read history as before, without the marks.
- A task's history is ordered by the entry's number. It was ordered by that number as text, which put entry 10
  before entry 9.
- Dashboard and members' app: each history entry offers Undo and Restore this version when it can. The dashboard asks
  before a restore, and both wait while the task form has unsaved edits.
</decision>

<consequences>
- A wrong change, by a person or by Nocheh, is one tap to take back, and the take-back is in the history too.
- History rows grow by what each change replaced; notes and attachment lists are the largest.
- Undoing "done" on a repeating task reopens it but leaves the next copy that finishing made.
- A portable export carries `before` with the rest of the history table, so an imported task can still be undone.
- Checks: `test/store-task-history.test.ts`, `test/store-member-app.test.ts`, `test/member-app-contract.test.ts`,
  `test/dashboard-pages.browser.mjs`.
</consequences>
