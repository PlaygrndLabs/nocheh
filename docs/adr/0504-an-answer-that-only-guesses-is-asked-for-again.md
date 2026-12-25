# ADR-0504: An answer that only guesses is asked for again

<status>
Proposed on 2026-12-25, after a check of what a group's reads had left out. Changes a part of
[ADR-0467](0467-a-change-counts-when-two-answers-make-it.md): when an answer is asked for again. Accepted once the owner merges
it.
</status>

<context>
- An answer says of each change whether it is sure. How sure it is differs from one answer to the next, as the rest of it does.
- A question was asked again only when its first answer was sure of a change. When that answer only guessed, the guess was left
  out at once. A change that most answers are sure of was lost whenever the first one happened to be the careful one.
- A first answer that is sure of a change has two more to check it. One that sees the same change and doubts it had none.
</context>

<decision>
- **An answer that sees something to change, sure or not, is asked for again.** When the second is sure of the same changes as
  the first, or neither is sure of any, the first stands and its guesses are left out. Otherwise a third is asked for, and what
  two of the three are sure of is made.
- **An answer that sees nothing to change stands alone**, as most do.
- A guess of the first answer that another one is sure of is kept once, not twice.
- History scans stay as they are. They ask for five answers at the same time
  ([ADR-0476](0476-a-history-scan-counts-what-three-of-five-answers-make.md)).
</decision>

<consequences>
- What only one answer is sure of stays out, so a doubt never becomes a change by itself.
- The saved answers to some 130 made-up cases, settled both ways many times over, miss fewer changes: 10.8 in place of 13.5 of
  1,000 questions in one set of answers, and 4.6 in place of 5.2 in another, with no more wrong ones.
- A read that left something out costs one or two model calls more. On made-up chats that is about 1 call in 100. In a real
  group 48 of 211 reads left something out, so at most a quarter of the reads there cost more.
- Rejected: to tell the reader to be surer. More than half of what the group's reads left out was rightly left out.
- Checks: `services/hermes/test_second_opinion.py`, `services/hermes/test_task_reads.py`, and every made-up case of
  `tools/acceptance/task_read_eval.py`, which settles its answers with the same code.
</consequences>
