# ADR-0517: A local finder reads beside the secret check

<status>
Proposed on 2026-12-26, as the first step of finding secrets without an outside model. Accepted once the owner merges it.
Later steps replace the outside model's check with this finder and hide secrets behind placeholders; they get their own
ADRs.
</status>

<context>
- The secret check sends each text to an outside model, Claude Haiku 5.5 by default, so that model reads every secret it
  is asked to find. The owner does not want any outside model to read a secret, even under a no-retention promise.
- A local test on made-up texts, 38 English and 27 Persian secret values and 22 texts with none: fixed rules for key
  formats and for a value written after its label (English, Persian, Persian typed in Latin letters) together with
  OpenAI's Privacy Filter (Apache-2.0, released 2026-04) found 48 of 65 values, with false alarms in 2 of the 22. Microsoft
  Presidio as shipped found 11, with false alarms in 12. On the set the rules were written against, the finder found all 40
  with no false alarm. The model's 4-bit ONNX build finds the same as the full one, needs no PyTorch, and loads in about
  a second; a short message takes about 40 ms.
- The outside model's check was never run on these sets, so how the two compare on real messages is unknown.
</context>

<decision>
- **A new service, `nocheh-finder`**, holds the rules (`services/finder/patterns.py`) and the model
  (`services/finder/model.py`). It has no network, no key, no capability and no state, and its root is read-only. Hermes
  reaches it only through a Unix socket in the `finder_socket` volume. Its image (`deploy/finder.Dockerfile`) fetches the
  model at build from a pinned revision and checks each file's SHA-256. Only `secret` spans count: names, phones and
  emails stay readable. Nocheh's own 64-character ids and UUIDs are never a finding.
- **For now it only reads beside the check.** After the check of `/internal/detect` has answered, Hermes sends the same
  texts to the finder in the background, so a reply never waits for it. At most four such reads wait; one more is counted
  as skipped. A finder that is down is counted, and Hermes starts without it.
- **Only how the two compare is kept**, per UTC day for 60 days, in Hermes's `finder/side-by-side.json`: how many values
  each found, how many both found, the time taken, and for a value only one of them found, its length and the kinds of
  character in it (digits, Latin, other letters, symbols, spaces). Never a text, a value or where it stood.
- `NOCHEH_FINDER=off` stops the side-by-side reads.
</decision>

<consequences>
- What replies, memory and search receive is unchanged. The outside model still reads each text until a later step
  turns its check off.
- The finder's image adds about 1.1 GB (945 MB of weights). Its process holds about 0.9 GB of memory with the model loaded and 1.1 GB after a 50,000-character text, so it is limited to 1.25 GB; with `NOCHEH_FINDER=off` it loads no model.
- The model reads about 670 tokens a second on two threads of the test machine, whatever the window size. Short live
  messages are quick, but a batch of 50,000 characters would take about 18 seconds there. The day file records the time
  taken, so the speed on the owner's machines is known before the finder replaces the outside model.
- Rejected: Presidio, which finds no secret by design and calls ordinary Persian words names; an outside model with no
  retention, which the owner does not trust; the model on PyTorch, at about three times the image size for the same
  findings.
- Checks: `services/finder/test_patterns.py`, `services/finder/test_server.py`, `services/hermes/test_finder_client.py`
  and `services/hermes/test_service_catalog.py`. A test with the real model runs where its weights are.
</consequences>
