# Contributing to Roan

Roan is one agent spread over several machines, with no central service.
Before changing code, read [AGENTS.md](AGENTS.md) — it is the rulebook
(ground rules, layout, conventions, definition of done) — and skim
[PLAN.md](PLAN.md) for the design and the reasons behind it. Current
status, claim by claim with its proof, is
[docs/manager/truth.md](docs/manager/truth.md); choices only the owner
can make are briefed in [docs/decisions.md](docs/decisions.md) and are
not implemented by picking one yourself.

Every command below was run in a clean worktree when this file was
written (round 9, 2026-12-15). If one stops working, that is a bug:
fix the command or this file in the same commit.

## Setup

You need Node 24 or newer (`package.json` `engines` says `>=24`, the runtime
floor pinned by the Android libnode 24.20; build and CI use Node 26, so
develop on Node 26 where you can). Nothing else for the daemon, the web UI or
the tests: no account, no API key, no network in any test.

```bash
node --version
npm ci                  # root dependencies from the lockfile; also builds the CLI (prepare)
npm --prefix web ci     # web dependencies, their own lockfile
git config core.hooksPath .githooks   # once per checkout: refuses direct pushes to main
```

`npm ci` is the frozen install: it installs exactly the lockfile and
refuses if manifest and lockfile disagree. A new dependency is asked
about first (AGENTS.md); `ws` is the daemon's only runtime dependency,
and `npm run check:deps` pins the reviewed sets.

## The gate

Run what your change touches; run all of it before asking for a merge.
CI (`.github/workflows/ci.yml`) runs the same list.

```bash
npm run typecheck       # tsc --noEmit, must be clean
npm run build           # tsc -p tsconfig.json -> dist/ (unit tests execute dist/)
npm test                # unit: node --test over dist/**/*.test.js
npx tsx --test tests/*.test.ts              # source/walking: real socket, stub model
npx tsx --test tests/integration/*.test.ts  # integration: real daemons (1 skipped, see below)
npm --prefix web test   # web suite (vitest)
npm --prefix web run build                  # tsc --noEmit && vite build -> web/dist/
npm run ownership       # every path under src/, web/src/, src-tauri/ has one seam
npm run check:docs      # frame/event/SDK doc coverage + markdown links
npm run check:release   # version copies, Tauri config, workflow/script references
npm run check:deps      # reviewed dependency sets, lockfiles, licenses
npm run scan:secrets    # secret scan of the tracked tree and git history
npm run perf:budget     # perf budgets at 20,000 events (needs a build first)
npm run status          # tree facts to stdout; the ledger is docs/manager/truth.md
```

Order matters once: `npm test` executes `dist/`, so build first or you
re-run the previous compile. The one skipped integration test is
conflict semantics (S50), an open owner decision — do not unskip it as
a bug fix.

One file at a time, while you work:

```bash
node --test dist/daemon/discovery.test.js        # one unit file (after build)
npx tsx --test tests/walking-turns.test.ts       # one walking file
npm --prefix web test -- src/transcript.test.ts  # one web file
```

Web workers are reused across files (`isolate: false` in
`web/vite.config.ts`) because environment setup dominated the suite.
If a web failure smells like cross-file leakage, check it with
`npx vitest run --isolate` inside `web/`; `--sequence.shuffle` checks
that test order does not matter. More in
[docs/ops/testing.md](docs/ops/testing.md).

## Run it

```bash
scripts/dev.sh --dry-run   # prerequisites and what would run; starts nothing
scripts/dev.sh             # build, throwaway ROAN_HOME, free port, log followed
scripts/smoke.sh           # stub model + temp home + one real turn, end to end
node scripts/proof-three-branches.cjs   # three built daemons: join, backflow, branches
```

`dev.sh` does not build the web UI; without `web/dist` the daemon
answers 503 at `/` while the socket works, and the script says so.
Build the UI with `npm --prefix web run build` (after the web install
above). The daemon serves the UI, the control socket (`/ws`) and peers
(`/peer`) on one port; the socket requires the per-device credential
in `~/.Roan/secrets/control-token`, which the served page, the CLI and
the SDK read for you. Details: [docs/ops/run-it-locally.md](docs/ops/run-it-locally.md).

These are developer tools, not a product interface: everything a user
can set or see is a screen in the app (AGENTS.md rule 8). Never put a
real API key in a test, a script, a commit or a log line; provider
tests use the stub in `src/testing/stub-provider.ts`.

## Where things live

| Path | What |
|---|---|
| `src/` | daemon and core loop; unit tests sit beside the module (`*.test.ts`) |
| `web/` | the one UI codebase (desktop + Android shells embed it); own lockfile |
| `src-tauri/` | Tauri shell (Rust); native builds need the Rust/Android toolchains |
| `cli/`, `sdk/` | headless control-port client and typed SDK; secondary, not the UI |
| `tests/` | walking suite (`tests/*.test.ts`) and integration (`tests/integration/`) |
| `scripts/` | dev, smoke, proof and gate scripts; each answers `--help` or a usage line |
| `docs/` | one place per topic; [docs/README.md](docs/README.md) is the index |
| `docs/manager/truth.md` | the single status list: one row per claim, with proof |
| `docs/manager/ownership.md` | the seam map `npm run ownership` checks (generated) |

`dist/`, `web/dist/`, `build/` and `node_modules/` are build products
and are never committed.

## Making a change

- Branch from `main` as `feat/…`, `fix/…` or `chore/…`, push the
  branch, open a pull request. `main` takes reviewed merges only
  (merge commit, never squash); a reviewer who did not write the diff
  runs the gate and records a verdict. See
  [docs/manager/README.md](docs/manager/README.md).
- English only, always: code, comments, test names, UI copy, docs and
  commit messages (AGENTS.md rule 11).
- TypeScript strict plus `noUncheckedIndexedAccess`; ESM with NodeNext,
  so relative imports end in `.js` even in `.ts` files. No `any`, no
  `console.log` in the core. One concern per file; split past ~200
  lines.
- Docs change in the same commit as behaviour, and the ledger row in
  `docs/manager/truth.md` moves only when the proof exists in the
  repo. A doc that disagrees with the code is a bug.
- A feature with state syncs it (AGENTS.md rule 9); joining adopts the
  chain (rule 10); no component may assume a central service (rule 1).
  When in doubt, the ground rules in AGENTS.md win over convenience.
- Wait on a signal in tests, not a sleep; production delays are
  options with the production default, not test sleeps
  ([docs/ops/testing.md](docs/ops/testing.md)).

Definition of done (AGENTS.md): typecheck clean, build clean,
exercised end-to-end against the stub — not just compiled — and docs
updated when behaviour changed. A change that was never run is not
done; say plainly what is verified and what is not (real devices,
native shells and live providers are the usual unverified list).

Before a release, regenerate the changelog from commit subjects:

```bash
npm run changelog -- --from v0.1.9 --out CHANGELOG.md
```

(Use the latest tag; subjects are copied verbatim, so write commit
subjects worth reading.)
