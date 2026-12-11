# ADR-0367: A card press that changes nothing moves no epoch

<status>
Proposed on 2026-12-11, after a read-only check of a running install found that two taps, in the same second, on a
two-day-old add card's project button each moved the guard epoch and the second started a full Honcho and memory
review sweep (about 300 review runs), although the group was already in that project. Accepted once the owner merges
it. Keeps [ADR-0253](0253-only-the-owner-adds-nocheh.md) (each press acts on the group as it is then) and
[ADR-0149](0149-only-owner-changes-hold-honcho.md).
</status>

## Context

- The add card's Move to and No project buttons run one owner command each. `writeAssignment` always writes the next
  revision, and an owner command always moves the guard epoch and asks for a Honcho and a memory review sweep.
- A card keeps its buttons when the edit that removes them is lost, so an old card can still be pressed. A double tap
  sends two presses, each its own command.
- A press that puts the group where it already is changes no one's reach, yet it paid for a full sweep.

## Decision

```
press Move to P / No project ──► (guard lock) group already in P / in none? ── yes ──► receipt only: no write, no epoch, no sweep
                                                                             no  ──► move, archive empty card project, epoch +1
```

1. The press reads the group's assignment inside its owner command, under the guard lock. When the group is already
   assigned to the pressed project, or already in no project for No project, the command writes nothing and its
   receipt keeps the current epoch and holds no memory.
2. `OwnerCommands.run` takes `epoch` as a check of the change's result as well as a flag, for commands that can find
   nothing to change.
3. The answer and the card edit are the same as for a move, so the owner sees where the group is.

## Consequences

- An old card or a double tap costs nothing when it changes nothing; the second tap of a double tap on another project
  finds the group already there, so a double tap is one move.
- A press that does move the group still moves the epoch and starts the sweep, as before.
- Turn off on a group already off still moves the epoch; it goes through the shared chat state command and is left as
  it is here.
