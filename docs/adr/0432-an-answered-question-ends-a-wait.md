# ADR-0432: An answered question ends a wait

<status>
Proposed on 2026-12-19, after a task on a live install stayed waiting on the person who had already answered.
Refines [ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md). Accepted once the owner merges it.
</status>

<context>
- A builder asked someone questions, and the read set the task to wait on that person. The answer came, and the builder
  agreed to it, but both reads changed nothing: the instruction moved a task only when a message named a new stage or a
  new person, so the task kept waiting on someone who owed nothing.
</context>

<decision>
- `tasks.auto_update`: a task that waits on someone only for an answer or a decision waits no more once a message gives
  that answer, or the person who asked takes one as settled. The read sets who it waits on back to whoever does the work
  next, usually the person who asked, moves it back to the stage of that work when its stage only says it waits, and is
  sure of it, also when the answer is in an earlier message and the new message only accepts it. The rule names no
  words, team or stage.
- `tools/acceptance/task_read_eval.py`: cases `answer_ends_wait` and `answer_ends_wait_fa` (56 cases).
</decision>

<consequences>
- A question and its answer no longer leave a task stuck on the person who answered.
- Checks: the real-model check on the 56 cases.
</consequences>
