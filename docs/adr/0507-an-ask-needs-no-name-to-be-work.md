# ADR-0507: An ask needs no name to be work

<status>
Proposed on 2026-12-25, after a check of the new work that a group's reads had left out. Changes a part of
[ADR-0411](0411-a-read-finds-older-tasks-and-asks-between-people.md): which asks start work. Accepted once the owner merges it.
</status>

<context>
- The instruction for new messages said that "an ask from one person to another" starts work, and that a reader is sure of what is
  "asked of someone by name". Most requests in a team name nobody: "the basket should keep its items for a week".
- A reader took such a request for a guess, and a guess is left out
  ([ADR-0433](0433-auto-update-asks-nobody-and-history-says-why.md)). Of 19 pieces of new work that a real group's reads had left
  out, 8 belonged on the list, and none of these 8 named who was to do it. The other 11 were rightly left out, 7 of them because the
  list held that work already.
- The instruction for old messages never asked for a name.
</context>

<decision>
- **An ask starts work when it needs something done later and no task covers it, also when it names nobody or only says how
  something has to be.** Its task waits on nobody until someone takes it. The reader is sure of what is asked for.
- **A finished task still covers its work.** Someone who only asks for it or about it changes nothing. It is open again when the
  message says so, such as something in it that is wrong or missing. When an open task holds what is left of that work, that one is
  changed instead.
- **When a listed task may hold the new work already, it stays a guess.**
- Ideas, wishes, opinions and plans that nobody decided start no work, as before.
- These are a few words in `tasks.auto_update`. No list of words or signs decides what an ask is.
</decision>

<consequences>
- Of 24 made-up requests that name nobody, 11 were missed before and none is now. 24 ideas, wishes, opinions and remarks still add
  nothing, and 52 messages about work that is listed or finished already change nothing wrongly.
- All of this together with ADR-0505 and ADR-0506 on 160 made-up questions: no wrong change where there were 9, and 2 missed where
  there were 17. On the 211 older ones: 5 wrong and 3 missed, where there were 3 and 3. The 2 more are of a kind that was wrong
  before too: the log of an earlier day's hours, posted in a topic of its own, takes work back from its reviewer. On 16 new logs of
  that kind it is 3 wrong with these words and 3 without.
- More of what a team says becomes a task. One that nobody wants is taken off with a green tick or a word in the group, or on the
  board.
- Rejected: to make the reader surer in general. More than half of what the group's reads left out was rightly left out.
- Rejected: the words on asks without those on finished work. Every request was taken, but some asked for work that was finished,
  and that was opened again or added a second time.
- Rejected: to show the reader, beside a message that is answered or reacted to, the work that was left out of it. Four ways to do
  that were tried on made-up chats, and each had wrong changes: an answer in words, such as "built it", moved the task of the whole
  topic instead. A request that is taken at once needs no such help.
- Rejected: to cure those logs by telling the rule on earlier times
  ([ADR-0468](0468-a-task-says-since-when-it-stands-as-it-does.md)) more firmly, where the instruction speaks of reports. None of
  the 16 took work back then, but work that was finished before somebody asked for it stayed open.
- Checks: the made-up cases `open_*` of `tools/acceptance/task_read_eval.py`.
</consequences>
