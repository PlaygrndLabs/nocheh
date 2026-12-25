# ADR-0499: Work that people already use is finished

<status>
Proposed on 2026-12-25, after an evaluation of made-up messages. Extends
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) (tasks follow what the groups say) and
[ADR-0459](0459-the-owner-says-how-a-project-works.md) (the owner says how a project works). Accepted once the owner merges it.
</status>

<context>
- An owner can write that work which is posted in the chat is only built, and that a merge or a sign ends it. A read took that to
  the letter. "The newsletter went out this morning" and "the new order list is live since last night" say nothing of a merge, so
  such a task went to review, where it stayed: nobody writes later that it was merged.
- The looks at open tasks had the same gap, and an instruction that names it closed it there
  ([ADR-0498](0498-a-scan-looks-once-more-at-each-open-task.md)).
- People who read such a message take the steps before it as done. Nobody can use what was not put out.
</context>

<decision>
- **The instruction for new messages says that work is finished once the people it is for have it or can use it**: the steps before
  that, such as its review and merge, are behind it, though nobody wrote of them. Work that is only put up to be tested is not
  there yet.
- Whether people have the work is the reader's to find in the message. No code and no list of words decides it, and the
  instruction names no sign, no person and no kind of work.
- The rest stays. A task is finished only when its whole work is done, so a first part in use does not end it. The owner's words
  on how the project works go first: where they say that work ends later, such as after a test by one person, it does.
- A history scan's own instruction stays as it is: the looks that follow it find such ends.
</decision>

<consequences>
- A team that puts work out before its review has it finished at that moment. The owner's text can say otherwise.
- Checks: the `work_*` and `look_in_use` cases of `tools/acceptance/task_read_eval.py`.
</consequences>
