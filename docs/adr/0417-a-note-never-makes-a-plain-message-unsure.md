# ADR-0417: A workflow note never makes a plain message unsure, and a built report is not done

<status>
Proposed on 2026-12-18, after the real-model check of the task read instruction (50 cases, three runs each: no wrong
change, five misses). Refines [ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md),
[ADR-0413](0413-each-group-has-a-learned-workflow-note.md) and
[ADR-0415](0415-one-waiting-change-per-task-and-reported-work.md). Accepted once the owner merges it.
</status>

<context>
- When a message plainly said something the group's workflow note did not foresee, the model followed the message
  but left the change unsure, citing the note.
- A question asking for news on a listed task was read as changing nothing, so the task was not kept current.
- A report that someone built something was sometimes put straight at done, although the stages had a review step.
</context>

<decision>
- `tasks.auto_update`: the workflow note says how the team usually works, not a rule; it never makes a change the
  message states plainly unsure.
- A question asking for news on a listed task is plainly about it: the task is returned with no field set, sure.
- A report that someone built or added something puts its task at the step between working and done when the
  stages have one, unless the message says the work is finished, merged or accepted, or the note says that report
  finishes it.
- `tools/acceptance/task_read_eval.py`: the two report cases also fail when the new task is put at done or dropped.
</decision>

<consequences>
- The wording is general: what a team's steps are still comes from its stages and its note.
- Checks: the real-model check on the same 50 cases.
</consequences>
