# ADR-0519: A placeholder gets its value only where the owner approved

<status>
Proposed on 2026-12-26, as the third step of keeping secrets from outside models
([ADR-0517](0517-a-local-finder-reads-beside-the-secret-check.md),
[ADR-0518](0518-a-secret-is-hidden-behind-a-placeholder.md)). Accepted once the owner merges it.
</status>

<context>
- Since ADR-0518 a model reads `<pass_k3f9qa>` in place of a secret, and the value is sealed in the vault. The agent can
  name a secret but never use it.
- The owner wants the real value put back when the agent's action runs: in a tool call, a command, the browser and other
  actions. A model that could send a value anywhere it likes could still leak it, so where the value goes must be
  something the owner said yes to.
</context>

<decision>
- **Nocheh's tools** (shell, browser page reads and MCP calls run by the executor): an action whose input names a
  placeholder runs only on the owner's own press of Approve on its card, or under a standing permission the owner set
  for that tool. Autonomy and the group tools permission never cover it. Its card says that it uses a secret, and shows
  only the placeholder. At its start Nocheh gives the executor each value; the executor puts the values in, runs the
  action, and in its result turns each value back into its placeholder, also written in base64, URL quoting or hex for
  values of 6 characters or more, before the result is kept or a model reads it.
- **Machine commands**: the owner approved the job on its card, so a placeholder in a command's script or input gets its
  value as the command goes to the machine. The command log keeps the command as the agent wrote it, and the output
  streams back with each value hidden again, also when a value is cut between two parts.
- **A placeholder the vault does not hold** stops the action or command before anything runs (`unknown_secret`).
- The agent's own box gets no values: it runs without a card.
</decision>

<consequences>
- The agent can log in, call an API or run a deploy with a secret the owner shared, while no outside model reads it.
- A value the action changes on the way (a hash of it, or base64 of a longer text that holds it) is not hidden in the
  output. The owner's approval of where the value goes is the main guard; the hiding of the output is the second.
- The executor holds a value only for the run of one action; it is never written to its receipts.
- Rejected: putting values in for every action, which lets a model send a secret anywhere; and passing values to
  machine commands as environment variables, which needs a change in nocheh-machines and still shows the value to the
  command.
- Checks: `test/store-action-secrets.test.ts`, `test/store-machines.test.ts` and
  `services/hermes/test_secret_values.py`.
</consequences>
