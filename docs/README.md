# docs/

One place per topic. `docs/README.md` (this file) is the index; a file that
is not listed here does not belong here.

## Using Roan

| File | What it covers |
|---|---|
| `guide/README.md` | the user guide: install, first run, pairing laptop + phone, school networks/Tailscale, everyday use, backup/restore/export, privacy, troubleshooting FAQ (pages under `guide/`) |

## What Roan is and how it works

| File | What it covers |
|---|---|
| `architecture.md` | the whole: daemon per device, chain, app as frontend |
| `chain.md` | the chain: events, order, tombstones, sync |
| `protocol.md` | the peer wire between nodes: transport frames, chain event types, who may sync, the tool relay |
| `daemon.md` | the daemon: port, environment variables, lifecycle |
| `storage.md` | where state lives (`~/.Roan`, workspace, chain.db) |
| `security.md` | permissions, approvals, secrets, sudo |
| [`decisions.md`](decisions.md) | owner-decision briefs: current state, options, recommendation, what stays blocked (nothing in it is decided or implemented) |
| `providers.md` | models, providers, keys |
| `api.md` | the local control port frame by frame (app ↔ daemon on one machine), plus the SDK subset |
| `a2a.md` | why there is no agent-to-agent protocol, and what covers the need |

## The app

| File | What it covers |
|---|---|
| `app/app-features.md` | superseded Hermes-parity matrix (history banner) |
| `app/gui.md` | structure of the UI |
| `app/muse-like-system.md` | the Muse-like product system spec: Chat/Ideas/Goals/Library, main + side chats, chat surface, density, orchestration, honest gaps |
| `app/webui.md` | the web version |
| `app/mobile.md` | Android-specific |
| `app/mobile-app-patterns.md` | design choices that came from mobile |
| `app/turn-lifecycle.md` | what happens during one turn |

## Building and shipping

| File | What it covers |
|---|---|
| `ops/install.md` | installing on a clean machine |
| `ops/run-it-locally.md` | running locally without a release |
| `ops/packaging.md` | what is in a package |
| `ops/release.md` | the release flow |
| `ops/updates.md` | the updater |
| `ops/testing.md` | how the tests run |
| `ops/invite-flow.md` | attaching a second device to the chain |

## Research and comparison

| File | What it covers |
|---|---|
| `research/how-agents-are-built.md` | the literature: how an agent should work, with sources (dated snapshot) |
| `research/hermes-findings.md` | what Hermes' source code does (dated gap snapshot) |
| `research/ideas.md` | features only this architecture can have |
| `research/reference-apps-apk-analysis.md` | how other apps build their apk (dated snapshot) |
| `research/features/` | 1,024 sourced feature rows across 23 inventories |
| `manager/truth.md` | the single status list: every claim with its code/test/device proof |
| `manager/README.md` | how the team works: branches, review gate, phases |
| `manager/ownership.md` | the ownership map (generated from `ownership.json`) |

## History

`history/` contains closed plans and old feature overviews, each under a
superseded/history banner. They are not current; they are there because they
explain decisions. The living list is `manager/truth.md`; `TODO.md` in the
root is only a pointer to it.
