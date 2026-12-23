# ADR-0481: The closing answer at the step limit is sent

<status>

Proposed on 2026-12-23, after a review found that a reply which used up its tool calls failed although the agent had
written an answer. Accepted once the owner merges it. Extends the rule that
[ADR-0207](0207-a-background-job-is-one-hermes-run.md) has for background jobs to replies.

</status>

<context>

A reply may take 8 steps by default (`agent.max_iterations`). When the last one asks for a tool again, Hermes makes one
more model call, which asks for a closing answer from what was found and for no more tools. Hermes marks such a run as not
completed, so Nocheh dropped the answer, which was written and paid for, and the person got "I couldn't finish the
reply" instead. A background job already took it as its report.

Hermes also writes words of its own at the limit, for whoever runs Hermes: a notice that names the setting to raise, which
it adds to a closing answer of up to 24 characters without an end mark, the silence marker included, and one line for a
closing answer that failed or came back empty. And it saves its request for the closing answer as a user message, and
such a line as the agent's, so the next turn reads both as said in the chat: "without calling any more tools". Where the
model wrote nothing at all, also when asked again, Hermes answers with a notice about switching models and counts the
run as completed, so Nocheh sent that notice.

</context>

<decision>

- The closing answer of a run that used up its steps is the reply, or the job's report, as any answer is. A run that
  failed, was interrupted or stopped for any other reason still has none.
- Hermes's own words are never sent or reported: its notice at the limit is taken off, and where nothing else is left,
  or the model wrote nothing, the reply fails as before. The texts are read from the pinned Hermes itself, so an update
  that rewords them is covered, and one that removes them fails the tests.
- A closing answer that the provider refused part-way counts as none, and so do words beside one more tool call: the
  request still names the tools, but nobody runs that call. Hermes then asks once more. An answer cut by the output
  limit goes as far as it got.
- Hermes's request for a closing answer and its line for want of one are left out of the conversation that a later turn
  reads and that a fresh profile carries over. The closing answer belongs to the message it answers: it leaves with that
  reply when the owner hides the message. Each profile is checked once more for ones hidden before this change.
- The limit stays at 8.

</decision>

<consequences>

- A long question gets an answer from what was found, which can be partial, in place of a notice. It costs no more: the
  model call was made before too.
- The owner's Hermes page still lists the stored request, as it lists every stored message.
- Checks: the pinned Hermes runs a scripted model that keeps asking for tools: the closing answer is sent, the next turn
  does not read the request, a short answer loses Hermes's notice, the silence marker stays silence, and a closing answer
  that is empty, failed, refused or asks for one more tool fails the reply and leaves no line for the next turn. A model that writes nothing fails it
  too. Unit tests cover the other endings, the carried history and hiding.

</consequences>
