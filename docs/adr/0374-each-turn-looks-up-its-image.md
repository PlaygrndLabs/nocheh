# ADR-0374: Each turn looks up its image

<status>
Proposed on 2026-12-11, after the turn launcher on a running install refused every turn with
`container_operation_failed:404` (named by [ADR-0371](0371-a-refused-turn-says-why-and-a-refused-review-runs-again.md))
once a backup restarted it and an update then rebuilt the agent image. Accepted once the owner merges it.
</status>

## Context

- The launcher looked up the turn image's id once, at start, and made every turn container from that id.
- On Docker's containerd image store, a rebuild gives the image tag a new top-level id even when nothing in the image
  changed, and the old id goes. Compose keeps the agent's containers, the launcher included, because the image under
  them is the same.
- So a launcher started before such a rebuild (a backup restarts it, then `./bin/nocheh update` rebuilds) asked Docker
  for an id that no longer existed: every reply and notes review failed until the agent's containers were recreated.

## Decision

The launcher looks up the turn image's id from its tag for each turn, as it already does for a job's box. Start-up
still checks that the image exists.

## Consequences

- A rebuild of the agent image, with or without a change, never stops turns.
- Each turn makes one more local Docker call.
- A turn runs the image its tag names when the turn starts, as a box does.
