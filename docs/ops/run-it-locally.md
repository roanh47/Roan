# Run it locally

For a checkout. Installed builds carry their own daemon and need none of
this. There is a CLI (`cli/roan.ts`, a headless client over the control port)
and an SDK (`sdk/client.ts`), but the product interface is the app; this page
is the developer path.

## Build

```sh
npm ci              # root dependencies, from the lockfile
npm run build       # tsc -p tsconfig.json, writes dist/
npm run typecheck   # tsc --noEmit, when you only want errors
npm --prefix web ci && npm --prefix web run build   # web/dist, the UI the daemon serves
npm run check:release   # version copies, Tauri config, workflow/script references
```

`package.json` says Node >=24: that is the runtime floor, pinned by the
Android build's embedded libnode 24.20. Build and CI use Node 26, so develop
on Node 26 where you can; anything >=24 runs the daemon. `src/chain/store.ts`
imports `node:sqlite` (unflagged since Node 22.13); the
`ExperimentalWarning: SQLite is an experimental feature` line on stderr is
harmless.

## Start the daemon

```sh
scripts/dev.sh               # build, throwaway ROAN_HOME, free port, log followed
scripts/dev.sh --dry-run     # prerequisites + what would run, starts nothing
npm run dev                  # tsx src/daemon/main.ts, no build
node dist/daemon/main.js     # after npm run build
```

`dev.sh` and `smoke.sh` check Node (>= 24, the `engines` floor) and the
installed dependencies first and name the fixing command (`npm ci`) when
either is missing. `dev.sh` does not build the web UI; when `web/dist` is
absent it says so, because `/` then answers 503 while the socket works.

Both bind every interface on port 6769 by default (`ROAN_HOST=127.0.0.1`
narrows it) and print one stderr line naming the port; before a chain exists
it says it is waiting for one, afterwards it names the chain and node. It
runs in the foreground; Ctrl-C stops it.

No flag creates a chain. The app sends `{ t: "create_chain" }`, or
`{ t: "join_chain", code }`, over `ws://127.0.0.1:6769/ws`; the daemon answers
`chain` (with an `invite` code after create), then greets with `hello`,
`state` and the event backlog. The control socket requires the per-device
credential in `~/.Roan/secrets/control-token` (created on first start): the
served page gets it injected on loopback, the CLI and SDK read the file, and
an unauthenticated upgrade is refused `401`.

## Where ~/.Roan lives

`~/.Roan` is the root; `ROAN_HOME` overrides it (meant for tests, not users).

| path | contents |
| --- | --- |
| `config.json` | settings: provider/model/key plus every switch in Settings. Missing file means `http://127.0.0.1:1234/v1`, `local-model`, an empty key, `lmstudio`. It travels in the env. |
| `secrets/identity.json` | `nodeId`, `chainId`, `token`, `createdAt`, mode 0600. Its existence ends onboarding. |
| `secrets/control-token` | the control credential, mode 0600, created on first start. |
| `state/chain.db` | one SQLite file for every chain, created once an identity exists. |
| `workspace/` | this device only: where Roan builds, parked envs, the audit log. |
| `synced-workspace/` | shared files; the turn's cwd. |

Startup creates `secrets/`, `state/`, `workspace/` and `synced-workspace/`;
bootstrap identity files (`SOUL.md`, `IDENTITY.md`, `AGENTS.md`) are written
on a fresh home, never over existing ones. Throwaway instance:

```sh
ROAN_HOME=/tmp/roan-scratch node dist/daemon/main.js
```

## The one port, and its paths

| path | what |
| --- | --- |
| `/` and `/assets/…` | `web/dist`; unknown non-asset paths get `index.html`, a missing asset gets `404` |
| `/ws` (and legacy `/`) | the control WebSocket; needs the control credential |
| `/peer` | peer sync; needs the chain token in the upgrade |
| `/log` | the last 64 KB the daemon wrote; loopback or credential |
| `/oauth/callback` | connection sign-in return |
| `/healthz` | `{"ok":true,"ui":<bool>,"dist":"…"}` |

`ROAN_PORT` (default `6769`) and `ROAN_HOST` (default `0.0.0.0`) set it; the
old `ROAN_CONTROL_PORT`/`ROAN_CONTROL_HOST` still work.

Nothing else listens: no peer port, no log port, no proxy process.

## Tests

```sh
npm run build   # tests execute dist/, so build first
npm test        # node --test dist/**/*.test.js
scripts/smoke.sh             # stub model + temp home + one real turn, end to end
scripts/smoke.sh --dry-run   # prerequisites only, starts nothing
node scripts/proof-three-branches.cjs   # three built daemons, join + concurrent branches
```

The smoke and proof scripts drive the built daemon over the authenticated
control socket (the credential from the temp home's
`secrets/control-token`, as the app presents it) and need no network or
real key. The proof mints a one-time invite per joiner, as the Sync screen
does. Release-side scripts (`build-local.sh`, `android-*.sh`,
`check-artifacts.sh`) need signing keys, an Android SDK or the network;
each answers `--help` or a usage line without touching anything.

Counts move every round; the current gate numbers live in
`docs/manager/truth.md` ("Where the line is"). The suites are unit
(`npm test` over `dist/`), source/walking (`npx tsx --test tests/*.test.ts`),
integration (`npx tsx --test tests/integration/*.test.ts`, 1 skipped:
conflict semantics) and web (`npm --prefix web test`). No test
touches the network or a real key; provider tests use
`src/testing/stub-provider.ts`. More in `docs/ops/testing.md` (harness) and
`docs/daemon.md` (protocol).
