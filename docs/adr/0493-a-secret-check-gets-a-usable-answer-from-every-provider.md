# ADR-0493: A secret check gets a usable answer from every provider

<status>
Proposed on 2026-12-24, after a day of secret checks over a provider other than Anthropic. Extends
[ADR-0184](0184-text-the-secret-check-always-declines-is-hidden.md) and changes what
[ADR-0487](0487-every-provider-is-offered-the-answers-schema.md) left as it was: that the secret check offers its schema to
Anthropic alone. Accepted once the owner merges it.
</status>

<context>
- The secret check offered the schema of its answer to Anthropic's own address alone. With every other provider the instruction was
  all that told the model the shape of an answer.
- On an install that had changed to such a provider, 30 of a day's 490 checks got an answer of no use. All that could be told
  apart were about long transcripts of Persian voice notes.
- Such an answer ended the step that needed the check. The step ran again after 30 seconds and passed at its second or third try,
  so the note reached the agent and the task list up to a minute late.
- The log said no more than that the answer broke the contract. It may have had another shape, or have named a value that does not
  stand in the text letter for letter: a phrase in Persian often comes back without its half-spaces, or with a digit or a letter
  in its other form.
</context>

<decision>
- **The check offers every provider the schema of its answer**, and asks one that refuses it as a bad request once more without it,
  by the same function as auto update (ADR-0487).
- **An answer of no use is asked for once more at once**, as a declined check is. Only when the second is of no use too does the
  work wait for its next try. A text is still hidden whole only when it was declined both times.
- **A value that does not stand in the text hides every piece of the text with the same letters.** Spaces, invisible marks and
  accents do not count for this, and the Persian, Arabic and Latin forms of a digit or a letter are one. Upper and lower case and
  every other sign do count. What is hidden is always the text's own piece, so this can only hide more. When the text has no such
  piece, the answer is of no use, as before.
- **Each answer of no use leaves a line in the agent's log**, `secret_check_unusable`: its kind, its length and flags, never a word
  of the text or the answer.
</decision>

<consequences>
- Over a provider that takes the schema a check does as over Anthropic. One that takes none refuses one call for each check, which
  costs a moment and no money. The owner sets nothing.
- A reply or a new message waits for one more answer instead of half a minute.
- The log tells whether answers of no use come from their shape or from a value, should there be more of them.
- Checks: `services/hermes/test_subscription_detector.py` and `services/hermes/test_prompts.py`. The check with a real model,
  `tools/acceptance/detector_eval.py`, asks by the same function and has two long Persian voice notes.
</consequences>
