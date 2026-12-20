# ADR-0443: A decision on a task's work goes into its notes

<status>
Proposed on 2026-12-20, after a replay of real group messages showed the reader missing a decision to hold work back
from a release. Refines [ADR-0435](0435-the-reader-reads-like-a-teammate.md). Accepted once the owner merges it.
</status>

<context>
- Each task's notes say what its work is (ADR-0435). The reader set them when a message added a detail or dropped a
  part, but a decision on when the work comes, such as holding it back from a release, was read as no change: the
  reader named the tasks with `"set": []`, which only marks them as alive and leaves no history, or wrote the notes
  with `"sure": false`, which is left out.
- On made-up look-alikes of the real messages, the reader missed such a hold in 19 of 20 reads. A requested detail
  that no one was named for was read right in 10 of 10, so the other real miss of the replay did not come from the
  wording.
</context>

<decision>
- The reader's instruction, in general words only: notes hold the details and decisions given; a message that changes
  what a task's work is or when it comes, such as a new detail, a part added or dropped, or the work held back or put
  off, sets its notes, which is more than a sign that the task is alive; and a decision on a task's work is a change
  stated plainly, to be sure of.
- The eval gets four cases, a detail added to work being built and a hold on two tasks in review, each in English and
  Persian, all made up. A wanted change of notes alone is met by a change that writes them; a touch without notes
  does not meet it.
- The history scan's instruction is unchanged.
</decision>

<consequences>
- Real-model eval on the candidate (Haiku, 79 cases, week window, 3 rounds): 78, 79 and 79 right, no wrong change, the
  four new cases 12 of 12, and no earlier case lost.
- A decision on a task now leaves a history entry with the message and its reason, as every change does (ADR-0433).
</consequences>
