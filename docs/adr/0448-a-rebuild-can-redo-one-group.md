# ADR-0448: A rebuild can redo one group

<status>
Proposed on 2026-12-21, after the owner asked for one group's list to be rebuilt and checked before another group of
the same project is imported and rebuilt. Refines
[ADR-0437](0437-the-owner-rebuilds-a-projects-list-from-its-messages.md). Accepted once the owner merges it.
</status>

<context>
- A rebuild redoes a whole project: every group's tasks go to the trash and every group's messages are read again.
- Two groups can share one project, while only one of them has its history imported. The owner wants that group's
  list rebuilt and checked first, and the other group's list left as it is until its own history is in.
</context>

<decision>
- `POST /v1/tasks/rebuild` takes an optional `group`: one of the project's groups, as its scan plan lists them. With
  it, the count, the trash, the cleared to-do lists, the reads sent to be read again and the scan cover that group and
  its topics alone. The answer names the group.
- The project's other groups and a task in no group keep their tasks; their reads and lists are untouched.
- `group` must be a non-empty string (else 400 `invalid_task_rebuild`). A chat that is not one of the project's
  groups, such as a topic or another project's group, is refused with 404 `task_group_not_found`: a topic is rebuilt
  with its group.
- The same `operation_id` asked for another project or other groups is refused with 409 `task_rebuild_conflict`.
- Without `group`, a rebuild is as before.
</decision>

<consequences>
- While the group's scan runs, reads in every group still wait, as in ADR-0437. Once it ends, the group's reads,
  dated by their messages, are read before newer reads of other groups, so the other groups' updates come late until
  the rebuild is done. A rebuild is best started at a quiet time.
- Checks: a store test for a group's count, a bad or foreign group, the trash that keeps the topic's task, the other
  group's task and a task in no group, the same operation for other groups, and the scan of that group alone.
</consequences>
