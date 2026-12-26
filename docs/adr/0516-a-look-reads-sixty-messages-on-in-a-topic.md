# ADR-0516: A look reads sixty messages on in a topic

<status>
Proposed on 2026-12-26, before the first looks at the open work of a group with topics. Refines
[ADR-0500](0500-a-look-shows-what-was-said-since-a-tasks-stage-was-set.md) (how far a look shows the talk) and
[ADR-0511](0511-a-look-shows-the-talk-of-a-tasks-own-topic.md). Accepted once the owner merges it.
</status>

<context>
- A look shows an open task with up to thirty messages after its stage was set, and as many after its last news. In a group with
  topics these are messages of the task's own topic (ADR-0511).
- A topic is often about one feature for weeks: several pieces of its work are asked for in a row, and what became of the first one
  is told after a long talk on the others.
- In one such group the open work of three topics was compared with the chat before any look at it. Of 14 tasks that the chat says
  something else of, a look would have shown the message that says it for 10, and for two of the four that had ended. Three of
  the four messages that it would not have shown came 35 to 41 messages after the last news.
</context>

<decision>
- **In a group with topics a look shows sixty messages of the topic after each of the two moments**, in place of thirty.
- The rest stays: the five messages before, the eight after each later message about the work, the room of a question, and how many
  tasks share one.
- A group without topics keeps thirty. There all talks stand in one line, a look with many more messages found few ends
  ([ADR-0492](0492-the-last-words-on-open-work-are-read-alone.md)), and thirty is what its looks were tried with.
</decision>

<consequences>
- In that group a look now shows the message for 13 of the 14 tasks, and for all four that had ended. The number of questions
  stays, and the middle one grows from 78 messages to 147.
- What is told later than that is shown when it answers a message about the work or stands on one, as before. Otherwise the task
  stays open.
- To be shown a message is not yet to act on it: the changes that the first looks at a group make are compared with the chat.
- Rejected, counted on the same tasks: a question for each task with all of its topic's talk since, which takes more than twice as
  many questions and shows no more; a hundred messages, which show no more either; and ten or twenty more messages with the words of
  the task's title, which show none of the missing ones.
- Checks: `test/store-task-imported-history.test.ts`, where one task's last news comes sixty-five messages after another's.
</consequences>
