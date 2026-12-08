# ADR-0352: A big export imports, and a file over the limit is left out

<status>
Accepted on 2026-12-08. The owner chose to raise the import limit so one big Telegram Desktop export works, instead of
exporting a big group in date ranges under 512 MB. Replaces the import's old limits (512 MB in all, 50 MB per file, one
file over it stopping the import); extends [ADR-0191](0191-imports-share-secret-checks-and-become-ready.md) and
[ADR-0345](0345-warn-before-the-disk-or-memory-runs-out.md).
</status>

## Context

- An import took at most 512 MB in all and 50 MB per file. One file over 50 MB, such as a long video, stopped the whole
  import. Real group exports pass 512 MB.
- Uploads already go to disk in 16 MB pieces, so the dashboard never holds an export in memory. The archive takes a
  file in one piece of at most 50 MB.
- A message whose file the export does not hold (Telegram writes "File exceeds maximum size" or "File not included"
  instead of a path) waited for the file forever: its preparation never ended, and its import never became ready.
- The uploaded export stayed in the job folder after the import, and every daily backup copied it again.

## Decision

```
choose export ──► page: file > 50 MB? ──yes──► left out, named ──┐
                     │ no                                       │
                     ▼                                          ▼
     POST /jobs {bytes} ── disk check ──► upload pieces ──► preview counts "too large"
                                                              │
                                    import: its message is written; the file settles as missing
                                                              │
                                    every message written ──► uploaded copy deleted
```

1. **Limits.** An export holds up to 4 GB in all, a ZIP included; result.json up to 128 MB (about 200,000 messages,
   parsed in about 0.6 GB of memory); a file up to 50 MB. The page and the server both check them.
2. **A file over 50 MB is left out.** The page does not upload it and names it with the preview (`left_out`); a ZIP's
   member over the limit is not unpacked; one already in the folder is not sent. The preview counts these as
   `too_large_files` and names the 10 largest; the review shows them. Their messages are imported with the file's name
   and without its bytes.
3. **A missing file settles.** An imported file the export does not hold, left out or never exported, is settled as a
   reference only (`import_file_missing`), like a live file too large to download, so its message is prepared without
   it. A later import of the same message with the file still adds it.
4. **Disk.** An import is refused (`not_enough_disk_space`) if writing it would leave less free space than the line the
   health warning uses (a tenth of the disk or 5 GiB, whichever is more): before the upload for twice its size (the
   upload and its archive copy), at each piece, at a ZIP's unpacking for twice the unpacked size, and at the preview for
   the archive copy.
5. **The uploaded copy goes.** Once every message of an import is written, the job folder's upload, unpacked files and
   prepared records are deleted; `job.json` stays. The archive holds the export itself, in parts, and each file it took.

## Consequences

- A 1.3 GB export measured on 2026-12-08 (cloud, real dashboard server and import code, simulated archive): upload of
  1.15 GB in 11 s with the dashboard at 153 MB of memory; preview under 3 s; 274 batches of 50 messages each under 180 MB;
  a 120 MB video left out and named; the job folder went from 2.4 GB (a ZIP and its unpacked copy) to under 1 MB.
- Files over 50 MB are not kept anywhere in Nocheh; the owner still has them in the export.
- The archive's files are in every daily backup, so a big import makes each backup about that much bigger.
- An export over 4 GB, or a result.json over 128 MB, is still refused before upload.
