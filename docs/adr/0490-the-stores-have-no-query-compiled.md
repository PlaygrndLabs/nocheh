# ADR-0490: The stores have no query compiled

<status>
Proposed on 2026-12-24, from a trial of a rebuild at the size of a year of chat. Accepted once the owner merges it.
</status>

<context>
- PostgreSQL compiles a query (JIT) when it estimates a high cost for it. A sub-select is charged once for each row it may be
  asked for, whether it is ever run or not. A page of tasks asks for each task whether a to-do list holds it, so from about 60
  tasks on its estimate was high enough.
- In the trial, with 804 tasks in one project and 314 of them open, the group's pinned list took 4.1 seconds to read. Nearly all
  of it was compiling: the slowest query ran for 2 milliseconds and was compiled for 1.7 seconds. The worker reads that list every
  15 seconds, and the board and the members' app read the same pages.
- The count of background work on Health once had the same trouble, and its query was written anew for it. The next query like it
  would have been found the same way, by someone waiting.
- PostgreSQL 19 has JIT off by default, because its costing "has been determined to be unreliable"
  ([release notes](https://www.postgresql.org/docs/19/release-19.html)). In version 18, which Nocheh runs, it is on.
</context>

<decision>
- **The connections of Nocheh's services to its three stores turn JIT off.** No query changes, nor the plan PostgreSQL picks for it.
- Set-up and maintenance commands, the workflow engine and the memory service keep PostgreSQL's own setting.
</decision>

<consequences>
- The same pinned list is read in 30 to 60 milliseconds.
- A query that goes through very many rows may take somewhat longer than before. These connections end every query after 15
  seconds, so none of them is made for that.
- Check: `test/store-bootstrap.test.ts`.
</consequences>
