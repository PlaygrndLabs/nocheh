# ADR-0435: The reader reads like a teammate

<status>
Proposed on 2026-12-20, after the owner asked that the tracker work a task's state out from the messages, as a person
who read the chat would, with no rule for one case in its instruction and no fix by hand. Refines
[ADR-0395](0395-tasks-follow-what-the-groups-say.md), [ADR-0414](0414-a-history-scan-fills-the-backlog.md)
and [ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md). Accepted once the owner merges it.
</status>

<context>
- A read finished a task for a feature's improvements from a demo video of the feature's first version. The reader was
  shown the task's title and state only, nothing of what its work was, so it guessed.
- Each problem met so far added a rule for that case to the reader's instruction (reports of built work, asks between
  people, meetings, answers, ticks). The owner wants no such rules: a person reading the chat works these out from
  the messages, and the agent should too.
- A to-do list item in one language and the listed task for the same work in another were read as two pieces of work.
</context>

<decision>
- A task's notes say what its work is. Each task a read or a scan is shown in full carries its notes, at most 400
  characters, when it has any (`AutoTask.notes`). The reader writes notes for each task it adds, and writes them again,
  whole, when a message changes what a listed task's work is: at most 1000 characters, in the title language when the
  owner chose one. Notes a person wrote or last rewrote are never replaced by a read (`AutoTask.notes_kept`: the newest
  history entry that made the task or rewrote its notes was not Nocheh's); empty notes in an answer change nothing.
  A change of notes is an ordinary change: it has its history entry, with Undo, and Updates shows its start.
- The answer has two more fields, `notes` and `item` (`ANSWER_FORMAT`); an answer kept from before reads them as ''.
- In a to-do list read, an item with no task whose work a listed task covers, in any language, is that task: the change
  names the task and `item` the item's id ("n1"). The item stands for that task from then on (`task_checklists`), and
  no second task is added for it.
- `tasks.auto_update` and `tasks.scan` are rewritten as general judgement, the same in both: read like a careful
  teammate who read every message; keep one task per piece of work, found in any language before one is added; a
  message changes a task only as far as it says, and a task is finished only when the messages say its work, as its
  title and notes describe it, is done; someone saying their part is done, in words, a tick or a reaction, hands the
  task on to whoever acts next as the task, the stages and the workflow note show; `waits_on` is who must act now; an
  agreeing reaction is a yes; something agreed that is still to happen stays open with its day as `due`; be sure of
  what a message states plainly. The rules for single cases are gone, the tick rule of ADR-0433 among them. How one
  team works stays only in its group's workflow note ([ADR-0413](0413-each-group-has-a-learned-workflow-note.md)).
- `tools/acceptance/task_read_eval.py` (66 cases) also asks scan questions, counts how many new tasks came with notes,
  and holds look-alikes of the cases met: `list_tick_on_anothers_list`, `demo_of_the_feature`, `improvements_done`,
  `ask_with_details`, `list_item_is_a_listed_task`, `scan_review_then_demo`, `scan_talk_only`, `scan_covered_work`.
  None of them is named in the instruction. It ships only with no wrong change in three rounds on the production model.
</decision>

<consequences>
- Tasks Nocheh adds from now on carry notes, so later reads, and the owner, see what each one is. A task added by hand
  without notes gets them only when a message adds to its work; a rebuild from the messages gives every task its notes.
- A read's question grows by at most 400 characters per task shown in full, usually much less.
- A reading mistake is fixed by what the reader is shown or by a general sentence, never by a sentence naming the case.
- Checks: store tests for notes written, shown, kept when a person wrote them, and for an item that names a listed
  task; Hermes tests for the answer format; the real-model eval before merge.
</consequences>
