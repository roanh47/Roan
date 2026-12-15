# What Hermes' source code does and Roan does not

> **Dated snapshot:** the Hermes side was read from its source at writing time;
> the "Roan: …" gap lines describe Roan then, not now. Several gaps have since
> closed (iteration budget/grace call, overflow handling, empty-response retry,
> stall watchdog, reasoning events, background process tool, auxiliary/role
> models, fallback). Current status: `docs/manager/truth.md`.


Read in `/home/roan/.hermes/hermes-agent`, not from memory. Per point: what
Hermes does (with the module), what Roan has, and what is therefore missing.

## 1. The turn is a twenty-phase machine, not a loop

`agent/conversation_loop.py` calls a series of phases per iteration:
`turn_preflight`, `turn_iteration_prep`, `turn_request_assembly`, `turn_api_call`,
`turn_api_error`, `turn_response_intake`, `turn_response_check`,
`turn_empty_response`, `turn_tool_round`, `turn_tool_validation`,
`turn_overflow`, `turn_truncation`, `turn_context_compaction`, `turn_recovery`,
`turn_recovery_autorecover`, `turn_retry_state`, `turn_stop_gates`,
`turn_liveness`, `turn_usage`, `turn_final_response`, `turn_finalizer`.

What is in there and missing in Roan:
- **Iteration budget** (`iteration_budget.remaining`) plus one `grace_call` when
  the budget is spent — a turn stops in a controlled way instead of running
  forever or hard.
- **Overflow and truncation handling** when the context window is full:
  compress first, and only then continue.
- **Empty response** (`turn_empty_response`) as a separate failure mode with its
  own recovery attempt.
- **Recovery ladder** (`turn_recovery_autorecover`): after exhaustion, wait and
  retry on a schedule.
- **Liveness watchdog**: a turn that goes quiet is detected, not endlessly
  "still thinking".
- **Stop gates**: interrupt, approval and budget as three separate gates.

Roan: `src/daemon/turn-runner.ts` does a tool loop with a maximum and thats it.
No budget, no overflow, no empty-response path, no watchdog.

## 2. Compression in two layers, with an aux model

`agent/compression_facade.py` + `conversation_compression.py` +
`turn_context_compaction.py`:
- layer 1: session hygiene at **85%** of the window;
- layer 2: `ContextCompressor` at **50%**, with **per-model overrides**;
- first, **old tool results are pruned** (no LLM call), then a limit is chosen,
  then a **structured summary** by the `auxiliary.compression` model;
- if the summary fails, there is a **deterministic fallback summary**;
- compression is the **only** permitted cache break; that is why the system
  prompt is byte-stable and everything that arrives later comes in through a
  user or tool message.

Roan: `compactMessages` folds everything above 40 messages into a digest. No
percentages, no prune-first, no aux model, no fallback, no cache discipline.

## 3. Side tasks have their own model, key and recovery

`agent/auxiliary_client.py` (`_resolve_auto_route`), `auxiliary_health.py`,
`auxiliary_fallback_recovery.py`, `auxiliary_key_rotation.py`,
`auxiliary_rate_limit_backoff.py`:
- every side task (making a title, compression, vision, curator, session_search)
  can have its **own provider/model/base_url/reasoning_effort**;
- **fallback_chain** per task, with a **cooldown** after a provider overflow;
- **key rotation** over a pool, and **rate-limit backoff**;
- health probe per provider.

Roan: one `settings.model` and one key for everything, including titles and
summaries. If the provider hiccups, the whole turn falls over.

## 4. Reasoning is a first-class message field

`assistant_msg["reasoning"]`, plus `anthropic_thinking_policy.py` and
`anthropic_thinking_replay.py`: thinking blocks are kept, translated per
provider, and sent along again on replay.

Roan: stores no reasoning. That is why the `Thought` block does not exist.

## 5. Prompt caching is an invariant, not a hope

The system prompt is **byte-stable** for the whole session; toolset changes,
memory reloads and skill injection may not touch it. A skill slash command goes
along as a **user message** (`agent/skill_commands.py`), subdirectory
`AGENTS.md` hints are appended to the **tool result**
(`agent/subdirectory_hints.py`), with a ceiling of 32,000 characters.

Roan: builds the prompt anew every turn from settings and memory, so every turn
is a cache miss.

## 6. Tools are gated on reachability, not on presence

`tools/registry.py`: every tool has a `check_fn` that answers whether it is
*reachable* (key present, service up), TTL-cached **per home**. Toolsets per
platform determine what a session sees; GUI tools sit in a toolset of their own
that only a GUI session loads.

Roan: registers everything that exists and filters with a policy; a tool without
a key only fails at the call.

## 7. Delegation has roles, units, heartbeats and handoff

`tools/delegate_tool.py`: roles `leaf`/`orchestrator`, background units with
their own lifetime, `heartbeat` events, `output_schema` with one correction
round, core isolation per child, and `process_manage(action="handoff")` to hand
a background process over from child to parent.

Roan: `delegate` with its own context and a summary back. No roles, no
background, no schema, no handoff.

## 8. Background processes are a registry, not a spawn

`tools/process*.py` + `process_registry*.py`: processes with an id, an owner,
notifications on completion, heartbeats, and a teardown that SIGTERMs the parent
first and then the children.

Roan: no background process tool. A long command blocks the turn.

## 9. Terminal is a backend, not `exec`

`tools/environments/`: `local`, `docker`, `ssh`, `modal`, `daytona`, each with
its own mount and environment rules.

Roan: `exec` on the local machine.

## 10. Browser sessions have a lifecycle

`browser_session.py` + `browser_launcher.py`: one browser per cache key, a CDP
endpoint that can come from four sources, a reaper that cleans up a crashed
owner, and an explicit consent for a real profile.

Roan: a CDP client, no session management.

## 11. MCP is a client with trust per environment

`tools/mcp_tool_*.py`: config, discovery, transport, registration, content,
errors, and a **trust record per home** so that a second environment never
inherits the trust of the first.

Roan: a client with a fixed config, no discovery and no trust model.

## 12. Secrets are scoped and fail closed

`agent/secret_scope.py`: `get_secret` refuses (`UnscopedSecretError`) as soon as
more than one environment runs in the process, instead of silently reading
`os.environ`.

Roan: one home, one `.env`-like directory. No scoping, and therefore no safety
net either if two environments ever end up in one process.

## 13. There is a curator, an insights layer and a skills hub

`agent/curator.py` + `curator_backup.py` (cleaning up skills, outdated
proposals), `hermes_cli/sessions_insights.py` (usage and cost),
`tools/skills_hub_*.py` (browsing/installing).

Roan: none of the three.

## What this means

The gap is not in screens but in the **engine**: a turn that can cope with a
full window, an empty response and a hanging provider, a memory that cleans
itself up, side tasks with their own models, and a prompt that is not rebuilt
every turn. That is exactly why Hermes can run for days on end and Roan gets
stuck after a few turns.
