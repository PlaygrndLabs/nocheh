# ADR-0463: A notes review that runs again is not a failure yet

<status>
Proposed on 2026-12-22, after a running install told its owner several times that notes reviews had failed with an empty
answer, while every one of those reviews finished a few minutes later. Accepted once the owner merges it. Extends
[ADR-0324](0324-a-notes-review-stopped-at-its-budget-is-done.md) and
[ADR-0344](0344-a-task-that-changed-nothing-is-not-uncertain.md); repairs the log lines of
[ADR-0163](0163-chat-conversation-carries-into-new-guard-epochs.md),
[ADR-0168](0168-superseded-epoch-profiles-are-removed.md),
[ADR-0184](0184-text-the-secret-check-always-declines-is-hidden.md),
[ADR-0371](0371-a-refused-turn-says-why-and-a-refused-review-runs-again.md) and
[ADR-0387](0387-a-quiet-epoch-waits-for-a-running-notes-review.md).
</status>

## Context

- A notes review has an input budget of 48,000 prompt tokens over all its calls (ADR-0240). Hermes stops it between two
  calls once that is used up, and reports the open tool round as `pending_tool_result`. When no note had changed, Nocheh
  counted the try as failed with that code, and the owner read "the model stopped after a tool call without answering".
- So that text means "the budget is gone", whatever used it up. On nearly full notes the model can ask for changes that
  do not fit, or that name no note, until then. After a refused change it can also give empty answers, which Hermes asks
  again for until then. With a scripted model, only a review that used its whole budget ended this way.
- Nocheh runs such a review again by itself, up to four tries (ADR-0183). On the install, all 135 reviews of two days
  finished: 129 on the first try, 5 on the second, 1 on the third. Each failed try still made a problem notice.
- Nothing said what had used up the budget, so which of the two it was on the install is not known. ADR-0387 logs a line for a review that did not finish, but no such line was
  ever in the log. The agent sends everything printed in its process to `/dev/null`, since Hermes may print a secret,
  and Nocheh's own code-only lines went there too.

## Decision

1. A review stopped at its input budget with no note changed has its own reason, `input_limit`, not `empty_answer`. That
   includes one that gave only empty answers until then, which Hermes calls completed and Nocheh took as done.
2. The app tells the agent whether a try is the last one (`final_attempt`). An earlier try that ended with `input_limit`
   counts as stopped, not failed, so the owner gets no notice. The last one is a failure: "reached its input limit
   without saving a note, and won’t run again". So is a last try that a safety change stopped ("stopped before
   finishing"), which counted as stopped on every try before (ADR-0220). Every other failure still counts at once, since
   the owner may have to act, such as on a refused key.
3. Nocheh's own log lines go through `agent_log.line`. It writes to the log the process started with; everything else
   printed in the agent process still goes to `/dev/null`. A turn's own process keeps its stderr as it is, since its
   parent reads the last line.
4. `memory_review_unfinished` also carries counts: `calls`, their `prompt_tokens`, `note_calls` (calls that asked to
   change notes) and `refused` (changes the memory tool refused). Calls above `note_calls` gave an answer or nothing.
   The app logs `native_review_ended` for a review with no try left, whatever ended it.

The budget stays at 48,000. The new counts show whether refused changes use it up, which would be the reason to change it.

## Consequences

- A notice about a notes review now means its work was given up, or that the provider or Nocheh failed.
- The agent's log gains `memory_review_failed`, `memory_review_unfinished`, `turn_process_failed`, `note_step_failed`,
  `secret_check_declined`, `profile_notes_not_carried`, `profile_history_not_carried` and `profile_not_pruned`, which it
  was meant to have. They hold codes and counts, never content.
- A review whose last start was lost never ran, so no run of it is counted. Only the app's `native_review_ended` line and
  its skipped task say so, as before.
- Usage rows of earlier days keep their `empty_answer` counts.
