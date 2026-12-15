# How this is tested

Four suites, all off the network and key-free: unit tests (`node --test`
over compiled `dist/`), source/walking tests (`npx tsx --test
tests/*.test.ts`, real socket + stub model), integration tests
(`tests/integration/`, 1 skipped: conflict semantics), and web tests
(`npm --prefix web test`, vitest). Current counts live in
`docs/manager/truth.md` ("Where the line is"); they move every round, so
this page does not repeat them. Helpers under `src/testing/` — a scripted
provider, a chain fixture builder, a two-node harness — keep tests in one
process.

## Tests sit next to the code

Test files are `*.test.ts` next to the module they cover, for example `src/chain/verify.test.ts`,
`src/sync/replicate.test.ts`, `src/sync/ws-transport.test.ts`,
`src/protocol/redact.test.ts`, `src/providers/factory.test.ts`,
`src/tools/{search,glob,secrets-scan,shell-allowlist}.test.ts`,
`src/turn/lock.test.ts` and `src/testing/{stub-provider,two-node}.test.ts`. They use
`node:test` and `node:assert/strict`; no runner dependency, no mocking library.

The placement is not stylistic. `tsconfig.json` sets `rootDir` and `include` to
`src`, and `npm test` is `node --test dist/**/*.test.js`, so unit tests live
beside the code. The top-level `tests/` suite is the walking/integration
layer: it runs from source with `tsx` (`npx tsx --test tests/*.test.ts` and
`tests/integration/*.test.ts`) and drives real daemons over real sockets
against the stub model. Web tests live beside the components they cover.

## Running them

```
npm run typecheck
npm run build
npm test
npx tsx --test tests/*.test.ts
npx tsx --test tests/integration/*.test.ts
npm --prefix web test
npm run ownership
npm run check:docs
```

`build` comes first: `npm test` executes `dist/`, so editing a test and running
`npm test` alone re-runs the previous compile. `typecheck` is `tsc --noEmit`, the
faster loop when you only want errors. `node --test` runs every matching file and
exits non-zero if any failed.

Tests build their own world: an in-memory `EventStore` closed in a `finally`, or a
`fs.mkdtemp` directory under `os.tmpdir()` removed in a `finally`.

## The stub provider

`src/testing/stub-provider.ts` starts a scripted server on an ephemeral loopback port.

- `createStubProvider(script)` resolves to `{ baseUrl, port, requests, enqueue,
  close }`; `baseUrl` already ends in `/v1` and `close()` frees the port.
- One route, `POST /v1/chat/completions`, one queue entry per request: `chunks`
  (text deltas, tool-call fragments, a `usage` chunk) or a scripted HTTP `error`. A
  dry queue answers with fixed text, so a forgotten `enqueue` is not a timeout.
- Tool-call fragments split as real streams split them: `id` and `name` first,
  `arguments` after; `usage` follows `finish_reason`. `requests` records method,
  URL and parsed body in arrival order.

It binds `127.0.0.1` and checks no credentials. The wire format is the one
`src/providers/openai-compat.ts` consumes — `data: {...}` frames and a closing
`data: [DONE]`. The walking suites drive whole turns through it (tool calls,
streaming, fallback, approvals, deferred schemas), so SSE reassembly and
tool-call merging are exercised end to end; what no test sees is a live
provider endpoint.

## Chain fixtures

`src/testing/chain-fixture.ts` builds synthetic chains against the `Event` contract
in `src/protocol/types.ts` (`v`, `chain`, `seq`, `id`, `node`, `ts`, `type`, `data`).

- `buildChain(count, { sender, startSeq })` returns contiguous events with ids
  `id-<seq>` and fixed timestamps; bad counts and senders throw by name.
- `withGap`, `withDuplicate` and `withReordered` take `(events, atSeq)`, return a
  new array and break one invariant each: a missing event, one id on two seqs, two
  swapped seqs.
- Nothing in the module touches a store or the filesystem.

`src/chain/verify.test.ts` still builds events with local `makeEvent()`,
`healthyChain()` and `codes()` helpers: healthy chain, empty chain, gap mid-chain,
gap at seq 1, duplicate id, out-of-order events, 50-event chain; `verifyStore` runs
against a real in-memory store.

## The two-node harness

`src/testing/two-node.ts` runs two real on-disk `EventStore`s in sibling temp
directories, wraps each in the `NodeStore` interface replication speaks, and links
them with a synchronous in-memory duplex transport driven by the real `replicate()`.

- `withTwoNodes(async (a, b) => { ... })` creates both stores and removes the
  directories afterwards, also on throw. `TEST_CHAIN` is `"conversation"`.
- `a.append(type, data)` catches up from the peer, then writes at `head() + 1`. The
  gate makes `Promise.all([a.append(...), b.append(...)])` safe: concurrent calls,
  serial writes. A hard conflict is never resolved by picking a winner, so two first
  appends to empty stores would both claim seq 1; the harness catches up first.
- `syncBothWays(a, b)` replicates both directions and throws on a conflict, a
  protocol error or a failed session. `assertConverged(a, b)` throws naming node,
  seq and id when heads, contiguity or events differ.

`two-node.test.ts` uses it for an append on either side, concurrent appends
converging on contiguous seqs, a diverged chain being named, and temp cleanup on
success and on throw. `ws-transport.test.ts` goes further with a real
`WebSocketServer` on `127.0.0.1:0`, waiting on a 3-second `until()` poll instead of
sleeps: a loopback socket on one machine, not a two-machine test.

## No test holds a real key

- Nothing in the suite reads a provider key from the environment. The only
  `process.env` read in any test is `TMPDIR` in `secrets-scan.test.ts`.
- `factory.test.ts` builds its `AdapterConfig` with a placeholder key and a base
  URL on a closed port, and only constructs adapters.
- Strings that look like keys (`sk-…`) appear in `redact.test.ts` and
  `secrets-scan.test.ts` because masking them is what is under test.
- The stub accepts any `Authorization` header and needs no key. A new test that
  seems to need a real key is wrong; point it at the stub.

## What is not covered

- **Real network flakiness.** Retry, backoff and timeout paths never meet a slow or
  disappearing peer: loopback never shows a lossy link or a half-open socket.
- **The native shells.** The web suite is large, but nothing asserts the Tauri
  shell opens a window; the Rust shell (notifications, deep links, autostart
  hand-off) is uncompiled on the build machine and unverified on real
  Windows/macOS/Linux.
- **Real Android devices.** The foreground service, notification channel,
  share intake and deep links have emulator evidence only; no real phone.
- **Real provider APIs.** Adapters are exercised against the stub and mocks;
  no test has seen a live endpoint, and a real provider accepting a
  parameter-less deferred-schema stub spec is unverified.
- **Packaging and signing.** The release workflow has published v0.1.9 with
  its four historical assets; the current six-artifact set (MSI, DMG, deb,
  rpm, pacman/AUR, APK) has no CI proof yet, notarization, Authenticode and
  winget submission do not exist, and the Windows/macOS installers have
  never been launched on real machines.
- **Conflict semantics.** The partitioned-append integration test is skipped
  pending the owner's decision (`docs/manager/truth.md` §1.7).

## Keeping the suites fast

Three rules, each learned from a measured slowdown (round 9, batch F):

- **Wait on a signal, not a sleep.** The walking harness's `waitIdle` used
  to require 250 ms of continuous idle because nothing said when a turn
  pipeline had really finished; at 81 call sites that was ~20 s of pure
  waiting. `Turns.turnsInFlight()` (`src/daemon/turns.ts`) now counts
  running pipelines plus a queued message's pending handover, rising
  synchronously on `runMessage` entry, and the harness adds an owed
  `turn_end` target rebased at send time for frames still in flight to
  the daemon. A new fixed sleep in a test needs the same justification:
  what signal is missing, and why can it not be exposed?
- **Production delays are options, not test sleeps.** Discovery's first
  round waits 3 s so the peer server is listening; the test's server
  already listens, so it passes `firstDelayMs: 0`
  (`src/daemon/discovery.ts`) instead of sleeping through the delay.
  The default is unchanged.
- **Web workers are reused.** `web/vite.config.ts` sets vitest
  `isolate: false`: one fresh worker and jsdom per file made environment
  setup ~65% of the web suite. The trade is shared module/global state
  between files in a worker, so tests clean up what they stub
  (`vi.unstubAllGlobals()`, unmounting roots) and must not assume they
  run first in their file. `npx vitest run --isolate` in `web/` restores
  one worker per file when a failure smells like cross-file leakage;
  `--sequence.shuffle` is the check that order does not matter.
