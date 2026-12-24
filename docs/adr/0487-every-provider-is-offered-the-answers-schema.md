# ADR-0487: Every provider is offered the answer's schema

<status>
Proposed on 2026-12-24, after a check of auto update over a provider other than Anthropic. Changes what
[ADR-0395](0395-tasks-follow-what-the-groups-say.md) and [ADR-0483](0483-a-message-waits-while-no-model-answers.md) take for
granted: that only Anthropic's own address holds a model to the shape of an answer. Accepted once the owner merges it.
</status>

<context>
- Auto update sent the schema of its answer to Anthropic's own address alone. With every other provider the instruction was all
  that told the model the shape of an answer.
- The same model was asked about made-up chats over another provider, without the schema. Of 100 answers to windows of a history
  scan, 17 failed the check. In the 6 that were kept for a look, 15 of 75 changes did not say whether they are sure, and such a
  change counts for nothing. Others left out a title, a priority or who a task waits on. Storage takes no change with one of
  these missing: it drops it from a scan, and refuses the whole answer of a read for one.
- That provider takes the schema. With it, 12 of 12 answers to four such questions had the right shape, and the model spent a
  quarter fewer tokens on them.
- Which providers take a schema changes, and one address can stand for many of them. A list of them would soon be wrong.
</context>

<decision>
- **Auto update offers every provider the schema of its answer**: for a message, a history scan, news of the code and a group's
  note.
- **One that refuses the call as a bad request is asked again at once without it.** When that is refused too, the refusal had
  another reason, such as used-up credit, and counts as before.
- Nocheh does not remember who refused. A gateway may stand for several accounts, and one of them that is out of credit refuses
  a call as a bad request too: remembered, that would take the schema from all the others.
- **A field that a change leaves out is empty**, as the schema has it, and a name in `set` with no field behind it goes. A model
  held to no schema writes only what it has to say. A change that does not say it is sure stays a guess.
- The secret check keeps its own rule. What it finds is checked apart from this.
</decision>

<consequences>
- A provider that takes no schema refuses one call for each question, which costs a moment and no money. The owner sets nothing.
- The check with a real model, `tools/acceptance/task_read_eval.py`, asks by the same function and takes the same answers, so it
  shows how auto update does with a provider.
- Checks: `services/hermes/test_task_reads.py`.
</consequences>
