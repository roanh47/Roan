# How you build an agent (and what Roan is missing from it)

> **Dated snapshot:** the literature summary stands; the "For Roan" gap lines
> describe Roan at writing time. The turn harness (budget, watchdog, reason),
> context clearing/compaction and auxiliary models have since landed in part;
> the test count quoted below is stale (1,744 unit at the 2026-12-15 gate).
> Current status: `docs/manager/truth.md`.


Read, not invented: Anthropic's *Building effective agents* (Dec 2024),
*Effective context engineering for AI agents*, the Claude cookbook on
compaction/tool-clearing/memory, and Oracle's analysis of the four context
operations. Sources at the bottom.

## 1. An agent is a loop, not a framework

> "Agents are typically just LLMs using tools based on environmental feedback in
> a loop." — *Building effective agents*

The whole engine is: **model → tool-call → environment → result → model**.
Everything around it is bookkeeping. The same text makes the distinction that
most projects ruin:

- **Workflow**: LLMs and tools in a predetermined code path (predictable, boring).
- **Agent**: the model itself determines the next step (flexible, more expensive,
  more error-prone).

Advice from the source: start with the simplest form (one call with retrieval),
only add a loop when there is really no other way, and distrust frameworks that
hide the prompt and the response behind abstractions.

**For Roan:** the loop exists (`src/daemon/turn-runner.ts` + `src/agent.ts`).
What is missing is the bookkeeping around it — see below.

## 2. Context is a budget, not storage

> "Good context engineering means finding the smallest possible set of
> high-signal tokens that maximize the likelihood of your desired outcome."

Two hard facts from that post:

- **Context rot**: the more tokens, the worse the model finds back what is in
  them. It is a slope, not a cliff — but it is measurable.
- **Attention budget**: every token costs something, even if it "is right".

The four moves that follow from that (the convention in 2026):

| Move | What it does | Where it lives in Hermes |
|---|---|---|
| **Select** | only relevant pieces in; the rest as a reference (path, id, query) | tool results with paths, `session_search` |
| **Compress** | compact or clear tool results | `ContextCompressor` at 50%, hygiene at 85% |
| **Write** | notes that survive a reset | `MEMORY.md`, memory events, progress files |
| **Isolate** | subagent with its own window, only the summary back | `delegate_task` |

Two details almost everyone gets wrong:

1. **Clear first, then summarize.** Anthropic recommends starting with clearing
   old tool results that the agent has already processed — no LLM call, no loss
   of decisions.
2. **Compression must be reversible where it can be.** Oracle's comparison:
   *masking* (marker + reference) and *offloading* (path + version) can be
   recovered; *summarizing* cannot, and a policy rule that disappears into the
   summary is a real bug.

**For Roan:** `compactMessages` does only the third one (summarizing), without
the first two. That is exactly the wrong order.

## 3. A long task has a "harness", not just a loop

The lesson from Anthropic's piece on long-running agents: an agent that runs for
hours needs two things besides the loop — **a progress file** and **a feature
list with status**. After a reset it reads them and continues, instead of
starting over. The harness is what survives a long run; the model is
replaceable.

**For Roan:** the chain is already an event log, so this is almost free: a
`progress` event per milestone and a `features` event with status per item. Then
a new session can continue where the old one stopped.

## 4. Tools are an interface for a junior, not for an API

From the same piece, and this is the most underrated rule:

- Write the tool description the way you write a docstring for a junior:
  example, edge cases, input format, boundary with other tools.
- **Poka-yoke**: make it impossible to do it wrong. Anthropic's example:
  relative paths went wrong as soon as the agent walked out of the root → make
  absolute paths mandatory, and it went flawlessly.
- Test how the model uses your tool, not whether your handler works.

**For Roan:** the tools have schemas, but no examples and no poka-yoke.
`run_shell` with a relative path is the same trap.

## 5. What you have to measure

The source does not call it a feature but a precondition: without evals you do
not know whether a change helps. At a minimum: a set of 20-50 real tasks with an
expected result, and per run: passed, number of steps, cost, duration. Then
"better" is a number instead of a feeling.

**For Roan:** there are 1568 unit tests and zero task evals. That is the biggest
blind spot after the context layer.

## 6. The order I would keep to

1. **Turn harness**: budget, emergency brake, watchdog, `reason` (Q1 — done).
2. **Context in the right order**: clear tool results → mask → summarize last of
   all, with a deterministic fallback.
3. **Record progress**: `progress` and `features` events, so that a restart
   continues instead of starting over.
4. **Aux models**: side tasks (title, compression, distill) on a cheap model of
   their own with fallback — that is the difference between € and €€€.
5. **Tools poka-yoke**: absolute paths, examples in the schema, boundaries
   named.
6. **Evals**: 30 tasks, cost and steps per run, as a fixed measurement.
7. Only then the screens (logs, analytics, cron) — they only show what the
   engine already does.

## Sources

- Anthropic, [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- Anthropic, [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)
- Claude-cookbook, [Context engineering: memory, compaction and tool clearing](https://platform.claude.com/cookbook/tool-use-context-engineering-context-engineering-tools)
- Oracle, [The four operations that decide whether your agent survives production](https://blogs.oracle.com/developers/what-is-context-engineering-the-four-operations-that-decide-whether-your-agent-survives-production)
- Sourcegraph, [Context engineering for AI agents](https://sourcegraph.com/blog/context-engineering)
- Chroma, [Context rot](https://research.trychroma.com/context-rot)
