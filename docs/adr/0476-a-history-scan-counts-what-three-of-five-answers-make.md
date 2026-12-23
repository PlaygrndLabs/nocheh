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
  after that person said that theirs means something else. Other words in the instruction moved such slips from one case to another.
- When two of three answers decide, a slip that one answer in ten makes passes once in 36 windows of its kind.
- A window's answers are asked for at the same time, so more of them cost money, and hardly any time.
- One call that failed, for a busy provider or an answer out of shape, failed its window, which then waited at least five minutes
  to be asked again.
</context>

<decision>
- **A history scan asks for five answers, and a change to a listed task counts when three of them make it**, each field with the
  value that three of them give.
- **New work counts when three of them make it**, and each of its fields takes the value that most of those who make it give.
- **An answer that fails has no say.** What most of the others make counts, as long as three are left. With fewer, the window is
  asked again later, as before.
- **The changes are made in the order of the messages they name**, so a task ends as the last message leaves it, whichever answer
  named which change first.
- Every other read keeps its one to three answers (ADR-0467): most messages change nothing, and each is read with a week of its chat.
</decision>

<consequences>
- A slip that one answer in ten makes passes once in about 115 windows of its kind instead of once in 36, and one that one answer
  in twenty makes once in about 860 instead of once in 140. A right change that an answer now and then misses is lost less often
  too.
- A window costs five calls instead of three. The card of a history scan and the count before a rebuild say so: five for a window,
  one to three for a read.
- What most answers misread stays wrong, whatever their number. Only better words or more context help there.
- Asking until all agree would take longer with each window that holds several pieces of work, and counting only what all five
  make would lose more of the right changes than it stops wrong ones.
- Checks: `services/hermes/test_second_opinion.py`, `services/hermes/test_task_reads.py`, and the windows of past messages in
  `tools/acceptance/task_read_eval.py`, asked as the product asks them.
</consequences>
