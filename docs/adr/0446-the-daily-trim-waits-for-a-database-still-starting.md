# ADR-0446: The daily trim waits for a database still starting

<status>
Refines [ADR-0107](0107-daily-workflow-history-retention.md). Proposed on 2026-12-20, after a running install's
first trim pass following a restart found the engine's database still recovering and skipped it for a day. Accepted
once the owner merges it.
</status>

## Context

- The retention worker runs one pass when `nocheh-db` starts, then one every 24 hours (ADR-0107). Each store it
  trims is reached with its own connection; a store it cannot reach is logged as `unavailable` and waits for the next
  pass.
- After a restart, a large database can take minutes to recover before it takes connections. On a running install the
  engine's database (8.5 GB) refused connections for the whole first pass, so its history was not trimmed until a day
  later, and again after every slow restart.

## Decision

1. A connection the retention worker cannot open is tried again every minute, up to 15 times, before that store is
   logged as `unavailable` for the pass.
2. A pass that fails after it connected (a delete that runs too long) is not tried again; it waits for the next pass,
   as before.

## Consequences

- A restart no longer costs a day of trimming when a database recovers within 15 minutes.
- A store that stays down holds the pass's later stores back by up to 15 minutes; they are trimmed after it.
