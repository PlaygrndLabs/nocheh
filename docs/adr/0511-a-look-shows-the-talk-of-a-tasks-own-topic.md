# ADR-0511: A look shows the talk of a task's own topic

<status>
Proposed on 2026-12-26, before the first looks at the open work of a group with topics. Refines
[ADR-0500](0500-a-look-shows-what-was-said-since-a-tasks-stage-was-set.md) (the talk that a look shows). Accepted once the owner
merges it.
</status>

<context>
- A look shows an open task with the five messages before a moment and the thirty after it: when its stage was set, and when it had
  its last news. They were counted over the whole group, in the order they were sent.
- In a group with topics several talks run side by side. In one such group, less than half of the next thirty messages were of the
  same topic half the time, though that topic went on.
- What became of work is mostly told a few messages later in the same talk
  ([ADR-0498](0498-a-scan-looks-once-more-at-each-open-task.md)). Talk of other topics took its place, and then no look could find
  it.
- The read of a new message is shown the chat of its own topic alone ([ADR-0438](0438-a-read-sees-the-chat-before-its-message.md)).
</context>

<decision>
- **In a group with topics each stretch of talk that a look shows is of one topic**: that of the newest message about the work at
  that moment. The messages before and after are counted in it. The group's General chat is one of the topics.
- A later message about the work that was sent in another topic brings the talk around it from there. So work that is asked for in
  one topic and reported in another is shown with both.
- Another task joins a question while its last news lies within the talk shown after the last news in each topic of the question.
  So whatever a look moves on was looked at that far in its own topic, or it comes up again.
- In a group without topics a look is as before.
</decision>

<consequences>
- What is told of work in another topic, and tied to it by nothing, is not in a look. A window of the scan shows all topics
  together, each message with its topic's name, and there such a message finds its task.
- In a quiet topic thirty messages reach further, so more tasks share a question.
- The windows of a scan stay in the order of time over all topics. In that group 95 of 100 messages had the talk of their topic in
  sight there.
- Checks: `test/store-task-imported-history.test.ts`.
</consequences>
