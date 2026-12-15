# The invite flow

An invite is how a second device joins a chain that already exists. This page
describes the flow as the code implements it today, and names what is not
built. The join side is wired end to end: creating produces a code, entering
it dials the inviter, pulls the chain, and adopts its env and synced
workspace. Native/device proof (a real phone joining over a real tailnet) is
still open — see `docs/manager/truth.md`.

## 1. What an invite is

A single opaque string: base64url of a small JSON object (v3, compact keys).

```
{ v: 3, c: chain, i: inviteId, s: inviteSecret, h: [...hosts], p: port, n: head, e: expiresAt }
```

`chain` is the chain's id. The invite secret is 18 random bytes; the chain
holds only its SHA-256 hash (`invite_create` with the expiry), and
`invite_redeem` / `invite_revoke` settle it — so single use, the 15-minute
expiry and revocation are checked by whichever member the joiner reaches,
and no code carries a chain-wide token. v1/v2 codes did carry the permanent
shared token and are refused with the reason. `hosts` is every dialable
address the inviter knows, best first (tailnet, LAN, or
`ROAN_PEER_ADVERTISE`); `port` is the daemon's one port, `ROAN_PORT`,
default `6769`. `head` is the inviter's current head, so a joiner can show
"syncing 42/79" instead of an empty chain.

The outstanding code rides on `state.invite` (with `state.inviteExpiresAt`
and the `state.invites` list) and on the `create_chain` reply, which mints
the first invite; later invites are minted explicitly (`invite_create`
frame) from Settings → Sync, where the QR square is shown. When no
dialable address exists the invite is `null`. Redeeming registers the
joiner's own device secret (`device_credential`, hash only) in the peer
handshake; each device then authenticates with its own secret, and
`node_revoke` takes a device out for good — peers refuse its hello and its
post-revocation events. Devices from the shared-token era migrate to their
own secret on start, with the shared token accepted once for a known node
that has not registered yet so the registration can sync.

## 2. Who talks to whom

One port, two sockets. The **control socket** is `/ws`, gated by the
per-device control credential; the app on the same machine sends
`create_chain` / `join_chain` there, and peers never see those frames. The
**peer socket** is `/peer` on that same port — `ws://host:6769/peer`,
speaking `hello`, `events`, `append`, `tool_req`/`tool_res` and `device_req`.
Authorisation happens on the hello: revocation first, then the registered
device secret, then invite redemption, then the legacy shared token for a
known node that has not registered yet. No frame is sent before it passes.

```
inviting node A                       joining node B
app -> control: create_chain
  identity -> secrets/ ; invite = base64url({v,chain,token,hosts,port,head})
  app shows the code (Settings -> Sync)
                  --- you type or paste the code ---
                                      app -> control: join_chain { code }
                                        decodeJoinCode -> chain, token, hosts
                                      B saves a fresh node id + chain/token
                                      B dials every host; hello {haveSeq: 0}
                  <== events after haveSeq ==   (catch-up)
                                      env snapshot adopted (local env parked)
                                      synced workspace applied, then published
```

| Step | Today |
| --- | --- |
| A creates the chain | `createIdentity`, store opened, first conversation seeded, invite in state and reply. Creating twice answers the existing chain. |
| B validates the code | `decodeJoinCode` field checks (section 5); a code for a *different* chain than B's current one is refused — leave first. |
| B reaches A | `addPeer` for every host in the code; dead addresses sit idle, whichever network both share opens. Discovery also finds peers over Tailscale. |
| B adopts chain data | Replication catch-up, then (after a short delay so adoption wins the race) workspace applied, env loop started: the chain's env snapshot is adopted and this device's env published only after. |
| B parks its local env | `applyEnvSnapshot` parks the previous env under `workspace/parked/<timestamp>/` with a manifest; move, never delete. |

Repeating the same join is idempotent: the same node id answers again, so a
second tap or a restart mid-sync does not mint a new device each time.

## 3. The ground rules it must not break

From `AGENTS.md`: no central service (rule 1), a session has an id not an
address (rule 2), one writer per turn (rule 3), and joining adopts the chain
(rule 10) — the joiner's local state is never merged in or pushed up; only
creating a new chain seeds one, once per person. The code names a chain and
addresses, never a session, and the inviting node has no privileged role
after the handshake.

## 4. What the joining device discards, and where it is parked

The env is the part of `~/.Roan` that travels in the chain: the root files in
`ENV_ROOT_FILES` (`AGENTS.md`, `IDENTITY.md`, `SOUL.md`, `USER.md`,
`MEMORY.md`, `config.json`, `cron.json`, `hooks.json`, `providers.json`,
`policy.json`, `webhooks.json`, `generate.json`, `github.json`, `web.json`) plus
`memory/`, `skills/`, `mcp/` and `imported/`. Nothing outside that list is
read, written or moved by adoption: `secrets/` and `state/` stay on the
machine (the joiner keeps its own identity and control credential), and
`workspace/` is untouched.

Parking is a move, never a delete. The target is
`~/.Roan/workspace/parked/<UTC timestamp>/` with a `park.json` manifest; an
empty local env parks nothing. After a successful apply, any managed path the
chain's snapshot does not contain is gone from `~/.Roan` — parked, not
merged. Applying the same snapshot twice is a no-op, decided by content hash.

Leaving is the mirror: `leave_chain` archives the identity and database under
timestamped names (`identity.left-<stamp>.json`, `chain.db.left-<stamp>`) and
restarts into onboarding, so joining another chain afterwards loses nothing
silently.

## 5. Failure modes and what the user sees

A failed join reaches the app as `{ t: "control_error", message }`, with the
error's own text. Wrong code, in the order the checks run:

| Condition | Message |
|---|---|
| not base64url, or not JSON, or not an object | `this is not a Roan invite code` |
| `v` is 1 or 2 | `this invite code is from an older Roan and no longer works: …` |
| `v` is not 3 | `this invite code is from another version of Roan` |
| `chain` missing or empty | `invite code has no chain` |
| invite id/secret missing | `invite code has no invite id` / `… no invite secret` |
| expired at join time | `this invite has expired; make a fresh invite …` |
| expired/revoked/used at redemption | the peer refuses the hello naming which (close 4402) |
| no usable host (missing, empty, or only `0.0.0.0`/`::`) | `invite code has no address` |
| `port` not an integer in 1–65535 | `invite code has no usable port` |
| already on a different chain | `This device is already on another chain. Leave that chain first …` |

An unreachable inviter is not a join error: the identity is saved, the links
retry with backoff, and `state.sync` reports the target head until catch-up
completes. The Sync screen shows per-link state; `sync_test` probes the chain
end to end.

## 6. Not implemented yet

- **A QR scanner in the app.** The invite is shown as a QR square, but
  scanning it is the other device's camera/OS; inside Roan the code is
  still pasted or typed into `join_chain`.
- **Device proof.** Joining is walked by tests (two daemons, chaos sync) and
  emulator evidence; a real phone joining a real chain over a real tailnet
  is unproven.

First-run recovery (round 5 batch B): the onboarding screen gates create/join
on a live daemon, shows the recovery beside a refused join, and names the
laptop-plus-phone network reality (same Wi-Fi or Tailscale; school networks
often block device-to-device traffic; no server). After create/join the
setup guide ticks model → second device → first message from synced state.
Browser pairing redemption times out after 10 seconds with that guidance,
pairing failures stay on screen until dismissed, and the Sync page says
plainly when no peer is reachable yet.
