# ADR-0521: The local finder becomes the secret check

<status>
Proposed on 2026-12-26, as the last step of keeping secrets from outside models
([ADR-0517](0517-a-local-finder-reads-beside-the-secret-check.md)). Accepted once the owner merges it. The owner
said yes to turning the outside model's check off once this is built.
</status>

<context>
- The secret check sends every text to an outside model to find its secrets, and file summaries send a file's text
  to the same model. The owner does not trust any outside model with a secret, even under zero data retention.
- Since ADR-0517 the local finder reads each checked text beside that check and keeps daily counts of how the two
  compare.
</context>

<decision>
- **`NOCHEH_FINDER` gets a third value, `on`.** Hermes's `/internal/detect` then answers with the values the local
  finder finds, each once, and never calls the outside model. Every caller (guarded copies, the broker's model
  requests, prepared context) is unchanged: it gets literals, as before.
- **A finder that cannot answer fails the check** (`finder_unavailable`), as an outside check that fails does: nothing
  unchecked goes on.
- **File summaries** read the file's parts with secrets written as `***` once the finder is on. A finder that cannot
  answer means no summary, and the file is kept without one, as before.
- `shadow` stays the default until the owner turns it on for an install, after reading its counts and speed there.
  Any other value reads as `shadow`.
</decision>

<consequences>
- With `on`, no text goes to an outside model to be checked, and secrets stay out of file summaries too.
- The finder misses some secrets the outside model found, and finds some it did not; the daily counts show how many on
  each install. A missed secret reaches the reply model as written, as a secret the outside model missed did before.
- The finder reads about 670 tokens a second on 2 threads, so a very long first text in a chat waits longer than with
  the outside model.
- Voice notes and pictures still go whole to their outside models.
- Checks: `services/hermes/test_finder_client.py` and `services/hermes/test_file_summary.py`.
</consequences>
