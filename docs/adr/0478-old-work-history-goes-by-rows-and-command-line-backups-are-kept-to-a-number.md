# ADR-0478: Old work history is removed by rows, and command-line backups are kept to a number

<status>
Refines [ADR-0111](0111-complete-workflow-history-retention.md). Replaces, for backups the command line names itself, the
rule of [ADR-0187](0187-daily-automatic-backups.md) that backups started by hand are never removed; its other rules
stand. Proposed on 2026-12-23, after a check of a running install's databases and disk. Accepted once the owner merges
it.
</status>

## Context

- The daily pass (ADR-0107) removed the engine's `spans` and `history` 2,000 runs at a time, each batch in one statement
  of at most 60 seconds. It found them by grouping the whole table. A run holds a few spans on an everyday day, and
  hundreds on a day of heavy work, such as an import.
- Measured on a copy of the engine's schema with 5 million made-up spans and 3 GB of memory: 100,000 everyday runs went
  in 74 seconds. With one heavy day of 5,500 runs of 680 spans each, the fourth delete hit the limit and ended the pass.
  Every later pass meets the same runs first, so the history stays and grows from then on. The log said only
  `unavailable`.
- `./bin/nocheh backup` writes to `data/backups/<time>`. Nothing ever removed those. An install that backs up before each
  update held ten after three days, 24 GB, more than its databases.
- System › Health › Storage showed the databases and the state folder, about a third of the disk in use there: no free
  space, no command-line backups, and the automatic ones only as the folder `admin`.

## Decision

1. `spans` and `history` are removed by rows. The pass walks the runs that began before the cutoff once, in the order of
   their ids (the engine's run ids begin with the time), 50 at a time, counts each run's rows, and deletes idle runs
   together up to about 5,000 rows a statement. A run with any newer row keeps all of its rows, as before. The other
   tables are pruned as before.
2. The log line of a store a pass did not finish carries the database's error code, so a timeout can be told from a
   database that is down.
3. After `./bin/nocheh backup` made a backup it named itself, only the newest of those stay, the new one counted, as many
   as automatic backups (`NOCHEH_BACKUP_KEEP`). Such a backup says so in its manifest (`rotates`). Never removed: one made
   with `--output` or from Back up now, one made before this change, one renamed since, a folder without a manifest, and a
   link. A backup being written has another name until it is whole, so it is never counted or removed. A rehearsal with a
   state folder of its own neither counts nor removes any. A backup that can't be removed is named in the terminal and tried
   again after the next backup.
4. Health › Storage starts with the disk: free and total space, when it was measured, and what uses it: databases,
   automatic backups, command-line backups, backups the owner started, other local files, and everything else.
   `./bin/nocheh storage` says the same.

## Consequences

- The pass gets through the same heavy day, in many short statements instead of a few long ones. It runs in the
  background for longer, some 3,000 rows a second on the test machine, and pauses 0.2 seconds after each delete.
- Command-line backups made before this change stay until someone deletes them.
- To keep a command-line backup for good, give it a name with `--output`, or rename its folder.
- One setting holds for both kinds, also while automatic backups are off. A second number is not needed until someone
  wants the two to differ.
- Removed rows are used again by new ones; the files on disk don't shrink.
