> **History (superseded):** a dated record of its moment, kept because it
> explains decisions. It is not current status; the single status list is
> [docs/manager/truth.md](../manager/truth.md).

# 0.1.1 — sync: what the server saw, and what changes

Date: 2026-12-02. Owner of this file: whoever owns the 0.1.1 release, not the
user. This is the durable record behind the `## 0.1.1` section of `TODO.md`.

## The evidence (server side, read from the live daemon)

- Live state: chain `1a83bbf2…`, node `node-dc6853fa`, head 79, `peers: []`.
- All 79 events on that chain came from the server itself; the phone's last
  events (`node-e16fb890`, 20 events) are in the older chain `e6afaa6d…`.
- The daemon log showed four peer joins on the current chain, from **two
  different remote node ids**, every one at `haveSeq 0`, every one closed with
  **1006** (abnormal closure, no close frame). No phone event ever landed.
- The server has two homes: the systemd unit pins `ROAN_HOME=/home/roan/.roan`
  (lowercase, where the chain is), while `~/.Roan` exists but has an empty
  `state/`. The unit comment says the migration refuses to touch `~/.Roan`
  because Hermes uses it.
- `secrets/` holds the current identity plus two `.left-*` identities from
  19 November: this server has itself been re-identified twice.

## What that means

1. The link does not survive the handshake. The phone announces an empty store
   and disappears before the backlog lands. Either the process dies (the known
   libnode double-init crash) or the link is torn down by the shell; the
   identity changing between attempts says the daemon is restarting.
2. Identity is not stable. In the old code `join_chain` called
   `createIdentity()` — which writes a brand-new node id and chain id — and then
   overwrote it with the invite's chain. Every repeated join (a second tap, a
   restart while the first join was still syncing) therefore minted a new
   device. The chain never sees the same node twice.
3. The product says nothing. The protocol already detects a chain mismatch and
   logs it; join replies arrived before any history did; the app showed an empty
   chain with no "syncing" state and no reason for a disconnect.

## What changed on the first pass

- `joinIdentity()` and an idempotent `onJoin`: reuse an existing identity on the
  same chain, refresh only the token, refuse a silent move to another chain.
- Atomic identity writes (temp file + rename, 0600), a clear error for a corrupt
  identity instead of a silent fresh start, and tests
  (`src/daemon/identity.test.ts`).
- Invites carry the inviter's head (optional field, old codes still decode);
  `state.sync` reports the target and whether it was reached; the Sync page
  shows history status.
- `tests/integration/` is part of CI now. `two-daemons` was rewritten (it had
  gone stale and seeded the wrong database) and now asserts the target head,
  convergence, identical events, and that joining twice keeps the node id.
  `sync-chaos.test.ts` covers a link killed mid-backfill and two drops in a row.

## Open decisions for this release

- **Hard conflicts.** Two nodes writing the same seq currently keep both events
  in a different order on each side and mark the sessions conflicted. Freeze
  and report, or merge deterministically. The skipped test in
  `sync-two-nodes.test.ts` is the place the decision lands.
- **Two homes.** The lowercase `~/.roan` / uppercase `~/.Roan` split must end:
  one resolver, one home, explicit migration with a backup.
- **Duplicate links.** Two routes to the same node both connect. Coalesce by
  node id.

## Release gate

`node --import tsx --test tests/integration/*.test.ts` green, `npm test` green,
and the one-tap sync self-test green on the real server and phone for 24 hours.
