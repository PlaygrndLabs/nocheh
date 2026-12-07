# ADR-0345: Warn before the disk or memory runs out

<status>
Accepted on 2026-12-07. The owner runs Nocheh on a small machine and asked that Nocheh check memory and disk and
report when they are nearly used up. Extends the problem notices of
[ADR-0313](0313-problem-notices-are-off-by-default.md) and the backup disk checks of
[ADR-0229](0229-encrypted-off-site-backup-copies.md).
</status>

## Context

- Nocheh knew about the disk only when a backup or off-site copy had to be skipped, which is already too late.
- Nothing watched memory. A small machine that runs out stops programs.
- Each release build adds Docker build files; on a small disk that is the main way it fills.

## Decision

```
every 2 min: dashboard ─► monitoring.status ─► resources {disk, memory, swap}
                                   │
                    problems: disk_low / memory_low ─► Health page + red count
                                   └─► notice in the owner's private chat (when "Tell me about problems" is on)
```

1. `monitoring.status` adds `resources`: the total and free bytes of the disk that holds Nocheh's data folder, and
   `MemTotal`, `MemAvailable`, `SwapTotal` and `SwapFree` from `/proc/meminfo`, which a container reads from its machine.
2. **Disk:** a problem when free space is under a tenth of the disk or 5 GiB, whichever is more. Its count is the whole
   percent used, so a disk that keeps filling is news again, at most once an hour as every notice is.
3. **Memory:** a problem when free memory and free swap together are under a tenth of the memory. Little free memory with
   swap left is normal on a small machine and is not a problem.
4. Both lines show on System › Health with the same limits, and clear on the next check that reads the machine fine.

## Consequences

- The owner hears about a filling disk while there is still room to free some, such as Docker's old build files.
- Nothing is deleted or stopped by Nocheh; the owner decides.
- The limits are fixed for now; a setting can come later if they prove wrong.
