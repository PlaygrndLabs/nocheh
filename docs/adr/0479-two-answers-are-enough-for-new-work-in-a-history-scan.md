# ADR-0479: Two answers are enough for new work in a history scan

<status>
Proposed on 2026-12-23, after made-up chats of two weeks were built into whole lists. Refines
[ADR-0476](0476-a-history-scan-counts-what-three-of-five-answers-make.md) (what three of five answers make counts) and
[ADR-0414](0414-a-history-scan-fills-the-backlog.md) (what a history scan adds). Accepted once the owner merges it.
</status>

<context>
- A window of 40 past messages may hold sixteen changes. Each of its five answers makes most of them and leaves a few out, never
  the same ones.
- In eight lists built from one made-up chat, 339 of 360 pieces of work stood as a careful reader would have them. Of the 21 others
  10 were missing: work that one or two answers had added and three had passed over, such as a page that one person asked for and
  another took on with "ok, monday".
- The rule of three is there for slips that finish or move work that is open (ADR-0476). Work added by mistake is seen on the list
  and taken off with one press. Work that is missing is seen by nobody.
- Where the answers that added a piece of work gave it different stages, it got none and stood at the first one. A small thing that
  was fixed within the window, built to one answer and finished to another, was left to do.
- The same work was then spread among three times as much talk. The lists now also held a dinner, an evening at the cinema and a
  football match: one such plan in about 400 messages, and still one in about 670 where three answers had to agree. The instruction
  said that plans nobody decided are no task, and these were decided. New messages, each read with the chat before it, made no task
  of such a plan in 80 questions.
- Tried, and the lists were no better: answers that first say what each message tells, answers that think less, and windows of 20
  messages.
</context>

<decision>
- **New work that two of a history scan's five answers add is added**, with what both say of it. A change to a listed task still
  takes three, and what one answer alone adds stays a guess.
- **Two things speak against such work.** An answer that changes nothing at all says that the window holds no work, and then three
  must agree. And where a change that stands names one of its messages, most answers took that message for a task on the list, or
  made one task of what these two took apart.
- **New work whose answers differ on its stage is as far as more than half of them say it is at the least**, in the order of the
  project's stages: built to one and finished to another is built.
- **What people plan for their own time, alone or together, is no task.** The instruction of a scan says so in these few words,
  beside plans nobody decided, and names no kind of plan.
- Reads of new messages and of code keep their rule (ADR-0467) and their instructions.
</decision>

<consequences>
- In the first eight lists 4 pieces of work are missing instead of 10, and 342 of 360 stand right, for the same calls and time.
- In the eight lists among much talk no such plan is left. Two answers bring 16 tasks that three would not have, all of them real
  work, and none is on the list twice.
- There 330 of 360 pieces stood right with the new words in the instruction and 331 without them, and single answers saw 87.9% of
  the ends of work instead of 89.1%, both within chance. What goes wrong most is a short "done" some messages after its ask that
  fewer than three answers link to its task: finished work then stays open.
- Of the 15 new tasks in the lists among much talk whose stage was not agreed, 12 now stand at work or at review, and none further
  than its work had come.
- A project of friends or a family is about their own time, and there such a plan is the project's work. The check holds a window
  for it.
- Checks: `services/hermes/test_second_opinion.py`, and the windows `scan_own_plans`, `scan_work_lunch` and `scan_private_project`
  in `tools/acceptance/task_read_eval.py`.
</consequences>
