# ADR-0510: A rebuild may read fewer days one by one

<status>
Proposed on 2026-12-26, after the count before a busy group's rebuild. Refines
[ADR-0473](0473-a-rebuild-reads-only-the-last-week-one-by-one.md) (how far back a rebuild reads one by one). Accepted once the owner
merges it.
</status>

<context>
- A rebuild reads the last seven days one by one, and what is older forty messages at a time. Each message of those days is a read
  of its own, and so is each edit and each reaction, with one to three model calls.
- How much seven days hold differs a lot. A group that writes eighty messages a day comes to over seven hundred reads, while the
  four months before them fit in about a hundred and thirty windows. The last week then takes most of the rebuild's time and money.
- While a rebuild runs, new messages wait. The owner found five hours too long.
</context>

<decision>
- **`POST /v1/tasks/rebuild` takes an optional `days`: how many last days are read one by one**, a whole number from 1 to 3650.
  Without it they are seven, as before. A number out of that range is refused with 400 `invalid_task_rebuild`.
- All that ADR-0473 says of the last seven days holds for that many. What is older goes to the scan and its reads go, a message
  with an edit of those days counts as one of them, and a reaction that only an export lists is read on its own when it was put
  in them.
- The older messages that keep their own read, whatever their age, still do: a to-do list, a reaction Nocheh received, and a
  message of someone who may not move tasks.
- The count that comes first and changes nothing takes `days` too. So the owner sees what each choice takes before anything starts.
</decision>

<consequences>
- Fewer days take less time and fewer model calls, and the list is a little less exact for the days that go to the scan, whose
  windows pass over some of what their messages tell. The look at each task that is still open makes up for part of that
  ([ADR-0498](0498-a-scan-looks-once-more-at-each-open-task.md)).
- For a quiet group it may be more days than seven, where the list is worth the time.
- Rejected: one read for a message with all its edits and reactions. Each is news of its own time, and the reader is tried on one
  piece of news at a time.
- Checks: `test/store-task-rebuild.test.ts`, `test/store-task-reads.test.ts`.
</consequences>
