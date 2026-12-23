# ADR-0475: A tick on a to-do list is shown as its sign

<status>
Proposed on 2026-12-23, after a tick someone put on their own list item was read as "built" where the owner had written that a
tick means done. Extends [ADR-0406](0406-a-to-do-list-in-a-group-is-read-as-tasks.md) (to-do lists) and
[ADR-0459](0459-the-owner-says-how-a-project-works.md) (what the owner's words say of a tick holds on a list too). Accepted once
the owner merges it.
</status>

<context>
- A to-do list reached the reader as its items, each `done`, true or false, with who did it. The owner's words, and a team's own,
  speak of the sign people see: "when anyone puts a green tick on its message".
- On a message that sign comes as what it is, a `reaction` of "✅"
  ([ADR-0460](0460-a-read-sees-the-reactions-on-a-groups-messages.md)), and is read as those words say. On an item nothing showed
  it. The instruction said that what is written of a tick on a message holds for one on an item, and the reader still took `done`
  for the report of someone who built their part. The same words send that to a review.
- More words did not help. Three other wordings of the instruction left 22 to 47 of 164 answers wrong or unsure, against 25 as it
  was.
</context>

<decision>
- **A ticked item has `tick`, "✅", and who put it** (`ticked_by`, `ticked_by_person`) where Telegram says so, in place of `done`.
  An item nobody ticked has no `tick`. `now` still says what the sender just did to an item.
- It is the same wherever a list is shown: as the new message, in the chat before it, as the message someone answers or reacts to,
  and in a history scan.
- The two instructions name the field and change in nothing else. What a tick means is still written nowhere in them, nor in the
  code: the list's title, what the team said or the owner's words tell it. The sign only lets the reader find them.
</decision>

<consequences>
- On made-up lists where someone ticks an item of their own, one answer each, 25 of 164 answers were wrong or unsure before, and
  none of 180 are now, live and in old history. Lists whose title or whose team gives a tick another meaning are read as before.
- A question gets a little shorter, as an item nobody ticked says nothing of it.
- Checks: `test/store-task-reads.test.ts`, and the made-up cases `list_*`, `short_text_list_*`, `short_text_scan_list*` and
  `project_text_scan_list_hands_on` of `tools/acceptance/task_read_eval.py`.
</consequences>
