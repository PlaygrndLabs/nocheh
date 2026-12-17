# ADR-0405: A to-do list in a project's group is read as tasks

<status>
Proposed on 2026-12-17, after the owner said the tracker follows everything a group does about its work, Telegram
to-do lists included. Extends [ADR-0395](0395-tasks-follow-what-the-groups-say.md) (what auto update reads and how
many changes one message may make) and builds on
[ADR-0354](0354-a-to-do-list-holds-its-title-and-items-as-text.md). Accepted once the owner merges it.
</status>

<context>
- A team kept its work in Telegram to-do lists: one list whose title says what a tick means (whose turn is next), and
  dated lists that are edited as the order changes. Auto update read a list only as one block of text, at most five
  changes and two new tasks a message, so a list of six items could not become six tasks.
- A tick or an untick comes as a notice with no text (ADR-0354), so auto update left it unread. Ticks moved no task.
- An edit of a list comes as the whole list again. Read as text, it does not say which item was added, reworded or
  taken off, and a reworded item no longer looks like its task.
- A tick does not mean "finished" in every team. In a hand-over list it means "the next person's turn".
</context>

<decision>
```
list posted ────────────► every item ─┐
list edited ── compare ─► added / renamed / removed ─┤
tick notice ────────────► ticked / unticked, by whom ─┼─► the model, with the title ─► changes ─► tasks
add notice ─── compare ─► added ─┘                        (one per item, item ↔ task kept)
```

1. Auto update gives the model a to-do list as its title and items, in place of text. An item carries whether it is
   ticked, who ticked it when Telegram says so, and the task it stands for: the task an earlier read kept for it, else
   the only task (or the only open one) titled with the item's own words. An item with no task carries a short id
   (`n1`) to add its task by.
2. What the sender just did is marked on the item (`now`): `ticked` or `unticked` from the tick notice, which names
   who did it; `added` and `renamed` from comparing an edit with what the last read kept; tasks whose items an edit
   took off are listed as `removed`. A list never read before is read whole, like a new list (`posted`), whichever
   update shows it first; a notice carries the list itself and still marks what was just done. In a list read before,
   only an item the update is about carries an id to add its task by, so a tick on one item adds no task for another.
3. The model decides what each mark means. The instruction (`tasks.auto_update`) tells it to follow what the list's
   title or an earlier message says a tick, an untick or a removal means for the team, and otherwise: a ticked item
   is finished, an unticked one is open again, a renamed item renames its task, a removed item changes nothing. No
   meaning of a tick is written in code.
4. A new task for an item (`n1`) is titled with the item's own words by storage, never the model's, and is added once
   per item. A list read may change one task per item, up to 30, the most a Telegram list holds; the limits of an
   ordinary message (5 changes, 2 new tasks) do not apply to it. A plain `new` in a list read that is titled with the
   words of an item that has no task counts as that item's task; any other `new` is dropped, since a list brings no
   new work but its items.
5. Storage keeps, per list (`task_checklists`: group or topic, message), a digest of each item's words and the task it
   stands for, and when the update it last read happened. It keeps no words of the list. An update of a list older
   than the one last read is left unread (`list_read_newer`).
6. Each real act is read once: an edit that changed no item's words (a tick's own edit) and an add notice whose items
   an edit already brought are left unread (`list_unchanged`), with no model call.
7. Everything else of ADR-0395 holds: only the owner's and active members' updates count, the secret check reads the
   list's words before the model does, a change the model is not sure of waits on the Updates tab, and each change is
   Nocheh's own in the task's history, where it can be undone.
</decision>

<consequences>
- A list of any length becomes one task per item, and ticking moves the task with no message to Nocheh.
- A team whose list title states its own tick rule gets that rule; a list with no rule gets "ticked is finished".
- A reworded item keeps its task. An item taken off the list leaves its task as it is unless the list says what
  removal means.
- A to-do list posted before this decision has no kept state. Its first edit, tick or added item reads it whole:
  its items find their tasks by title, and the unticked ones with none get one.
- An untick's own edit does not say who unticked; only the notice does, so ticks are read from notices alone.
- The real-model check (`tools/acceptance/task_read_eval.py`) holds list cases in English and Persian, with and
  without a tick rule in the title.
- Checks: `test/store-task-reads.test.ts`, `tools/acceptance/task_read_eval.py`.
</consequences>
