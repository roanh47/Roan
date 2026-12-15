# Security

The rule is one line in `AGENTS.md`: secrets never travel — not in events, not in
the session log, not in a commit, not in an error message. This page describes the
machinery that exists to hold that line, file by file, and what each piece does
not cover.

One caveat changes how everything below reads: most of this machinery is written
and tested but not on the path a turn takes. `src/tools/policy.ts` (its
`decide()`) and `src/tools/secrets-scan.ts` have a test file and no caller that
matters (the shell allowlist is the exception since the tool guard, section 7):
`policy.ts` is imported only for its
`isInsideWorkspace` path helper (by `tools/exec.ts`, `tools/move.ts` and
`workspace/library.ts`, none of which is the `run_shell` the model gets), and
`src/protocol/redact.ts` is imported only by `connectors/github.ts` and
the audit store. The sections say so where
it matters, and section 8 lists it in one place. What actually keeps a key out of
the chain today is the first section.

## 1. What travels, and what stays

The env is the part of `~/.Roan` that goes into the chain: the root files
(`AGENTS.md`, `SOUL.md`, `IDENTITY.md`, `USER.md`, `MEMORY.md`, `config.json`,
`cron.json`, `hooks.json`, `providers.json`, `policy.json`, `webhooks.json`,
`generate.json`) plus everything under `memory/`, `skills/`, `mcp/` and
`imported/`. That list is
`ENV_ROOT_FILES`/`ENV_ROOT_DIRS` in `src/env/types.ts`, and it is exhaustive: the
comment there says `secrets/`, `workspace/` and `synced-workspace/` are never
read, written or moved by anything in `src/env/`, and `collectEnvEntries` in
`src/env/pack.ts` walks only those two lists. The daemon publishes this snapshot
every ten seconds when it changed (`publishEnv` in `src/daemon/env-sync.ts`,
started by `main.ts`), so the env really does travel now.

`secrets/` is where the per-machine material lives. `src/daemon/paths.ts` puts
`identity.json` at `~/.Roan/secrets/identity.json`, and `saveIdentity` in
`src/daemon/identity.ts` writes it with mode `0600` and chmods it to `0600`
afterwards, so the chain token is not world-readable.

**The model key travels on purpose** (AGENTS rule 7): `config.json` carries the
base URL, model, provider and the API key, and it is part of the env snapshot.
That is what lets a device that joins answer on its own. Consequences, stated
plainly: the key is in every device's `chain.db` and in the chain's history, it
is not encrypted at rest (the file is plain JSON at `0600`), and anyone who can
read a `chain.db` or the chain's export can read the key. Treat a chain copy as
being as sensitive as the provider key itself. `providers.json` saves keys the
same way. `secrets/` keeps only the node id, the peer token and the control
credential, which never travel.

### The control credential

The control socket is the whole app — read the chain, send messages,
approve tools, change settings — and loopback never proved the caller
was the app: any local process could speak it, and so could any website
the owner visited, because a page can open a WebSocket to 127.0.0.1. The
daemon therefore requires a per-device secret: 32 random bytes, hex, in
`secrets/control-token` (0600, generated on first start, never synced,
logged or put in the chain; `src/daemon/control-credential.ts`). Clients
present it as a WebSocket subprotocol, a bearer header, or a `?control=`
query; unauthenticated upgrades are refused 401 before any frame is read,
and a browser Origin that is not the app (the shell's tauri origin, a
loopback or tailnet page) is refused 403 even with the token.

How the first-party UI gets it: the desktop shell ensures the file before
spawning the daemon and hands the value to its own webview; the Android
activity reads the file and does the same; a browser on the device gets
it injected into the page the daemon serves, on loopback requests only;
the CLI and SDK read the file. A tailnet browser is served the page
without it and pairs instead: from an authenticated session (Settings
→ Devices → Pair another browser) the owner mints a one-time code —
80 bits, grouped base32, five minutes, stored only as a hash, never
logged — and the second browser redeems it once at `POST /pair` for
the token, by opening the pairing link (`?pair=…`, stripped before
redemption; the link is the QR payload, shown as text because the
bundle has no QR renderer) or typing the code into the pairing box.
Redemption is origin-checked and rate-limited per source, the code
burns after ten failed attempts, and minting a new code kills the
old one (`src/daemon/control-pairing.ts`). Pasting the token itself
(`?control=…`) still works for the owner's own scripts, but pairing
is the path that keeps the long-lived secret out of URLs and chats.
That is a deliberate change: tailnet peers no longer have implicit
control of a device. `/log` is likewise loopback-or-credential now.

Honest limits: a process running as the owner can read the file or fetch
the loopback page, so this does not defend against the owner's own
account being compromised. It defends against other OS users, sandboxed
apps that can reach loopback but not the home, malicious websites, and
tailnet peers.

## 2. What a leak would look like

Four exits, and what guards each today.

**Events.** An `Event` is `{ v, chain, seq, id, node, ts, type, data }`
(`src/protocol/types.ts`) and `data` is opaque to the transport.
`src/daemon/turn-runner.ts` fills it verbatim: `tool_start` becomes a `tool_call`
whose `args` are the model's raw argument string, `tool_end` becomes a
`tool_result` carrying the tool's full output, and an `error` event carries
`err.message` unchanged. Tool output
includes file contents, so `read_file` on a key file puts that key in the chain if
nothing upstream stopped the read. There is no redaction call on this path.

**Session log.** The session log is the chain: append-only rows in
`~/.Roan/workspace/chain.db` (`src/daemon/paths.ts`), written by
`src/chain/store.ts`. There is no second text log today: nothing in `src/daemon/`
writes one, and `.gitignore` ignores `*.log` in case one appears.

**Error messages.** `src/providers/anthropic.ts` and `src/providers/google.ts`
each keep a one-line `redact`/`scrub` that replaces the configured API key
literally (`text.split(apiKey).join("[redacted]")`) before an error leaves the
module. `src/providers/openai-compat.ts` has no equivalent. Any error that
survives that becomes an `error` event via `turn-runner.ts` and is appended to the
chain, so the provider that does not scrub is the one whose error text can carry
key-adjacent material.

**Commits.** `.gitignore` covers `node_modules/`, `dist/`, `*.log` and `.env`.
There is no pre-commit hook (`.git/hooks` holds no active hook) and no scanner in
`scripts/` (only `scripts/gen-catalog.mjs`). Protecting a commit is a review
discipline, not a mechanism.

## 3. The tool policy: allow, ask, deny

`src/tools/policy.ts` defines `Decision = "allow" | "ask" | "deny"` and a
`decide(policy, toolName, toolArgs)` that returns a verdict plus the reason the UI
shows.

The default policy, `defaultPolicy(workspace)`, allows the readers (`read_file`,
`list_dir`, `glob`, `grep`, `read_many`, `outline`, `tree`, `stat`, `hash`,
`git_status`, `git_diff`, `git_log`, `web_search`, `web_fetch`, memory/skill
readers, `research`) and asks for anything that writes, moves, deletes, executes
or leaves the device (`write_file`, `edit_file`, `move_path`, `mkdir`,
`delete_path`, `run_shell`, `process`, `run_on_node`, `delegate`, `computer`,
`generate_image`, `browser`). With no explicit entry, the fallback splits by
capability: a tool in `WRITE_TOOLS` gets `ask`, everything else gets `deny` — an
unlisted tool is not assumed harmless.

`ask` is not a second-class allow. The registry interface in `src/tools/registry.ts`
puts `ask` tools in `allowed()` as well as `needsApproval()`, with the comment
that the agent may try them and the UI is the gate. `get()`/`has()` still return
`undefined` for anything the policy denies, so a denied tool does not exist as far
as the loop is concerned.

**The owner's file.** `<home>/policy.json` is read once at daemon start:

```json
{ "tools": { "run_shell": "deny", "write_file": "allow" }, "extraDenyDirs": ["~/code/private"] }
```

`parsePolicy` merges it over the defaults, refuses an unknown decision word or a
non-list `extraDenyDirs`, and a broken file is logged and ignored rather than
breaking turns. The daemon hands the merged policy to `guardTool`, which calls
`decide(policy, tool.name, args)` before every call: `deny` throws before the
tool runs, `ask` puts the policy's reason in front of the owner. A tool the file
does not name keeps the chain's live `tool_rule` behaviour, so MCP and plugin
tools are never denied by omission.

**Does not cover:** the registry's own `decide`/`buildRegistry` still have no
caller, and the file's `extraDenyDirs` is applied by `decide`'s path rules only
for tools routed through the guard with their arguments (which is every tool of
a turn). Approval remains a chain event one layer up (`askPermission` →
`approval_request` → `tool_approve`).

## 4. Path rules, including `secrets/`

Inside `decide`, arguments win over the declared verdict: path checks run first,
and a violation returns `deny` even when the policy says `allow` for that tool.
`pathViolation` treats a path as bad when

- it resolves outside `policy.workspace` (`isInsideWorkspace`, `..` included);
- any path segment equals a name in `PROTECTED_DIRS` — `secrets`, `.ssh`,
  `.gnupg` — compared case-insensitively, at any depth;
- it falls inside a directory listed in `extraDenyDirs`; an entry containing a
  separator is resolved as a path, a bare name is added to the segment set;
- it ends in `.pem`.

Resolution is `realpath`-based for the part of the path that exists
(`resolvePath` in `src/tools/policy.ts`), so a symlink pointing at `~/.Roan/secrets`
resolves to the protected path and is caught. Missing tail segments stay lexical,
so a path that does not exist yet is still judged by its spelling.

Arguments are read from keys that name a path: `path`, `paths`, `file`, `files`,
`filename`, `filepath`, `file_path`, `target`, `targets`, `target_path`, `source`,
`src`, `dest`, `destination`, `dir`, `directory`, `cwd`, `root`. Nested objects are
walked to depth 4 (`MAX_ARG_DEPTH`).

**Does not cover:** the inspection is key-name based, so a path that arrives in
another field is invisible — `run_shell`'s `command` and a tool's `content` are
not among the keys, which means `run_shell` can `cat` a file the read tool would
have refused. Nesting deeper than 4 is not walked. Only `*.pem` is caught by
extension; a private key named `id_rsa` or a `.env` is not. And per section 3,
`decide` has no caller: the check that would deny `secrets/` is not invoked by
`agent.ts`, `turn-runner.ts` or `registry.ts`. Section 9 describes the one
setting that relaxes the containment rule, and what it still refuses.

## 5. Redaction and the home directory

`src/protocol/redact.ts` is the module written for this rule: "redaction for
everything that leaves the process". Three entry points share one rule set.

`redact(text)` replaces, in this order: any PEM private-key block (an unterminated
one is taken to run to the end of the text), the credential after
`Authorization: Bearer|Basic|Token`, the userinfo in `scheme://user:pass@host`, and
token shapes — `sk-…` (including `sk-ant-`, `sk-proj-`, `sk-svcacct-`),
`github_pat_…`, `ghp_/gho_/ghu_/ghs_/ghr_…`, `xox[abeprs]-…`, Google `AIza…`, and
AWS `AKIA`/`ASIA` key ids. `extraPatterns` can add expressions. Replacement text
is `[redacted]`, which no rule matches again, so a second pass over the same
string is a no-op and cannot grow it.

`redactDeep(value)` applies `redact` to every string in a plain object or array,
without mutating the input, and turns a self-reference into `"[circular]"` rather
than recursing forever. `redactUrl(url)` drops `user:pass@` entirely and keeps
the name but not the value of query parameters whose name matches
`key|token|secret|password|sig`, then passes the rest through `redact` so a token
in the path is caught too.

The home directory is collapsed last, by `collapseHome`: literal occurrences of
the user's home path (from `os.homedir()`, or `options.home`) become `~/`, so a
workspace path in a log line reads `~/Roan` and not `/home/<user>/Roan`. It is a
literal split, not a pattern, so a home path containing regex metacharacters
cannot corrupt the substitution.

**Does not cover:** the module's own header calls it a best-effort scrubber for
"the credential shapes this project actually emits", and that is the honest
summary. There is no entropy heuristic, so a password, a JWT, an AWS *secret*
access key, a database URL whose password is not in userinfo, a session cookie,
or a hex key in prose all pass through unchanged. `redactDeep` returns class
instances, Maps and Dates by reference untouched, so strings inside them are not
scrubbed. `collapseHome` only knows one home, and only whole occurrences.

The larger gap is reach: `src/protocol/redact.ts` is imported by
`src/connectors/github.ts` and the audit store; the connector has no route,
and the audit log is the live caller. `src/protocol/index.ts` — the protocol's single import
surface — does not re-export it. `src/daemon/diagnostics.ts` still carries a
private copy of a few patterns plus its own `collapseHome`, with a comment saying
`redact.ts` "does not exist yet"; that comment is now wrong, but the module has
no caller either, so nothing is scrubbed through either path. Event payloads are
never redacted.

## 6. The secrets scanner

`src/tools/secrets-scan.ts` answers "is there a key in this tree", for a repo or a
workspace, without printing it. `scanForSecrets(root, options)` returns
`{ findings, scanned, skipped, truncated }`; each finding is a file (relative,
forward slashes), a 1-based line and column, a `kind`, and a preview.

Nine rules, ordered so `sk-ant-` is not reported as `sk-`: `anthropic-key`,
`openai-key`, `github-token`, `slack-token`, `google-api-key`,
`aws-access-key-id`, `bearer-token`, `private-key`, and `assigned-credential`
(a key name containing `api_key|secret|token|password|passwd|client_secret`
followed by `=` or `:` — `.env`, YAML and TOML lines). The assigned-credential rule
drops values that look like placeholders (`${…}`, `change_me`, `your_…`, `xxx`,
`…`), deliberately biased toward a false positive over a miss.

The preview is the finding's only rendering of the value: first four and last four
characters with `…` between, and anything 12 characters or shorter becomes a bare
`…`, so the preview can never be the whole secret.

Traversal skips `node_modules`, `.git`, `dist` and `build`, skips symlinks, files
over 1 MiB, and files whose first 8 KiB contain a NUL byte (binary). Unreadable
directories count as `skipped` and never throw. Defaults are 2000 files and 500
findings; hitting either sets `truncated`, so a clean result is only clean if
`truncated` is false.

**Does not cover:** it reads text only — a key inside an image, a PDF, a SQLite
file or a `.zip` is not found. It only knows the nine rule shapes, so a generic
high-entropy secret, a JWT or a bare hex key is missed (the same blind spot as
section 5). Only `scanForSecrets`' own test calls it: there is no tool, no
pre-commit step and no daemon call that runs it, so nothing scans a workspace
before a turn or a commit today.

## 7. The shell command allowlist

`src/tools/shell-allowlist.ts` classifies a command line before anything runs it.
It never executes and never expands: `splitRaw` cuts the string lexically on
`&&`, `||`, `;`, newlines and a single `|`, with single and double quotes
protecting their contents, so `echo 'a && b'` stays one segment. Each segment is
judged by the first matching rule and the worst verdict wins —
`deny` > `ask` > `allow`.

`defaultRules` denies `rm -rf /`, `sudo`/`doas`, `chmod 777`, `mkfs`, `dd` writing
to `/dev/`, `sh -c` combined with `curl`/`wget`, a force push to a protected
branch, and redirects or writes into `/etc`, `/usr`, `/boot`, `/dev`. A whole-line
rule catches fork bombs, because their danger is in the combination of segments.
It allows read-only commands (`ls`, `pwd`, `cat`, `head`, `tail`, `wc`,
`git status|diff|log`, `node --version`) and the workspace's own checks
(`npm run typecheck`, `npm run build`, `npm test`). It asks for `git push`,
state-changing git verbs, `rm`, and dependency or publish commands. A pipeline
that feeds a downloader into `sh`/`bash`/`zsh`/`dash`/`ksh` is denied even though
each segment alone might pass.

Two mechanisms keep the allow list from being a bypass: an allow rule is skipped
for any segment containing `<`, `>`, a backtick or `$(` (that segment can write
or substitute, so it falls through to `ask`), and an unterminated quote returns
`ask` instead of being guessed at. An unmatched segment is `ask`, never `allow`,
so the list fails closed.

**Does not cover:** it reads text, not a shell. Obfuscation that is still valid
bash — `$(printf ...)`, a variable built from pieces, an alias, a script in the
repo run by `npm test` — is not modelled. The rules match command *text*, not
arguments, so `cat secrets/identity.json` and `ls ~/.Roan/secrets` are `allow`:
the allowlist is not a path guard, and it does not consult `policy.ts`. Its
`npm test` / `npm run build` allowances execute whatever the workspace's
`package.json` defines.

**What a turn uses of it:** `src/tools/guard.ts` wraps every tool of a turn
(`toolsForTurn` in `src/daemon/main.ts`) and calls `classifyCommand` on each
`run_shell` line. Only the `deny` verdict acts: the call becomes an approval
card that states the reason, the owner may still say yes (it is their machine),
and that yes is recorded as `once` — never learned for `run_shell` as a whole.
With nobody answering, the call is refused after three minutes. The `ask` and
`allow` verdicts are not used: an ordinary command runs as before, and whether
`run_shell` asks at all is still the chain's `tool_rule`.

**Not covered by the guard:** a `run_shell` that arrives from a peer as a
`tool_req` runs through the relay's own tool list, which is not wrapped.

## 8. What holds, what is written but unwired, and what does not hold

**Holds at runtime:**

| Piece | File | Called by |
| --- | --- | --- |
| identity at `0600` | `src/daemon/identity.ts` | `createIdentity` in the daemon |
| `secrets/` outside the env packer | `src/env/types.ts`, `src/env/pack.ts` | `packEnv` (live: `publishEnv` every 10 s) |
| provider key scrub | `src/providers/{anthropic,google}.ts` | their own error paths |
| path containment for the app's file routes | `src/workspace/library.ts` (`isInsideWorkspace`) + the prefix check in `main.ts` | `workspace_read` / `workspace_write` |
| approval gate for tools with a `tool_rule` ask | `src/tools/guard.ts` + `askPermission` in `src/daemon/main.ts` | every turn's tool list |
| dangerous shell lines always ask | `src/tools/guard.ts` over `src/tools/shell-allowlist.ts` (its `deny` rules) | every turn's `run_shell`; not the relay |

**Written and tested, but no caller that a turn reaches:**

| Piece | File | Called by |
| --- | --- | --- |
| `decide()` allow/ask/deny + path rules | `src/tools/policy.ts` | nothing calls `decide`; `exec.ts`, `move.ts` and `workspace/library.ts` import only `isInsideWorkspace` |
| registry built from a policy | `src/tools/registry.ts` | nothing |
| redaction, home collapse | `src/protocol/redact.ts` | `connectors/github.ts`, `daemon/audit-store.ts` |
| secrets scanner | `src/tools/secrets-scan.ts` | its own test |
| sandbox | `src/safety/sandbox.ts` | `ROAN_SANDBOX=1` wraps every `run_shell` call in the detected sandbox (bwrap/landlock/sandbox-exec); an unsupported host refuses the call with the reason instead of running free |
| untrusted blocks, audit log | `src/safety/{untrusted,audit-log}.ts` | guard / audit screen |
| signed webhooks out | `src/webhooks/dispatch.ts`, `src/webhooks/sign.ts` | the model's `send_webhook` tool (https-only, signed); no inbound HTTP trigger yet |
| GitHub connector | `src/connectors/github.ts` | nothing — no route and no tool; the token is read from `secrets/` |
| device control between own nodes | `src/sync/device-control.ts`, `src/tools/device-tools.ts` | one allowlisted read-only command (`uname -a`, `df -h`, `uptime`, `date`, `git status`) over a peer link; the target runs it only when its chain holds `device_grant {node: <self>, enabled: true}`, and answers with a `device_result` chain event. The Sync page has the lock toggle. |
| health + diagnostics snapshot | `src/daemon/health.ts`, `src/daemon/diagnostics.ts` | nothing and no test |

**Keys in the chain are the design, not a leak** (section 1): the env carries the
model key so a joining device can answer. What must stay out is `secrets/` (the
node id and peer token) and the workspace. The docs that said "keys never enter
the chain" describe the earlier design and are wrong for this one.

So the guarantees that are actually enforced at runtime are narrow and worth
stating plainly: `secrets/` is outside the set the env packer walks, the identity
file is written `0600`, two of the provider adapters strip the configured key from
their own error text, the app's workspace routes cannot leave the workspace, a
tool whose rule says `ask` waits for an approval event, and
every tool resolves its path against the workspace (`resolveInside` in
`src/tools.ts`, which rejects `..` and absolute escapes for `read_file`,
`write_file` and `list_dir`). The policy, the path deny list, the scrubber, the
scanner and the sandbox are real, tested modules waiting for the calls that
`docs/architecture.md` also notes are missing.

A turn that needs a key inside `secrets/` will still be able to read it through
`run_shell`, and the result will be appended to the chain as a `tool_result`.
Until `policy.decide` sits in front of the tool call and `redactDeep` sits in
front of `append`, that is the honest description of this page.

## 9. Full-disk access (`access.fullDisk`)

The owner can lift the workspace containment for the agent's file tools. It is
one setting, default **off**:

```json
{ "access": { "fullDisk": false } }
```

`src/daemon/settings.ts` types it as `AccessSettings` and `parseAccess` accepts
only the literal boolean `true`; the string `"true"`, `1` and any other shape
read as off. `saveSettings` (`src/daemon/settings-write.ts`) accepts a patch of
the form `{"access":{"fullDisk":true}}`, rejects every other key and every
non-boolean, and merges the flag instead of replacing the object, so an
unrelated `settings_save` does not reset it. The file stays `0600` because the
existing atomic writer owns the write.

When the flag is off, `pathViolation` in `src/tools/policy.ts` behaves exactly as
before, except that the refusal now names the setting:

> path "/etc/hostname" escapes the workspace /home/roan/Roan;
> set access.fullDisk=true in the settings to allow access outside the workspace

When it is on, the workspace containment check is skipped for paths outside the
workspace. Everything else still refuses:

- process and kernel memory — `/proc/<pid>/mem`, `/proc/self/mem`,
  `/proc/kcore`, `/proc/kallsyms`, `/dev/mem`, `/dev/kmem`, `/dev/port`;
- every path under `/dev` (a device node is not a file read);
- **writes** under `/boot`, `/sys`, `/proc` and `/dev`. Reading `/boot` is
  allowed; writing the bootloader is not;
- any path whose segments include `secrets`, `.ssh` or `.gnupg`, and any
  `extraDenyDirs` entry;
- any path ending in `.pem`.

The same verdict is available as `pathAccessViolation(policy, path, write)` for
callers that resolve one path themselves, and `defaultPolicy(workspace, {
fullDisk: true })` builds the policy from the setting.

**Threat model, honestly.** This is a permission, not a sandbox escape. The
agent already runs `run_shell` with the daemon user's full OS rights (section 3
notes the live shell does not consult the policy at all), so turning the setting
on grants no new operating-system right; it stops Roan's own path check from
refusing reads and writes the OS already allows. What that means in practice:

- a prompt-injected turn can read anything the user can read — browser profiles,
  `~/.ssh`, mail, documents, other checkouts — and the contents land in the
  chain as `tool_result` events;
- it can also write outside the workspace (except the trap list above), which is
  equivalent to code execution as that user: `~/.bashrc`, a cron entry, a unit
  file, `authorized_keys`. The path policy cannot tell "read one payslip" from
  "exfiltrate the home directory";
- the protected-directory and `.pem` rules are policy-level only. They stop the
  file tools, not `run_shell`, which can still `cat` the same file. If the goal
  is to keep a secret out of the agent's reach, the answer is OS permissions,
  not this flag.

So the flag is owner-only, default-off, and should be treated as "this machine
is now a full-disk agent" rather than as a per-request convenience. The chain
still records every tool call and result, which is the only after-the-fact
control that exists. It is also not a per-machine secret: the flag lives in
`config.json`, which section 1 lists as part of the env that travels, so other
devices in the fleet see it and an env import can carry it along. Decide it per
fleet, knowing that.

**Wiring note.** The setting is honoured wherever a policy is used:
`policy.decide` and `pathAccessViolation`. The builtin tools in `src/tools.ts`
(`read_file`, `write_file`, `list_dir`) currently resolve paths with their own
`resolveInside` and do not call either, so they do not see the flag until that
call is added — the same unwired status section 8 records for the rest of the
policy. The daemon should build its policy with
`defaultPolicy(workspace, { fullDisk: settings.access.fullDisk })`.

## 10. Elevated execution: owner decision needed (T27)

Roan ships **no** elevation: there is no `run_elevated` tool, no sudoers
or polkit installer, and nothing in the bundle can ask for or use a
password. An earlier unwired implementation (exact-command NOPASSWD
sudoers, polkit rules, a one-time-approval store) was deleted in round 3
rather than shipped dormant; git history has it if an option below is
chosen. The options, in increasing order of risk:

1. **Never elevate (current).** The agent asks the owner to run the
   privileged command themselves and paste the result. Zero new attack
   surface; friction exactly where root is involved.
2. **Exact-command NOPASSWD sudoers, installed by the owner once.**
   The owner, as root, installs `/etc/sudoers.d/roan-elevation` naming
   exact command lines (no wildcards, no `ALL`, `visudo -cf` validated
   before rename); a `run_elevated` tool then runs only byte-for-byte
   allowlisted lines through `sudo -n` (fail, never prompt), behind the
   normal approval gate. Linux only. Risk: an allowlisted binary in a
   user-writable path, or one steerable by an option file, is arbitrary
   root — the allowlist is the security decision.
3. **polkit action rules (desktop Linux).** Authorizes named actions
   for one user, not command lines: `manage-units` means any unit.
   Coarser than option 2; only sensible where polkit is already the
   machine's authority. `org.freedesktop.policykit.exec` must stay
   refused — it runs an arbitrary program.
4. **Per-command OS prompt.** Each elevation asks the OS (polkit agent,
   macOS authorization, Windows UAC) and the owner types their password
   into the OS dialog, never into Roan. Best consent story, worst
   automation story, and three platform implementations; a headless
   node cannot prompt at all.

Recommendation recorded for the owner: stay on option 1 until a concrete
recurring need names the exact commands, then option 2 for those lines
only. Nothing here is implemented; choosing an option is the owner's.

## 11. Plugins: declared capabilities, not isolation (T66)

Plugins run **in-process** with the daemon's rights. A plugin can import
`node:fs` and read the home; nothing in this section changes that, and
the Plugins screen says so. Real isolation would need a separate
process or a sandbox runtime — a dependency and architecture decision
for the owner, not a loader tweak. Options when that decision is made:
a child process per plugin speaking a small RPC (tools only), Node's
permission model flags for the child, or refusing home plugins
entirely and shipping only bundled ones.

What the loader does enforce today, without new dependencies:

- A home plugin's `plugin.json` must declare `capabilities`
  (`"tools"`, `"web-providers"`). No declaration, no load; an unknown
  capability name fails the load instead of widening it.
- The registrar refuses a registration the manifest did not declare,
  so a plugin arriving through the synced home cannot quietly add a
  tool or web backend its manifest never mentioned.
- A plugin may not shadow a core tool, another plugin's tool, or an
  existing web provider.
- The entry module must live inside the plugin's own folder.
- The Plugins screen shows each plugin's declared capabilities and
  its load error, so the consent surface is visible in the app.

That is audit and consent, honestly labelled — not a sandbox.
