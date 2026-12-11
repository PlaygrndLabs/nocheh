# ADR-0371: A refused turn says why, and a refused review runs again

<status>
Proposed on 2026-12-11, after every notes review on a running install failed with `nocheh_error` and no cause, and
each then stayed uncertain. Accepted once the owner merges it. Extends
[ADR-0183](0183-failed-native-review-without-effect-runs-again.md) and
[ADR-0344](0344-a-task-that-changed-nothing-is-not-uncertain.md).
</status>

## Context

- An isolated turn, a reply or a notes review, runs through a bridge (`security_client`) that asks the turn launcher
  for a container. The launcher refuses a turn it cannot start with a bare 503 and logs nothing. The bridge then exits
  with an error, and the agent drops the bridge's stderr.
- So a refusal before any container ran (a security binding refusal, a profile check, Docker refusing the create) was
  counted only as `nocheh_error` with no cause, and no log anywhere said why.
- A refused review left no receipt and no failed marker, so Hermes answered `ambiguous` for it. The app observed it
  until its limit and closed it as uncertain, though it never began.

## Decision

1. The launcher answers a turn it refuses before any container runs with
   `{"error":"isolated_turn_unavailable","cause":<code>}` and logs one `turn_refused` line with that cause. The cause is
   one of Nocheh's own codes, with an HTTP status where one answered: the launcher's own refusal (`profile_busy`,
   `turn_binding_mismatch`, `profile_mount_denied`, ...), the security binding's code and status
   (`one_time_key_kind_mismatch:409`, else `binding_refused:<status>`), Docker's status
   (`container_operation_failed:<status>`), `security_unreachable`, `launcher_busy` or `launch_error`. Never an
   exception message, a response body or request material.
2. The bridge writes that cause, or `launcher_refused:<status>` or `launcher_unreachable`, as its last stderr line
   and exits 1. The agent reads only that line (`child_cause`), and nothing else the child wrote.
3. A failed review records the cause with its `nocheh_error` and logs a `memory_review_failed` line; a failed reply
   logs a `turn_process_failed` line.
4. A review the launcher refused, which left no receipt and changed no note, gets its failed marker, so it is
   `failed`, not uncertain, and runs again within its attempts.

## Consequences

- The next refused turn shows its cause in the agent's log, in the launcher's log and on the review's usage row.
- A refusal that persists uses up a review's four attempts and ends it failed, as for any review that changed nothing.
- Reviews already closed as uncertain before this change stay so.
