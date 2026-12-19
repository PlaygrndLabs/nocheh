# ADR-0429: A memory recall answers with what is ready by its deadline

<status>
Proposed on 2026-12-19, after a reply in the owner's private chat took over five minutes: its long-term memory recall
ran 99 s, the tool stopped waiting 6 s before the answers came, and the turn then ran out of time. Refines
[ADR-0257](0257-learned-memory-names-its-source.md) (recall asks each related participant side by side) and the recall
time limits of PR 200. Accepted once the owner merges it.
</status>

<context>
- One recall asks up to four related people or projects and the owner's forwards and files side by side, each a Honcho
  memory chat of several rounds. The recall waited for the slowest one.
- `memory_recall` gave up 45 s before the turn's end, but the recall went on and its answer was thrown away whole, even
  the answers that had come back long before. The agent then had 45 s, which was not enough to write a long reply.
</context>

<decision>
- `memory_recall` (`src/mcp/tools.ts`) leaves 60 s of the turn for the agent (`recallAnswerMs`, was 45 s), and tells the
  recall how long it has: `wait_ms`, 5 s less than the tool waits (`recallTransitMs`), so its answer is never in transit
  when the tool gives up. `POST /v1/memory/longterm/recall` takes `wait_ms` (1 to 615,000; optional, as before without it).
- `NativeMemoryRepository.recall`: with `waitMs`, each ask has until `recallFinishMs` (20 s) before the deadline, kept for
  the answers' evidence, their secret check and the facts they read. An ask not answered by then is left out: its header
  stays in the answer with one fixed line saying memory did not answer about it in time and to search the archive if it
  matters, the answer's limitations add `recall_not_in_time`, and its record's configuration counts `not_in_time`.
- A late forwards-and-files ask is not a failed one: it is neither `forwards_unavailable` nor counted for the owner's
  notice. A late ask that fails later goes nowhere.
- No ask in time, and nothing else to say: limited memory with the note that memory did not answer in time. No time left
  before the asks: nothing is asked.
- Each recall with a deadline logs `memory_recall_asks` (asked, not in time, waited and allowed ms), counts only.
</decision>

<consequences>
- A slow recall returns the people and projects that did answer, and the agent knows which ones are missing, instead of
  nothing. A recall that would have finished in the last 15 s before the old cut-off now leaves those asks out.
- Late asks still run to their end in Honcho and are paid for; fewer rounds per ask is a separate change.
- Checks: `test/mcp.test.ts`, `test/store-native-memory.test.ts`.
</consequences>
