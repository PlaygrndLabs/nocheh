# ADR-0471: A no to a decision changes a task's notes

<status>
Proposed on 2026-12-23, after the reader left a task's notes as they were when someone disagreed with a decision in them. Refines
[ADR-0443](0443-a-decision-on-a-tasks-work-goes-into-its-notes.md). Accepted once the owner merges it.
</status>

<context>
- A decision on a task's work goes into its notes (ADR-0443). When someone said no to one that the notes give as decided, the
  reader named the task and changed nothing: nobody had decided anything new. The notes went on saying that the point was
  settled.
- The notes are what later messages are read by, and what people open to see where the work stands. A dispute that is missing
  there is found again only in the chat.
- On made-up look-alikes the reader missed it in 16 of 20 answers. It never changed anything wrongly.
</context>

<decision>
- The reader's instruction says, in general words, that a no to what a task's notes give as decided changes the notes as a
  decision does, and states its change plainly. The notes then hold both: what was decided, and who disagrees with what in it.
- What the task's stage is and who it waits on follow from the message as before. A question or a proposal in the middle of such
  a talk is still no change of its own, but for what it adds to the work.
- The history scan's instruction needs no such words: it sets a task's notes as its whole window leaves them.
</decision>

<consequences>
- With the new words the reader missed none of 30 such answers, and one of 60 over all the made-up cases on decisions
  (`decision_*` of `tools/acceptance/task_read_eval.py`). It changed nothing wrongly.
- A task's notes may change twice where a point is settled in the end: once for the no, once for the decision. History keeps both.
</consequences>
