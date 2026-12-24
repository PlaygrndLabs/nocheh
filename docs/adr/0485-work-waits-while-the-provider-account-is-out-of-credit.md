# ADR-0485: Work waits while the provider account is out of credit

<status>
Proposed on 2026-12-24, after a provider refused every call of an account without credit with HTTP 400 and part of the
work of those hours was given up for good. Accepted once the owner merges it. Extends
[ADR-0461](0461-memory-survives-a-removal-and-an-outage.md) (learning waits through an outage),
[ADR-0183](0183-failed-native-review-without-effect-runs-again.md) and
[ADR-0344](0344-a-task-that-changed-nothing-is-not-uncertain.md) (tries of a notes review),
[ADR-0194](0194-images-are-read-by-the-runtime-vision-tool.md) and
[ADR-0425](0425-a-file-has-a-short-summary-and-is-found-by-its-name-and-text.md). Beside
[ADR-0483](0483-a-message-waits-while-no-model-answers.md), which does the same for the task tracker.
</status>

<context>
An empty account is no fault of the work, and it ends when the owner pays. Providers say it in their own ways: with
HTTP 400, 402, 403, 422 or 429, and with words such as "credit balance is too low", "insufficient_quota",
"usage limit" or "budget has been exceeded". Nocheh looked at the status alone, so a 400 counted as a bad request:

- Long-term memory did not wait: each learning task failed for good and stood until the owner pressed Retry.
- A notes review was given up after its four tries, about 14 minutes.
- An image or a voice note was kept as one that could not be read, and a long file was kept without a summary, both for
  good.
- A message whose vector could not be made was left out of memory's search after 20 tries, a little over three hours.
- Health said "HTTP 400" and nothing of credit.

The secret check, replies and Facts learning already waited or were tried again. The agent, though, took a 503 of
Nocheh's broker for a busy provider and asked again for minutes, longer than a notes review may run.
</context>

<decision>
```
provider refuses a call
   ├─ 402, or its own words say credit, balance, quota, spending or usage limit
   │      └─► provider_out_of_credit ──► the work waits, no try counts ──► runs by itself once a call works
   └─ anything else ──► as before: a bad request fails, a 429 or 5xx waits
```

1. One rule tells an account out of credit from any other refusal: the status is 402, or a refusal with any status says
   it in the parts that describe the error (`message`, `type`, `code` and the like), also where a gateway passes on
   another provider's answer inside its own. Other parts are not read, as they may repeat the request. A quota for a
   minute or a second is an ordinary rate limit. The agent service, the memory gateway and the broker each apply the rule, and one
   list of made-up answers tests all three.
2. Nocheh's services pass on a code of their own for it, `provider_out_of_credit`, and never the provider's words. The
   broker and the memory gateway answer it with a 402, whether the call itself or its secret check met the empty
   account: the agent then stops within seconds, or takes the backup model when there is one.
3. The work waits:

   | Work | Waits | Runs again |
   |---|---|---|
   | Learning in long-term memory | like in an outage, but with no end | after 1 minute, doubling to 1 hour |
   | Notes reviews | the refused one and all that wait behind it | after 15 minutes, and one finds out for all |
   | Images, voice notes and other recordings, and long files that get a summary | the file's preparation | after 30 seconds, doubling to 1 hour |
   | Vectors of memory's search | with their rows | every 10 minutes, for about a week instead of 20 tries |

   A reply and the learning of a message wait for its files, and an album's reply for every part that met the empty
   account. A reply looks again at the file's next try, at most half a minute apart, instead of up to ten times a second,
   and learning no sooner.
4. Health and the owner's notice name the cause: "the provider account is out of credit or over its limit", with the
   HTTP status where it is known; only the line of the task tracker still says that the provider had an error.
   Background work gives it as the reason that a notes review, a file or the secret check of a message waits.
</decision>

<consequences>
- Work starts again by itself, up to an hour after the account has credit. Nobody has to press Retry.
- A refusal in words that the rule does not know still counts by its status, as before. Only the memory gateway's log
  holds the start of such words (`honcho_upstream_rejected`); the agent service and the broker never log them.
- A bad request whose error message happens to speak of a spent limit or balance is asked again and again, at no cost,
  instead of failing.
- For images and recordings, a refusal that is no JSON is known by its words alone, as the provider's client drops its
  status.
- A notes review that had already changed a note when the account ran out ends as uncertain, as before, so that no note is
  changed twice.
- A follow-up after an approved operation, a background job and the owner's ask about a member do not wait: they still end
  after three, three and two tries, now within about a minute, where each try took minutes before. A longer time without
  credit ended them before too.
- Images and recordings may have a provider account of their own. While only that one is empty, a message with an image
  or a voice note waits for it, and its reply too, though the reply's own account could pay.
- A long file's text waits for its summary while the account is empty. Its secret check asks the same account and waits
  anyway; only with the secret check off is the text held back for the summary alone.
- A long recording is kept without a summary, as asking again would pay for its transcription a second time.
- Work given up before this version is not run again by itself.
- An outage with a 5xx answer still ends a notes review after four tries.
- Checks: `test/out-of-credit.test.ts`, `test/security-broker.test.ts`, `test/store-native-review.test.ts`,
  `test/store-telegram-dispatch.test.ts`, `test/document-extraction.test.ts`, and in `services/` `test_usage`,
  `test_runtime`, `test_review_handoff`, `test_image_text`, `test_voice_text`, `test_turn_failure_codes` (the pinned agent
  itself), `test_meter`, `test_outage` and `test_boundary`, all with made-up answers.
</consequences>
