# ADR-0476: A history scan counts what three of five answers make

<status>
Proposed on 2026-12-23, after the check asked its made-up windows of past messages many times each. Refines
[ADR-0467](0467-a-change-counts-when-two-answers-make-it.md) (when a change counts) and
[ADR-0473](0473-a-rebuild-reads-only-the-last-week-one-by-one.md) (a scan asks for its answers at the same time). Accepted once
the owner merges it.
</status>

<context>
- A history scan writes months of work into a list with nobody watching. A slip there finishes a task that is open, and stays
  unseen among hundreds of right changes.
- In the hardest made-up windows one answer in ten or twenty makes the same slip, such as reading someone's tick by the owner's text
  after that person said that theirs means something else. Other words in the instruction mostly moved such slips from one case to
  another. On such a sign it had said two things in two places: go by the owner's text, and, further on, by what is from later.
- When two of three answers decide, a slip that one answer in ten makes passes once in 36 windows of its kind.
- A window's answers are asked for at the same time, so more of them cost money, and hardly any time.
- Within a window a task often moves twice, and one message may ask for several things. One answer names each step, another only
  the last one. Matched in the order in which each answer lists its changes, an earlier step took the place of the last one, and the
  votes for the last one were counted apart.
- Storage took a second change of one task from the same window for the first one made again, and dropped it. A task that was
  built and then finished within one window stayed unfinished.
- What counts and what is a guess come back to storage as one list. Storage refused a list of more than 30 changes, and one with a
  change out of shape. A busy window went over that at each try, and after five tries the whole scan ended as failed. Storage also
  took at most ten new tasks from a window and dropped the others, and a list that starts empty finds more than that in its first
  windows.
- One call that failed, for a busy provider or an answer out of shape, failed its window, which then waited at least five minutes
  to be asked again.
</context>

<decision>
- **A history scan asks for five answers, and a change to a listed task counts when three of them make it**, each field with the
  value that three of them give.
- **New work counts when three of them make it**, and each of its fields takes the value that most of those who make it give.
- **What is most alike goes together first** when the changes of several answers are matched, so an answer that names one more
  step, or one more thing that a message asks for, still has its say on the rest. This holds for every read.
- **A window may make up to 40 changes, 20 of them new tasks.** The guesses after them are only counted, however many, and a change
  out of shape is left out alone.
- **An answer that fails has no say.** One that failed within seconds, as a busy provider refuses it, is asked for once more after
  five. What most of the others make counts, as long as three are left. With fewer, the window is asked again later, as before.
- **The changes are made in the order of the messages they name**, each one from where the one before it left the task, so a task
  ends as the last message leaves it, whichever answer named which change first. Several changes of one task in one answer are
  all made, in a read too.
- **The instruction of a scan says one thing about a sign**: a reaction or a tick means what the newest words on it say, in the
  owner's text or in the messages. It still names no sign and no meaning. It also says in one sentence that an ask waits on the
  person asked until they answer, and then on whoever does the work.
- Every other read keeps its one to three answers (ADR-0467): most messages change nothing, and each is read with a week of chat.
</decision>

<consequences>
- A slip that one answer in ten makes passes once in about 115 windows of its kind instead of once in 36, and one that one answer
  in twenty makes once in about 860 instead of once in 140. A right change that an answer now and then misses is lost less often
  too.
- In 1,500 made-up windows with five uneven answers each, 79 of 6,030 tasks ended elsewhere or did not move when the closest
  changes were matched first, and 371 when they were matched as listed.
- A window costs five calls instead of three. The card of a history scan and the count before a rebuild say so: five for a window,
  one to three for a read.
- Where someone had said what their own sign means, 4 of 60 single answers still went by the owner's text, and none of 240 with one
  sentence on it. Where a thumbs-up said yes to someone's offer, 3 of 40 named the one who agreed as the one to do the work, and 3
  nobody. Now 8 of 120 name nobody, and none the wrong person.
- What most answers misread stays wrong, whatever their number. Only better words or more context help there.
- Asking until all agree would take longer with each window that holds several pieces of work, and counting only what all five
  make would lose more of the right changes than it stops wrong ones.
- Checks: `services/hermes/test_second_opinion.py`, `services/hermes/test_task_reads.py`, `test/store-task-rebuild.test.ts`, and the
  windows of past messages in `tools/acceptance/task_read_eval.py`, asked as the product asks them.
</consequences>
