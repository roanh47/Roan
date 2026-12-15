# Owner decisions

Briefs for the choices only the owner can make. Each one states the current
behaviour as read in the code, the options with their cost and risk, a
recommendation, what implementing that recommendation would touch, and what
stays blocked until the owner answers.

Nothing in this file is decided, and nothing here is implemented by writing
it. A recommendation is a recommendation; the ledger rows in
[manager/truth.md](manager/truth.md) stay open until the owner picks and the
pick is built and proven. Current-state claims cite the file or ledger row
they were read from; anything not read or not run is marked unverified.
Written against `muse-build` at `11adac6` (round 8, batch A).

Ground rules every option is judged against ([../AGENTS.md](../AGENTS.md)):
no central service (rule 1), one writer per turn (rule 3), the turn runs
where the user typed (rule 4), everything happens in the one app (rule 8),
everything in `~/.Roan` syncs (rule 9), joining adopts the chain (rule 10).

## Summary

| # | Decision | Ledger | Recommendation | Blocked until decided |
|---|---|---|---|---|
| 1 | Conflict semantics | S50 | Deterministic merge order | Unskipping the S50 test; any convergence claim stronger than "same event set" |
| 2 | Elevated execution | T27/A27 | Never elevate, until named commands justify exact-command sudoers | Any root automation |
| 3 | Plugin isolation | T66 | Child process per home plugin, before any plugin sharing/sync | Plugin distribution; calling plugins sandboxed |
| 4 | Share links | C05/S56 | File export only; no hosted links | Revocable or live links |
| 5 | Session tabs | C03 | Decide against for now | Simultaneous-conversation claims |
| 6 | Default-ask on a fresh home | T22/A06 | Accept-edits for a newly created chain only | A safe-by-default claim for new users |
| 7 | Daemon survives window close | S02 | Opt-in keep-running, default off, with a tray quit | Cron/relay promises while the window is closed |
| 8 | Code signing | S08 | Sign Windows and macOS before wider distribution | Friction-free install claims |
| 9 | libnode ABIs | S12 | arm64 only until a named device needs another ABI | Unqualified "Android" support claims |
| 10 | CLI bin shipping | S10 | Keep secondary, checkout/tarball only, no registry | Advertising a CLI; CLI-only verbs |
| 11 | Memory auto-apply vs approval | round 7 note | Keep the split: distilled facts queue, in-turn tool writes apply | "Nothing is remembered without approval" as a blanket claim |

## 1. Conflict semantics (S50)

**Question:** when two nodes append at the same `seq` while partitioned,
what order does the healed chain have, and who chooses it?

**Current state**

- Both branches survive. On divergence the replication session enters merge
  mode: the local branch keeps its places, the peer's unknown events are
  rebased onto the local head in arrival order, and a conflict is reported
  (`src/sync/replicate.ts`, merge mode and `rebaseRemote`).
- The two writers therefore hold the same set of events in mirrored order;
  their local `seq` assignments differ. Siblings that arrive buffered behind
  a gap are placed by `compareBranches` — `ts`, then `node`, then `id`
  (`src/sync/order.ts`) — but a node that wrote one of the competing events
  keeps its own first, so that rule does not make the writers agree.
- `canonicalChain` in `src/sync/order.ts` projects a chain into one agreed
  order, but no fold uses it; it is exercised by tests and by the mesh
  harness's same-event-set assertion (`src/testing/mesh.ts`), which states
  plainly that picking one canonical order is this open decision.
- The integration test that encodes the old freeze semantics is skipped on
  purpose and must be rewritten or deleted when the owner picks
  (`tests/integration/sync-two-nodes.test.ts`, S50; ledger §1.7).
- A rebased event's original `seq` is not preserved in the envelope; it
  survives only in a debug log line. Unknown envelope fields are preserved
  by newer/older builds (ledger, round 7 gate), which is the seam a fix
  would use.

**Options**

| Option | Cost / risk |
|---|---|
| A. Deterministic merge order: every node folds contested events in one computed order (origin `seq`, then `ts`, `node`, `id`) | One-time plumbing: preserve origin `seq` through rebase, make folds read canonical order instead of local `seq`. Conversation may interleave oddly after a partition; tool side effects already happened and cannot be un-ordered. Clock skew only breaks ties, after origin `seq`. |
| B. Freeze and ask: stop appending on both nodes, owner picks the surviving order in the app | Safest for trust, worst for "it just works"; a phone in a pocket can freeze the PC. Needs branch display and resolution UI. |
| C. Branch sessions: each side's post-partition events become a branch session (the edit-branch machinery exists, `branchOf` in `src/chain/sessions.ts`) | Honest model of the conversation, but a partition also forks env, memory, grants and tool results; branching the session does not settle those folds, so a second rule is still needed underneath. |
| D. Single-writer lease: a turn needs a gossiped lease; partitioned nodes queue | Prevents the collision by breaking offline turns on the phone — against rules 3–4 as designed. |

**Recommendation:** A, deterministic merge order. This revises the
recommendation recorded in ledger §1.7 (branch sessions if cheap, else
deterministic): branch sessions alone do not decide the non-session folds,
so the deterministic rule is needed either way, and building both is the
expensive path. No prompt, no freeze, offline turns keep working.

**Implementing it touches:** the event envelope (an origin-`seq` field,
preserved across versions), `src/sync/replicate.ts` rebase and
`src/sync/order.ts`, every fold that sorts by `seq` (chain sessions,
memory, env, grants — the audit is part of the work), the mesh harness
assertions, and rewriting the skipped S50 integration test to assert
identical fold order on both writers and on a third node that held neither
branch. Docs: `docs/chain.md`, ledger §1.7 and S50.

**Blocked until decided:** unskipping or rewriting the S50 test as a bug
fix, and any claim that two partitioned writers converge to the same order
(today only the same event set is proven, in simulation; real devices are
unverified).

## 2. Elevated execution (T27/A27)

**Question:** may Roan ever run a command as root, and if so, under whose
consent?

**Current state**

- Roan ships no elevation: no `run_elevated` tool, no sudoers or polkit
  installer, nothing that asks for or uses a password. The earlier unwired
  implementation was deleted in round 3, not shipped dormant
  ([security.md](security.md) §10; ledger T27).
- The shell classifier denies `sudo`/`doas` lines outright
  (`src/tools/shell-allowlist.ts`), so the agent cannot route around the
  absence through `run_shell` without the owner intervening. The agent
  otherwise runs with the daemon user's full OS rights (security.md §9).

**Options** (the four in security.md §10, in increasing risk)

| Option | Cost / risk |
|---|---|
| A. Never elevate (current): the owner runs the privileged command and pastes the result | Zero new attack surface; friction exactly where root is involved. |
| B. Exact-command NOPASSWD sudoers, installed by the owner once as root, `visudo`-validated, no wildcards; a tool runs only byte-for-byte allowlisted lines via `sudo -n` behind the approval gate | Linux only. An allowlisted binary in a user-writable path, or one steerable by an option file, is arbitrary root — the allowlist is the security decision. |
| C. polkit action rules (desktop Linux) | Coarser than B: authorizes actions, not command lines (`manage-units` means any unit). Only sensible where polkit is already the authority. |
| D. Per-command OS prompt (polkit agent, macOS authorization, Windows UAC); the password goes to the OS, never to Roan | Best consent story, worst automation story; three platform implementations, and a headless node cannot prompt at all. |

**Recommendation:** A until a concrete recurring need names the exact
commands, then B for those lines only — the recommendation already
recorded in security.md §10.

**Implementing it touches** (if B is ever chosen): a new tool and its
guard/approval wiring, an installer the owner runs as root from a screen
(rule 8), the shell classifier's `sudo` denial, security.md §10, and tests
proving a non-allowlisted line cannot run. Git history holds the deleted
implementation as a starting point, not as shipped code.

**Blocked until decided:** any automation that needs root (package
installs, system services, Tailscale daemon control as root), and any
documentation that implies Roan can do it.

## 3. Plugin isolation (T66)

**Question:** are home plugins trusted code, or must Roan contain them?

**Current state**

- Plugins run in-process with the daemon's rights; a plugin can import
  `node:fs` and read the home. The Plugins screen says so
  (security.md §11; `src/plugins/loader.ts` header).
- The cheap half is enforced: a home plugin must declare `capabilities`
  (`tools` / `web-providers`) in `plugin.json`, unknown capabilities fail
  the load, the registrar refuses undeclared registrations, the entry
  module is confined to the plugin folder (realpath, so symlinks do not
  escape), the plugin id must match its folder, and shadowing a core or
  another plugin's tool/provider is refused (`src/plugins/loader.ts`,
  proof `src/plugins/loader.test.ts`).
- Home plugins are loaded from `<home>/plugins/` at boot with no
  per-device trust approval. Contrast hooks: synced `hooks.json` runs
  only after per-device approval of the exact content (ledger T64).
- `plugins/` is not in the env sync list (`src/env/types.ts`:
  `ENV_ROOT_DIRS` is `memory`, `skills`, `mcp`, `imported`), so today a
  home plugin is placed on one device by hand and does not travel. Any
  comment implying a plugin "arrives through the synced home" describes a
  future that has not shipped; that future is what this decision gates.

**Options**

| Option | Cost / risk |
|---|---|
| A. Trusted code (current): declared capabilities, honest labelling, no isolation | Cheapest. Anyone or anything that can write into `<home>/plugins/` gets daemon rights at next boot; the capability declaration is audit, not a boundary. |
| B. Trust gate, still in-process: per-device approval of the exact plugin content hash, like hooks (T64), re-asked on change | Small. Stops silent arrival, does not contain approved code; approval fatigue if plugins change often. |
| C. Child process per home plugin, small RPC for tools and web providers; optionally Node permission-model flags for the child | Real boundary for crashes and casual snooping; a determined plugin still has the child's OS rights unless permission flags hold. Tool/provider interfaces are async (`src/types.ts`, `src/web/types.ts`), so RPC is feasible, but it is a new protocol, lifecycle, and error surface. On Android the daemon runs in-process on libnode; whether a child process can be spawned there is unverified — home plugins may have to be desktop-only. |
| D. Bundled plugins only: refuse home plugins entirely | Safest and simplest; kills the extension point the loader and Plugins screen exist for. |

**Recommendation:** C before any plugin sync, sharing, or install-from-
elsewhere feature; until then A with its honest labelling, and do not add
`plugins/` to the env. If home plugins turn out not to matter, D is the
cheaper honest answer — but choose it, do not drift into it.

**Implementing it touches:** `src/plugins/loader.ts` and `context.ts`
(registrar becomes an RPC stub), a child entry point and message protocol,
tool surface and web registry registration from child announcements,
Plugins screen copy and per-plugin status, security.md §11, and tests with
a hostile plugin (reads outside its folder, hangs, crashes) proving the
daemon survives. No new dependency: `node:child_process` and stdio JSON.

**Blocked until decided:** syncing or sharing plugins between devices, any
plugin gallery/install flow, and calling plugins sandboxed or isolated in
any user-facing text.

## 4. Share links (C05/S56)

**Question:** can a conversation be shared as a link, and who hosts it?

**Current state**

- No share-link code exists (ledger C05/S56). What exists is file export:
  the `export` frame writes a conversation as markdown plus one
  self-contained HTML file — own styles, no scripts, no external requests,
  only the named session, never tool calls/results or env snapshots
  (`src/chain/export-html.ts`, `src/daemon/requests.ts`); attachments
  become a folder beside it. On Android a copy can land in the downloads
  window for the share sheet.
- A sent file cannot expire or be revoked. `roan://` deep links open the
  app; they are not share links and carry no conversation.
- Hosted, revocable links are not in the deliberate-exclusion list
  (ledger §1.4), which is why this is a decision and not a refusal — but a
  hosted link needs a host, and rule 1 says there is no central service.

**Options**

| Option | Cost / risk |
|---|---|
| A. File export only (current): share the HTML/markdown file however the owner likes | No host, no account, works offline. No expiry, no revocation, no live updates; the recipient needs the file, not a URL. |
| B. Hosted revocable links on a Roan-run service | The familiar product shape, and a central service holding conversation copies — against rule 1 and the no-center design in [../PLAN.md](../PLAN.md). Also an abuse, takedown, and data-retention obligation. |
| C. Own-node link: one of the owner's devices serves a read-only snapshot at an expiring, revocable token URL | Center-less, but the link dies when that device sleeps, and reaching it from outside needs the tailnet or a public route the school network may block. The serving surface must never become chain access: snapshot only, token hashed, expiry and revocation as chain events so every device agrees. |
| D. Encrypted blob link: upload ciphertext somewhere, key in the URL fragment | Still needs somewhere to put the blob; revocation is deleting the blob, which the host controls. Complexity without removing the host. |

**Recommendation:** A. Decide against hosted links explicitly so the
exclusion list is honest; polish the file path (share sheet, attachment
folders) instead. Revisit C only if a real recipient workflow needs a URL
and accepts "the owner's laptop must be awake".

**Implementing it touches** (A as a decision): ledger §1.4 gains the
exclusion, guide/privacy wording states files cannot be revoked. (C, if
ever chosen: a snapshot renderer reusing `export-html.ts`, token mint/
revoke frames and screen, a read-only HTTP route on the control listener
with its own auth story, security.md, and abuse tests.)

**Blocked until decided:** revocable, expiring, or live share links, and
any comparison-table claim of parity with hosted chat products on sharing.

## 5. Session tabs (C03)

**Question:** one conversation on screen, or several open at once?

**Current state**

- One active session per device view: `web/src/App.tsx` renders the single
  `activeSession`; switching is through the rail/session list, and
  `selectSession` is a local view choice (`web/src/chain.ts`). There is no
  tab strip (ledger C03).
- Switching is not lossy: the composer parks each session's draft,
  attachments included, keyed by session (`web/src/components/Composer.tsx`),
  and queued messages are shown for the active session.
- One writer per turn is a ground rule (rule 3), and approvals, the queue
  strip, and the controlling-device bar all assume one conversation in
  front of the owner.

**Options**

| Option | Cost / risk |
|---|---|
| A. Decide against: single active session, rail switching (current) | Matches the one-screen rule and the phone. Desktop users who live in tabs keep switching; no parallel reading. |
| B. View tabs: several conversations open, one visible, still one turn at a time | Moderate UI work. Open-tab state must be decided under rule 9: synced (same tabs everywhere, surprising on the phone) or ephemeral view state (an exception to argue). Approval and queue routing must name their session unambiguously. |
| C. Tabs with parallel turns in different sessions | Breaks rule 3's one-writer assumption on a single node, interleaves chain appends, and makes approval cards ambiguous. Needs decision 1 first, and probably a rule change. |
| D. Split view / side-by-side conversations | Desktop-only shape in a single-UI product; doubles the transcript/composer surface on the smallest screens. |

**Recommendation:** A for now. The rail plus per-session drafts already
cover switching; tabs are convenience, not capability. If switching pain
is proven in real use, B is the build — view tabs only, never parallel
turns without revisiting rule 3 and decision 1.

**Implementing it touches** (B, if chosen): `web/src/App.tsx` layout and
rail, `web/src/chain.ts` snapshot (open tabs, active tab), composer draft
keying (exists), queued/approval/controlling bars naming their session,
keyboard shortcuts, phone layout, and a rule-9 call on whether open tabs
sync.

**Blocked until decided:** simultaneous-conversation claims, and any
parallel-turn work.

## 6. Default-ask posture on a fresh home (T22/A06)

**Question:** when a brand-new chain is created, how much may the agent do
before it first asks?

**Current state**

- Three synced presets exist — Ask, Accept-edits, Open — over the per-tool
  rules and guard, with a Settings → Permissions card and a titlebar
  indicator (`src/tools/permission-mode.ts`, `web/src/panels/PermissionModeCard.tsx`;
  ledger T22). Read-only tools never ask because of the mode; a learned
  allow silences the mode; an explicit per-tool ask still asks; dangerous
  shell lines, secret-looking content, and policy asks ask in all three
  modes, learned allow or not.
- The default is Open: `DEFAULT_PERMISSION_MODE` is `"open"` and the
  settings default is `permissionMode: "open"` (`src/daemon/settings.ts`).
  A config file that simply lacks the field also parses as Open, so
  flipping the parser default would silently change existing homes, not
  just fresh ones.
- Joining a chain adopts its synced `permissionMode` (rules 9–10); the
  fresh-home question only applies to creating a new chain.
- Relayed calls are judged on the executor with `ask` turned into `allow`
  for ordinary work, hard refusals intact (`src/daemon/relay.ts`;
  security.md §12). That is a separate posture this decision does not
  settle.

**Options**

| Option | Cost / risk |
|---|---|
| A. Keep Open for fresh homes (current) | No approval fatigue; a new user's first turn can run shell and edits unasked, guarded only by dangerous-line asks. The titlebar shows "Open", but a first-run user may not know what it means. |
| B. Fresh chain starts in Ask | Safest first impression; every mutating tool asks, including edits, which teaches new users to approve reflexively or to switch to Open immediately. |
| C. Fresh chain starts in Accept-edits | Edits in the workspace run free; shell, browser, computer, sends, deletes, and unknown/MCP/plugin tools ask. Middle friction, and the asks that remain are the ones worth reading. |
| D. No silent default: onboarding asks the owner to pick, with C preselected | Most honest consent; one more first-run screen, and the pick still needs a preselection for anyone who taps through. |

**Recommendation:** C, with D's visibility: a newly created chain seeds
Accept-edits and the setup guide names the mode and where to change it.
Existing homes and joined chains keep whatever they have.

**Implementing it touches:** chain-creation seeding (not the parser
fallback, so old configs missing the field do not flip), `src/daemon/settings.ts`
defaults only if fresh-home and missing-field are distinguished, onboarding/
setup-guide copy, guide first-run wording, and tests proving: fresh create
→ Accept-edits, existing config without the field → unchanged, join →
adopted mode wins. Security.md §3 and ledger T22/A06 update in the same
commit.

**Blocked until decided:** claiming Roan is safe-by-default for new users,
and changing the default by flipping one constant.

## 7. Daemon survives window close (S02)

**Question:** on desktop, does closing the window stop the node?

**Current state**

- Closing the window kills the daemon: the shell stops the sidecar on
  window `Destroyed` and on app `Exit` (`src-tauri/src/lib.rs`), with the
  comment "when the window goes, the agent goes with it". Ledger S02:
  "decide + implement supervisor". [../PLAN.md](../PLAN.md) records this
  as the shipped behaviour, reversed from the original design.
- Consequences today: cron schedules, notifications, peer sync/relay, and
  a running turn all stop with the window; the node catches up on return.
  Start-at-login exists as a synced opt-in (`autostart`, default off;
  `src/daemon/login-item.ts`) but it opens the app at login — it does not
  keep the daemon alive after close. Real login behaviour on
  Windows/macOS/Linux is unverified (ledger S04).
- Android is the opposite shape: a foreground service keeps the node
  running with the app closed (ledger S13, emulator proof only).
- One daemon per home is enforced by a pid lock (`src/daemon/singleton.ts`),
  so a surviving daemon and a reopened app must agree on reattach vs
  respawn; today the shell always spawns a sidecar. What happens if a
  daemon is already running (started by hand) when the app opens is
  unverified here.
- The Tauri tray feature is not enabled (`src-tauri/Cargo.toml`:
  `tauri` with no features), so there is currently no tray icon, menu, or
  background presence of any kind. The Rust shell is uncompiled on the
  build machine used for these rounds; native behaviour is unverified.

**Options**

| Option | Cost / risk |
|---|---|
| A. Window close stops the node (current) | Predictable privacy/battery story: closed means off. Cron, relay, and turn-finished notifications silently do nothing while closed. |
| B. Opt-in keep-running: a synced setting, default off; closing the window leaves the daemon up, tray/menu icon shows it and offers Quit | The owner chooses per fleet (rule 9: the switch syncs; the effect is desktop-only). Needs tray, reattach-on-reopen, update-while-running handling, and an approval story when a question arrives with no window. Risk: owner forgets it is running. |
| C. Always survive, tray quit only | Node is always present like Android; surprises anyone who closes the window to stop the agent, and drains laptop battery for a default nobody chose. |
| D. Separate OS service/daemon install, app is only a window | Cleanest supervision, biggest install/uninstall and permission surface per OS; the app stops being self-contained. |

**Recommendation:** B. Default stays today's behaviour; the owner who
wants cron and relay while the window is closed turns it on and gets a
visible tray presence with a real Quit.

**Implementing it touches:** `src-tauri/src/lib.rs` window-event handling
and sidecar ownership, enabling Tauri's tray feature (existing dependency,
new feature flag — compile unverified here), a synced setting plus
Settings screen row, reattach logic against the singleton lock and control
credential, login-item target (app vs daemon), updater behaviour while the
daemon runs, PLAN.md's status note, and guide wording. Native proof on
real Windows/macOS/Linux is part of done, not a follow-up.

**Blocked until decided:** promising scheduled work, notifications, or
peer availability while the desktop window is closed; README/PLAN wording
that says the daemon keeps running (ledger §1.5 already flags the stale
claim).

## 8. Code signing for MSI/DMG (S08)

**Question:** do the desktop installers carry an OS-trusted signature?

**Current state**

- Windows MSI: no Authenticode signature in `release.yml`; the release
  notes warn about the SmartScreen prompt, and the updater copy says the
  same (`src/packaging/github-releases.ts`).
- macOS DMG: ad-hoc signed (`APPLE_SIGNING_IDENTITY: "-"`) so Apple
  Silicon does not report the app as damaged; users still get a Gatekeeper
  prompt (right-click → Open). No Apple Developer certificate, no
  notarization (`.github/workflows/release.yml`).
- Two other signatures do exist and must not be confused with OS signing:
  the Tauri updater signature on release artifacts (verified by the
  in-app updater before install), and the Android APK's own release key,
  checked against `signing/android-cert-sha256.txt` before publishing.
  Linux deb/rpm/pacman packages have no distro/OS signature; the updater
  signature covers the deb/rpm feed entries, and the pacman tarball is a
  manual download checked against the published SHA-256.
- Ledger S08 marks this "out of scope this pass"; installers have never
  been launched on real Windows/macOS (ledger S01).

**Options**

| Option | Cost / risk |
|---|---|
| A. Stay unsigned/ad-hoc, keep the warnings (current) | No certificate cost, custody, or renewal. Every new user meets SmartScreen/Gatekeeper; managed school devices may refuse unsigned installers outright (unverified). |
| B. Windows Authenticode only | Certificate purchase and CI secret custody (exact price and identity requirements unverified — check at purchase time); SmartScreen reputation still builds over downloads, so the prompt may not vanish on day one (unverified). macOS prompt remains. |
| C. Apple Developer ID + notarization only | Paid Apple developer account (price unverified here), notarization step in CI, hardened-runtime/entitlement fallout to debug. Windows prompt remains. |
| D. Both B and C | The friction-free install story; two certificates, two renewals, two CI secret sets to protect — a leaked signing key is a supply-chain incident. |

**Recommendation:** D before distributing beyond the owner and people who
will happily click through warnings — in practice, before classmates
install it on school laptops. Until then A is honest as long as the
warnings stay in the release notes and guide.

**Implementing it touches:** `release.yml` signing/notarization steps and
CI secrets, Tauri bundle configuration, `scripts/check-release.mjs` audit
expectations, release-notes and guide install wording (remove the
warnings only when the signature is real), and a real-device install proof
per OS. Certificate custody and renewal need an owner-held record, not a
repo file.

**Blocked until decided:** friction-free install claims, and removing the
SmartScreen/Gatekeeper guidance from the guide.

## 9. libnode ABIs (S12)

**Question:** which Android CPU architectures get a daemon?

**Current state**

- arm64 only: `release.yml` runs `scripts/android-daemon.sh arm64-v8a`, so
  the published APK carries libnode and a Rust shell for `arm64-v8a` alone.
  On any other ABI the app has no Node runtime and therefore no daemon —
  the phone would not be a node.
- The script already knows three ABIs: `arm64-v8a`, `armeabi-v7a`, and
  `x86_64` map to libnode builds; `x86` has none and fails by name
  (`scripts/android-daemon.sh`). It prunes `jniLibs` and rewrites the
  gradle ABI filters to exactly what was asked for, so one APK is one ABI
  today by construction.
- The release workflow installs Rust targets for all four Android ABIs,
  but the ABI filters keep the extra shells out of the APK. Unstripped
  Rust symbols are noted in the script at roughly 160 MB per ABI before
  gradle stripping; the stripped per-ABI size is unverified here.
- Android proof so far is emulator-based (ledger S13/S17); a real phone
  is still open, and no non-arm64 device has been tested.

**Options**

| Option | Cost / risk |
|---|---|
| A. arm64 only (current), stated plainly | One APK, one test matrix. 32-bit phones and x86_64 emulators/Chromebooks cannot install or cannot run the daemon. |
| B. Add `armeabi-v7a` (32-bit ARM) | Covers older/cheaper phones. 32-bit Node limits and libnode build quality on that ABI are unverified; every release gains a build and a device to test. |
| C. Add `x86_64` | Covers emulators and some Chromebooks — useful for development and classroom hardware. Same build/test cost as B; few real phones need it. |
| D. One fat APK with every ABI | One download for everyone, largest APK, and the script's prune-to-one-ABI logic must be reworked; update downloads grow for arm64 users who gain nothing. Separate per-ABI APKs avoid that but need asset naming and a picker the owner understands. |

**Recommendation:** A until a named device needs another ABI, then add
that one ABI as a separate APK (B or C as the device dictates), not a fat
APK. State "Android (arm64)" wherever support is claimed in the meantime.

**Implementing it touches:** `release.yml` Android job (matrix or repeated
script runs), APK asset naming and the publish job's expected-asset list,
version-code handling per ABI if split APKs ever share a store listing
(unverified), guide install wording, and a real-device or emulator proof
per added ABI. `scripts/android-daemon.sh` itself already accepts the ABI
list.

**Blocked until decided:** unqualified "Android" support claims, and
installing on 32-bit or x86_64 devices.

## 10. CLI bin shipping (S10)

**Question:** is `roan` a shipped product surface, and where does it ship?

**Current state**

- The bin exists and works: `package.json` declares `bin: { roan:
  build/cli/cli/roan.js }`, `files`, `build:cli`, and a `prepare` hook;
  round 5 verified pack → install to a temp prefix → `roan --help` exits 0
  and a bogus verb exits 2 (ledger S10; proof `tests/cli.test.ts`).
- Six verbs — `state`, `sessions`, `send`, `new`, `export`, `restore` —
  speaking only the control port through `sdk/client.ts`
  (`cli/roan.ts`, [../cli/README.md](../cli/README.md)). It offers nothing
  the app does not, and needs a running daemon plus Node ≥ 22.
- There is no npm registry package; install is from a checkout or a packed
  tarball. [../PLAN.md](../PLAN.md) records distribution as Tauri
  installers plus an APK, "no npm package".
- The tension is explicit in the ledger: rule 8 and "no second interface"
  (AGENTS.md) versus a CLI at all. It is kept secondary — scripts and
  recovery — pending the owner confirming it may ship.

**Options**

| Option | Cost / risk |
|---|---|
| A. Keep secondary: checkout/tarball only, no registry, no advertising, no CLI-only verbs (current shape, owner-confirmed) | Scripts and recovery keep working; the app stays the interface. The exception to rule 8 must be written down, or every future agent re-litigates it. |
| B. Publish to npm | `npm i -g roan` convenience; a registry name to own, versioning and support expectations, and steady pressure to grow verbs until it is a second interface. |
| C. Ship inside the desktop installers, on PATH | No Node prerequisite; installer/PATH work per OS, and the CLI version then rides the app release train. Still a second interface to keep honest. |
| D. Remove the bin; keep `cli/` as a repo-only dev/recovery script | Cleanest rule-8 story; loses the verified installable recovery path, including `restore` when the app will not open. |

**Recommendation:** A, confirmed explicitly: secondary, scripts/recovery,
nothing the app lacks, no registry. Record the exception in AGENTS.md
rule 8's neighbourhood and PLAN.md so the tension is settled, not
rediscovered.

**Implementing it touches** (A as a decision): AGENTS.md and PLAN.md
wording, ledger S10's next-step column, `cli/README.md` (already states
the shape). No code change. (B or C would additionally touch release
workflow, versioning, and support docs.)

**Blocked until decided:** advertising a CLI anywhere user-facing,
publishing to a registry, and adding any verb the app does not have.

## 11. Memory auto-apply vs approval (round 7 note)

**Question:** which memory writes need the owner's approval before Roan
remembers them?

**Current state** (checked in code, not assumed)

- Distilled facts queue. After a turn, at most three facts are distilled
  from the finished session (`src/memory/distil.ts`, `MEMORY_CAP`) and
  appended as `memory_candidate` events — synced to every device,
  remembered by none (`src/daemon/turns.ts`). No fold hands a pending
  candidate to `MEMORY.md`, the prompt, or recall; approval (optionally
  with edited text) appends a `memory_decision` and only then does the
  fact land; rejection is final for that wording and the distiller will
  not propose it again (`src/memory/fold.ts`). The review queue is the
  Memory screen's "Waiting for your review" list, approve/edit/reject
  (`web/src/panels/MemoryReview.tsx`, frames in
  `src/daemon/memory-frames.ts`; proof `src/memory/review.test.ts`,
  `tests/walking-review.test.ts`). This replaced auto-apply in round 7
  (ledger, round 7 gate: "semantics change, was auto-apply").
- In-turn memory-tool writes apply immediately. The `memory` tool writes
  `MEMORY.md`/`USER.md` directly through `MemoryStore`
  (`src/tools/context-tools.ts`, `src/context/memory.ts`); those files are
  env and travel (`src/env/types.ts`). There is no candidate, no approval,
  and the tool result says "stored".
- Owner-typed facts apply immediately: adding or replacing a fact on the
  Memory page appends a plain `{ text }` memory event, which folds as an
  applied fact (`src/daemon/requests.ts`, `foldFacts` in
  `src/memory/fold.ts`). Facts remembered before the queue existed were
  not retroactively un-applied.
- So today's rule is a split: invisible background distillation waits for
  approval; visible in-turn tool writes and the owner's own typing apply
  at once. UI copy is scoped correctly ("Nothing here is remembered until
  you approve it" — here meaning the queue).

**Options**

| Option | Cost / risk |
|---|---|
| A. Keep the split (current): distilled facts queue; memory-tool and owner-typed writes apply | Distillation is the invisible path and it is gated; "remember this" in a chat works instantly and visibly in the transcript. A model can still store a wrong fact mid-turn without a prompt; forgetting is the remedy. |
| B. Queue everything model-initiated, memory tool included; only owner-typed facts apply directly | One honest rule. Breaks "remember this" expectations unless the tool result and UI say "proposed, waiting for review"; replace/remove of existing facts also need a queue shape, or they stay a loophole. |
| C. Auto-apply distilled facts again, with a notice and one-tap undo | Zero review friction; reintroduces the round-7 problem — wrong facts silently shape every future prompt on every device until noticed. |
| D. Synced setting: owner chooses approval vs auto-apply for distilled facts (default approval) | Choice without code forks; one more switch, and auto-apply's risk returns for whoever flips it. Does not settle the memory-tool half. |

**Recommendation:** A. The split matches visibility: what the owner did
not see being written waits; what happened in front of them applies. Keep
the copy scoped so the queue never implies a blanket guarantee.

**Implementing it touches** (A as a decision): no behaviour change;
PLAN.md's memory paragraph and guide wording already describe the queue —
check they do not overclaim, and close the ledger note. (B, if chosen:
`src/tools/context-tools.ts` and `MemoryStore` write path become candidate
appends, tool-result wording, Memory screen queue gains tool proposals,
tests for add/replace/remove. D: a synced setting, settings screen row,
distil path branch.)

**Blocked until decided:** the blanket claim "nothing is remembered
without your approval" in any user-facing text, and treating the review
queue as covering the memory tool.
