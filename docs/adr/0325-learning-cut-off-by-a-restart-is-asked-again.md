# ADR-0325: Learning cut off by a restart is asked again

<status>
Accepted on 2026-11-29 while checking the dev install's memory work after
[ADR-0324](0324-a-notes-review-stopped-at-its-budget-is-done.md). Extends
[ADR-0176](0176-stopped-learning-is-asked-again.md).
</status>

<context>
- A source's learning job is renewed under a newer epoch when it never started (`pending`, no open workflow) or
  failed with a code that may work again (ADR-0176).
- A live reload on 2026-11-28 16:52 UTC stopped one job mid-run. Its row stayed `running`, its workflow closed as
  superseded at the next epoch, and renewal skipped it, so that message's learning would never run again.
- Separately, one job failed 21 times with `learning_operation_conflict`: its first attempt staged two versions, and
  another job made a newer revision of one of the same entries before this one could activate, so every retry asked
  for a different expected revision under the same operation. It was renewed at a later epoch, and the new job
  finished (about 14 hours later). That path is unchanged here: renewal already recovers it, and no learning is lost.
</context>

## Decision

Renewal also asks again for a source's newest job that is `running` while no workflow of it is open. A running job
with an open workflow is left to run, as before.

## Consequences

- The job cut off on 2026-11-28 is asked again at the next epoch on the dev install: one more learning query for one
  message.
- The old `running` row stays as history; only the newest job of each audience counts.
