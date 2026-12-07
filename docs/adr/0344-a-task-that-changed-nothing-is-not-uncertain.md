# ADR-0344: A task that changed nothing is not uncertain

<status>
Accepted on 2026-12-07. The owner said yes to clearing two Health warnings left by a first start whose agent folder
was broken: "1 task has an uncertain result" and "1 send to chat apps failed". Amends the closing rule of
[ADR-0258](0258-a-notes-review-whose-start-was-lost-waits-again.md), the give-up rule of
[ADR-0183](0183-failed-native-review-without-effect-runs-again.md) and the problem rule of
[ADR-0238](0238-record-every-send-to-a-chat-app.md).
</status>

## Context

- A notes review's four starts all failed while Hermes could not write its data folder. Hermes had no start marker and
  no receipt for it, so each observation answered `not_found`: no run began that could have changed notes. With no
  attempt left, the app still counted that as an unconfirmed observation, observed it eight times over about 1.5 hours,
  and closed it as uncertain. Health then said "1 task has an uncertain result" for good, and Retry and Cancel were
  greyed out. A review Hermes reported `failed` (notes unchanged) four times closed as uncertain the same way.
- A review closed as uncertain is never observed again, so a review closed while the agent could not answer stays
  uncertain after the agent is repaired.
- Nocheh reacts 👀 to a message it works on, then 👍 or 👎. The 👀 got no answer in a network blip and was recorded as
  uncertain; the 👎 a moment later went. Telegram and WhatsApp keep one reaction of the bot's per message, so the newer
  one replaced it either way, but the 👀 still counted as a failed send for a day.

## Decision

1. Notes reviews get a `failed` state. A review that ends with no attempt left and an agent answer that it changed
   nothing ends `failed`, at once, instead of uncertain: `not_found` records `native_review_not_started`, Hermes's
   `failed` records `native_review_failed`. It never runs or is observed again, and it closes its one-time key.
2. Its task ends as `skipped`, with that code as its note ("The notes review never started, so nothing changed", or
   "...failed without changing your notes"). It counts as neither uncertain nor failed work on Health, since nothing
   needs repeating or checking. A closed uncertain task whose review later ended `failed` reads the same way.
3. After each start, the app asks the agent once more about every review closed as uncertain (`settleClosed`), in its
   own worker stage, once a minute until the agent answered for each, at most 30 times. `not_found` or `failed` ends
   it `failed` as above; any other answer leaves it closed as it was. Nothing here starts a review.
4. A `reaction` send that failed or is uncertain is recovered, listed but not a problem, once a later reaction of the
   same bot to the same message went, at any time. Sent to apps says "a later reaction replaced it".

## Consequences

- A review already stuck that way ends `failed` on the first start after this change, and its warning clears.
- A review whose last start was lost no longer waits about 1.5 hours of observations before it closes.
- The owner no longer sees a notes review that gave up as a warning. Model failures behind it still show on Health as
  model problems, and its task stays listed with its note.
- A closed review the agent now reports `done` stays uncertain, as before; the owner's resume still settles it.
- A 👀 that never showed still leaves its record in Sent to apps. Slack, which keeps several reactions per message,
  would need its own rule when it is added.
