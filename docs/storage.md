# Where everything lives

One page for the question "where does this actually go". Every device has its own
`~/.Roan`, keeps a full copy of the chain, and syncs with the others as a peer.
Nothing here points at a server, because there is no server.

## The home directory, per platform

| Platform | Path | Who makes it |
| --- | --- | --- |
| Linux | `/home/<user>/.Roan/` | `ensurePaths()` |
| macOS | `/Users/<user>/.Roan/` | `ensurePaths()` |
| Windows | `C:\Users\<user>\.Roan\` | `ensurePaths()` |
| Android | `/data/data/dev.roan/files/.Roan/` | `RoanNode.ensureStarted()` sets `ROAN_HOME` |

On Android that path is **app-private storage**, not `/storage/emulated/0/.Roan`.
The app runs its own daemon inside its own sandbox, so the home is inside the
sandbox too. Nothing else can read it without root, and that is why the app serves
the daemon's own log over the control port (`GET /log`) instead of asking you to
fetch a file. `ROAN_HOME`
overrides the path everywhere, which is how the tests and a second instance on one
machine stay apart.

## Inside the home

```
~/.Roan/
├── config.json         settings incl. provider, model, key   ── travels
├── providers.json      saved providers and their keys         ── travels
├── AGENTS.md           how the agent behaves                 ── travels
├── IDENTITY.md         its name and voice                     ── travels
├── SOUL.md             tone and boundaries                   ── travels
├── USER.md             who you are                            ── travels
├── MEMORY.md           what it remembers                      ── travels
├── memory/             daily notes                            ── travels
├── skills/             procedures, loaded on demand            ── travels
├── mcp/                MCP definitions and sign-ins           ── travels
├── imported/           conversations brought in               ── travels
├── cron.json           schedules                               ── travels
├── hooks.json          shell hooks (trust is per device)      ── travels
├── policy.json         the owner's tool policy                ── travels
├── webhooks.json       outbound webhook config                ── travels
├── generate.json       generation providers                   ── travels
├── github.json         GitHub connector config                ── travels
├── web.json            web search/extract providers           ── travels
├── secrets/
│   ├── identity.json   nodeId, chainId, token                 ── stays here
│   └── control-token   this device's control credential       ── stays here
├── state/
│   ├── chain.db        every event of every chain             ── stays, rebuilt from peers
│   └── hooks-trust.json  which hooks.json this device approved ── stays here
├── workspace/          this device only: where Roan builds
│   ├── parked/<ts>/    what an adoption moved aside            ── stays
│   └── logs/audit.jsonl  tool-decision audit log (rotated)     ── stays (a log)
└── synced-workspace/   shared files; also the turn's cwd      ── travels, per file
```

## What travels, and how

Three kinds of content move between devices, and they move differently.

**1. The env — as one snapshot.** Everything above marked *travels* is packed into
a single `env` event: path, kind, size, sha256 and content per file, plus a hash
over the whole set. The daemon publishes it when the hash changes and adopts a
peer's snapshot when that one is newer. Because the whole set is the unit, the
chain's copy wins as a set: a file you deleted locally that the snapshot still
has comes back, and a file the snapshot does not have is parked rather than
merged. Adoption moves the previous state to `workspace/parked/<timestamp>/` with
a `park.json` manifest — move, never delete.

**2. The workspace — as events per file.** `synced-workspace/` is scanned on a
timer. A changed file becomes a `workspace` event carrying its content; an
arriving one is written to disk. Two nodes writing the same path both keep their
version: the loser is written next to it as `<name>.conflict-<node>-<seq>`.

**3. The conversation — as the chain itself.** Messages, assistant turns, tool
calls and results, sessions, checkpoints and node announcements are events in
`chain.db`. Every node holds all of them; catch-up happens at `hello` and every
later append is forwarded. Two nodes writing the same `seq` with different ids is
a hard conflict: that link stops and says so. Nothing is picked for you.

## What stays on the machine, and why

- **`secrets/identity.json`** — the node id and the peer token. The token is what
  proves a peer belongs to this chain; sending it along would hand anyone who
  reads the log the keys to the chain. A joining device gets its own.
- **`secrets/control-token`** — the per-device credential the app presents to
  its own daemon's control socket. Syncing it would let every device control
  every other device's daemon, which is exactly what it exists to prevent.
- **`state/chain.db`** — the local projection of the chain. It is rebuilt from
  peers, so it never has to be copied. (`workspace/chain.db` is the pre-split
  location; boot migrates it into `state/` once.)
- **`state/hooks-trust.json`** — this device's approval of the exact synced
  `hooks.json` content. Trust is per device on purpose: a synced hooks file
  must not arrive pre-approved.
- **`workspace/parked/`** — the record of what an adoption replaced. Local by
  definition.
- **`workspace/logs/audit.jsonl`** — the tool-decision audit log: a log, not
  state, so it stays on the device that made the decisions.

The API key is **not** in this list: it lives in `config.json`, that file is part
of the env, so the key travels. That is deliberate — a device that cannot call the
model cannot run a turn, and a node that cannot run a turn is a screen, not a peer.

## Ports

| Port | Bound to | What |
| --- | --- | --- |
| `6769` | `0.0.0.0` by default (`ROAN_HOST` narrows it) | the one port: UI on `/`, control on `/ws` (credential required), peers on `/peer` (chain token), log on `/log` (loopback or credential), `/healthz` |

## Keeping two instances apart on one machine

`ROAN_HOME=/tmp/roan-b ROAN_PORT=7441 node dist/daemon/main.js`
gives a second, fully separate node with its own chain, its own identity and its
own database. That is how two devices are simulated without a second device.

## Backup and restore

A backup bundle is one folder under `backups/` (`backup-<stamp>/`) holding
`chain.jsonl`, `config.json` and `manifest.json` — the manifest records the
chain id, event count, head, session count and a SHA-256 plus byte count per
file. A bundle is built in a temp folder, verified whole by reading it back
(checksums, manifest facts, chain structure), and only then renamed into
place. Bundles are owner-only (0700/0600): the chain carries the env and the
config carries the model key (rule 7), so a bundle is a secret. Backups are
local to this device; every device keeps its own copy.

Backups are scheduled by default (`backup` in the synced config: on,
`daily 03:30`, keep the newest 7). The schedule is a synced setting set on
the Backups card in Settings → Sync — change it on the phone and every
device follows — while each device writes its own bundles on the cron
runner's tick, catching up with one bundle after time off and pruning to
the keep count. A device with no bundle yet backs up on its first tick.
One-shot schedules are refused; the rhythm must repeat.

Settings → Sync exports the whole chain as JSONL with a sidecar manifest
(`chain-<stamp>.jsonl.manifest.json`, same checks) verified on export, and
the Restore card there (or `roan restore <path>`) brings a bundle folder, a
manifested export, or a legacy plain JSONL export back. Restore verifies the
backup whole first — any checksum, count or structure mismatch refuses
before anything moves — parks the current chain aside (a manifested JSONL
export under `exports/parked-before-restore-<stamp>.jsonl` plus the
identity, database and, when the bundle brings a config, the current config
renamed with a timestamp, nothing deleted), then imports into a fresh empty
chain (the empty-chain guard is what makes that safe), writes the bundle's
config atomically, and restarts the daemon. The restored chain keeps the
backup's chain id; this device keeps its node id, and the peer token only
when the backup is the same chain. Other devices are untouched. One exported
conversation (markdown or JSONL) imports separately, as a new chat in the
current chain. Chain exports are written atomically, so a crash never leaves
a half export that looks whole.

## Corruption recovery

At boot, before anything trusts the disk, the daemon sweeps partial writes
(temp files an atomic write left behind are quarantined under
`state/quarantine/<stamp>/`, never deleted), opens `state/chain.db` with
SQLite's integrity check plus chain verification, and makes `config.json`
readable whole. A missing, zero-byte, truncated or corrupt chain database
under an existing identity is quarantined and recovered from the newest
verified backup bundle — or a manifested export — for the same chain. With
no verified backup the daemon refuses to start rather than come up on an
empty chain: the error names the quarantine and the ways back (copy a
verified bundle into `backups/` and restart, or park the identity and
rejoin from a peer invite so the chain resyncs). A corrupt config is
quarantined and restored from the chain's synced env snapshot first, then
the newest bundle; `loadSettings` itself refuses a corrupt config instead
of silently returning defaults. The doctor report names the backup state
and any SQLite integrity problems.
