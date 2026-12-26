# ADR-0505: Finished work opens again only when no answer doubts it

<status>
Proposed on 2026-12-25, after a check of the changes that a group's reads had made. Changes a part of
[ADR-0467](0467-a-change-counts-when-two-answers-make-it.md): how many answers a change needs. Accepted once the owner merges it.
</status>

<context>
- Two of three answers make a change (ADR-0467). When both the first and the second make it, no third is asked for.
- A finished task that stands on the list again is the wrong change that people notice most: it says that work they accepted is
  not done. In a real group 6 of 103 changes were wrong, and 3 of these 6 put finished or built work back, on a question about it
  or on an edit that said nothing new.
- An answer to such a message goes one way or the other by chance. On made-up chats most of the wrong ones had an answer beside
  them that only guessed, or saw nothing.
</context>

<decision>
- **A change that moves a finished task to a stage that is not finished needs three answers, and none of them may doubt it.** When
  the first two are sure of it, a third is asked for.
- An answer doubts it when it does not open that task again, or only guesses that it does. One that adds new work which neither of
  the others adds does not doubt it: it sees the same need, and puts it in its own way.
- A doubted change is a guess and is left out like any other. This holds for a task at any stage that ends work, done or dropped,
  and for one shown by its title alone, marked "closed".
- **Every other change takes two of three**, also one of a finished task that leaves it finished, such as its notes.
- It holds for every single read: a message, a reaction, an edit, a push or a pull request.
- History scans and looks stay as they are: they ask five answers at the same time
  ([ADR-0476](0476-a-history-scan-counts-what-three-of-five-answers-make.md)).
</decision>

<consequences>
- On 160 made-up questions, whose answers were settled by this rule and by the one before it, one finished task stays finished that
  was opened again for no reason. Two that do fall short stay finished as well, because one answer of three only guessed.
- A read that opens finished work again costs one model call more. Few reads do.
- Work that does fall short stays closed when one of the answers misses it, until the next message about it.
- Rejected: all three answers for every change. Most changes that two of three make are right.
- Rejected: no allowance for an answer that adds the need as new work. Real reopenings were lost to it.
- Rejected: a finished task never opens by a message. People do find that something is missing.
- Checks: `services/hermes/test_second_opinion.py`, `services/hermes/test_task_reads.py`, and the made-up cases `open_just_*`,
  `open_done_*` and `open_live_*` of `tools/acceptance/task_read_eval.py`, which settles its answers with the same code.
</consequences>
