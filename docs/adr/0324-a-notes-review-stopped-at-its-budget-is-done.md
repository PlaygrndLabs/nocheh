# ADR-0324: A notes review stopped at its budget is done

<status>
Accepted on 2026-11-29 after a live test's problem notice said "Memory notes: 1 task ended with an uncertain result
(88 so far)". Extends [ADR-0240](0240-notes-reviews-get-room-to-retry-on-full-notes.md) and
[ADR-0183](0183-failed-native-review-without-effect-runs-again.md); keeps
[ADR-0124](0124-native-review-once-per-source.md)'s never-relaunched rule.
</status>

<context>
- Hermes stops a notes review at its input budget between model calls, so the last call's memory writes have landed.
  Its finalizer then sees the run end on a tool result and fails it as `pending_tool_result`. Hermes's own forks call
  this `budget_exhausted`, not an error, with the fork's token counter as the witness
  (`agent/plugin_session_fork._outcome`).
- Nocheh took it as a failed review. When the notes had changed, the review's receipt stayed `running`, the app
  observed it eight times as uncertain, closed it uncertain for good and told the owner. On 2026-11-29 one review
  (notes 09:22 UTC) ended this way; its note was saved.
- The other 87 of the 88 were workflows closed uncertain on 2026-10-28 and 2026-11-11 whose reviews later finished
  under a newer workflow (70) or were removed as superseded (17). All 31 of their sources have a finished review.
  The count still held them, so each new uncertain review read as a growing backlog.
</context>

## Decision

1. **A review Hermes stopped at its input budget right after a tool result is told apart.** `native_review` reports
   `budget_stopped` when every run that did not finish failed with `turn_exit_reason` `pending_tool_result`, was not
   interrupted, and had used its whole budget by Nocheh's own count (every prompt token, ADR-0240). Any other failure
   still fails the review.
2. **It is done when it changed the notes**, with a `done` receipt, so it is never left uncertain. **It failed when it
   changed nothing**, and runs again as before (ADR-0183, at most four attempts). Its usage counts as a finished
   review.
3. **An uncertain review's workflow counts as uncertain only while its review is still uncertain and no later workflow
   of the same review exists.** Otherwise `workflow_observations` shows it as `completed` when the review finished,
   else `skipped`. Only that view changes: the workflow registry keeps its rows as they closed, so System › Work,
   Health and the problem notices count what is still uncertain.

## Consequences

- No review runs more often, and no note changes: only the label of a stopped review and the count of old ones.
- After the pull, the uncertain count on the dev install drops from 88 to 1 (the 2026-11-29 review, which stays
  uncertain since its outcome was recorded before this change). The notice's line may then show as cleared.
- A review stopped at its budget may have meant to write more; it is not run again, as before, since a rerun could
  write its notes twice.
