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
  no second task is added for it. A "new" that names an item with no task in `item` is that item's task, as one
  titled with the item's words is.
- A new task has nothing to keep, so each field a change filled describes it, whether `set` lists it or not: a reader
  that filled who a new task waits on, but listed only its title and notes, lost the wait. A filled field that names
  nothing is left out and costs the change nothing. A list item's task keeps the item's words as its title unless the
  owner chose a title language, and a suggestion's task keeps its own title unless `set` names `title`.
- `tasks.auto_update` and `tasks.scan` read like a careful teammate who read every message, and keep the general
  rules they had: what a task is; one task per piece of work, found in any language before one is added; reports and
  asks as work; an answer or a decision given, or something a person was to confirm, ends a wait and the task goes
  back to whoever works next, also when the person waited on says they gave it already; what people say about their
  own work and answers is plain, even when the reader does not see it; an agreeing reaction is a yes; something agreed that is still to happen stays open with
  its day as `due`; work promised for later moves nothing; and when to be sure. They add: a message is read by what
  each task is, its title and notes, and a task is finished only when the messages say its work, as they describe it,
  is done; someone saying their part is done, in words or with a tick, hands the task to whoever still has a step on it
  when the workflow note or the messages show one, such as a review, and otherwise finishes it; the workflow note
  says how the team usually works, so a message saying this time went otherwise, such as a step done by someone else
  or the work finished without it, wins; notes come with a change, never in place of it. A first wording that dropped those general rules and tied the hand-on to the stages
  alone made reads unsure in plain cases and sent ticks to review with no note asking for it. No sentence names one
  kind of message, such as a demo or a first version. How one team works stays only in its group's workflow note
  ([ADR-0413](0413-each-group-has-a-learned-workflow-note.md)).
- `tools/acceptance/task_read_eval.py` (68 cases) also asks scan questions, counts how many new tasks came with notes,
  counts a sure change that only writes a listed task's notes as never wrong by itself (it says what the work is),
  and holds look-alikes of the cases met: `list_tick_on_anothers_list`, `demo_of_the_feature`, `improvements_done`,
  `ask_with_details`, `list_item_is_a_listed_task`, `already_answered(_fa)`, `scan_review_then_demo`, `scan_talk_only`,
  `scan_covered_work`.
  None of them is named in the instruction. It ships only with no wrong change in three rounds on the production model.
</decision>

<consequences>
- Tasks Nocheh adds from now on carry notes, so later reads, and the owner, see what each one is. A task added by hand
  without notes gets them only when a message adds to its work; a rebuild from the messages gives every task its notes.
- A read's question grows by at most 400 characters per task shown in full, usually much less.
- A reading mistake is fixed by what the reader is shown or by a general sentence, never by a sentence naming the case.
- Checks: store tests for notes written, shown, kept when a person wrote them, for an item that names a listed
  task, and for a new task's filled fields; Hermes tests for the answer format; the real-model eval before merge.
</consequences>
