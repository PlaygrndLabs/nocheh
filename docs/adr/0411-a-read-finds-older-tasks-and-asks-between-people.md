# ADR-0411: A read finds older tasks, catches asks between people and marks a task as alive

<status>
Proposed on 2026-12-18, after an owner said the tracker misses work: an ask from one teammate to another became no
task, and a like that settled a meeting time read as no answer. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) and
[ADR-0410](0410-quiet-tasks-wait-in-a-backlog.md). Accepted once the owner merges it.
</status>

<context>
- Auto update (ADR-0395) added a task only when a message clearly started work, and its instruction listed questions
  among the messages that change nothing. An ask between people ("talk to them and tell me", "set a meeting") is
  phrased as a question or a request, so it added nothing, and nobody was shown that it waits on someone.
- A read was shown at most 60 tasks. In a project with more, a message about an older task could only add a second
  task for the same work.
- A reaction was read with the message it is on, but the instruction did not say that agreeing with a proposal
  answers it.
- A read could not set a day, so "by Friday" was lost.
- A task people talk about without changing it went quiet and moved to the backlog (ADR-0410).
</context>

<decision>
- The instruction (`tasks.auto_update`) gains general reading rules, none of them a team's own workflow:
  - An ask from one person to another that needs something done later starts work: one task, titled with what is
    asked, waiting on the person who must act. Several small asks about one piece of work are one task. An ask the
    messages already answer, and a small favour done on the spot, add none.
  - An answer to an ask changes its task. A reaction that shows agreement on a message that asks or proposes
    something is a yes from the person who reacted.
  - A change may set `due`, a day as YYYY-MM-DD, when the message names a day or a deadline. The question carries
    `today`, the owner's day with its weekday, to work a spoken day out from. Storage takes only a real calendar day.
  - A message plainly about a listed task that changes none of its fields is answered with that task and an empty
    `set`.
- A read is shown the project's other tasks by title alone (`other_tasks`), past the 60 it gets in full: up to 240
  more, newest change first, within a fixed share of the question. It changes one of them by its id like any task. A
  to-do list item finds its task among them too.
- A sure change that leaves a listed task as it is marks the task as touched (`TaskRepository.autoTouch`): its
  `updated_at` moves, so it stays on, or returns to, the current part of its list. Nothing else changes, the task's
  history gets no entry and the read's row lists no change.
- The answer's schema and the kept answer gain `due`; an answer kept before the field existed reads without it.
</decision>

<consequences>
- An owner who edited `tasks.auto_update` keeps their text: their reads get the new fields in the question and may
  answer `due`, but follow the new rules only once the owner takes them into their text.
- More messages add a task than before. A change the reader is unsure of still waits in Tasks › Updates, one message
  still adds at most two tasks, and a follow-up nobody touches moves to the backlog like any task.
- A question grows by the other tasks' titles, at most about a third of its size limit.
- The real-model check (`tools/acceptance/task_read_eval.py`) holds cases for asks, answers, a like as a yes, due
  days, older tasks found by title, and talk that changes nothing.
- Checks: `test/store-task-reads.test.ts`, `services/hermes/test_task_reads.py`,
  `tools/acceptance/task_read_eval.py`.
</consequences>
