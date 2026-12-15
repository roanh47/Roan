# Security

The rule, precisely (AGENTS.md rules 7 and 9): the model/provider keys and
connection sign-ins *do* travel in the chain, on purpose, so every device can
answer; what never travels is the per-device mechanism in `secrets/` (identity,
peer token, control credential), and no key or token ever goes in a commit, a
log line or an error message. This page describes the machinery that holds
those lines, file by file, and what each piece does not cover.

Most of that machinery is now on the path a turn takes: every tool call passes
the guard (`src/tools/guard.ts`) — policy `decide()`, dangerous-shell
classification, pre-write secrets scan, approval rules, per-tool rate limit,
the owner's editing rules (read-only path patterns refused before a mutating
file call; an optional post-edit check command — formatter, linter, tests —
run after a write/edit with its verdict appended to the tool output),
dry-run previews, untrusted marking of web output, hooks, and a persisted
audit log the owner can read in Settings → Audit. What is still not wired is
named where it matters and collected in section 8: the registry built from a
policy, redaction in front of chain appends, the tree-wide secrets scan,
elevation (deleted round 3, section 10 options).

## 1. What travels, and what stays

The env is the part of `~/.Roan` that goes into the chain: the root files
(`AGENTS.md`, `SOUL.md`, `IDENTITY.md`, `USER.md`, `MEMORY.md`, `config.json`,
`cron.json`, `hooks.json`, `providers.json`, `policy.json`, `webhooks.json`,
`generate.json`, `github.json`, `web.json`) plus everything under `memory/`, `skills/`, `mcp/` and
`imported/`. That list is
`ENV_ROOT_FILES`/`ENV_ROOT_DIRS` in `src/env/types.ts`, and it is exhaustive: the
comment there says `secrets/`, `workspace/` and `synced-workspace/` are never
read, written or moved by anything in `src/env/`, and `collectEnvEntries` in
`src/env/pack.ts` walks only those two lists. The daemon publishes this snapshot
every ten seconds when it changed (`publishEnv` in `src/daemon/env-sync.ts`,
started by `main.ts`), so the env really does travel now.

Token-bearing env files (`config.json`, `providers.json`, `github.json`,
`webhooks.json`, `generate.json`, `mcp/tokens/**`) are written owner-only
(`0600`, chmod after write) when a snapshot is applied, and a loose one is
tightened even by a no-op apply. An older snapshot that does not mention a
token file — or mentions it without the secret — never deletes the local
secret; removal is an explicit `null` tombstone written by the remove
screens, so deleting a token file by hand is best-effort only and a peer
that still holds it will republish it (`src/env/preserve-secrets.ts`).

Legacy connector tokens under `secrets/connectors/` (older versions) are
migrated into the synced env at boot on a device that already belongs to a
chain — `github` into `github.json`, the rest into `mcp/tokens/` when that
connection exists — publishing before the legacy file is deleted. A
conflicting or malformed file is reported by name and left in place.
Joining a chain parks them aside instead (rule 10), so a joiner never
pushes its old sign-ins into the chain it adopts
(`src/daemon/legacy-connectors.ts`).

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
without it and must be given the token once (`?control=…`, stripped from
the address, kept for the tab session). That is a deliberate change:
tailnet peers no longer have implicit control of a device. `/log` is
likewise loopback-or-credential now.

Loopback address alone never earns the injection or the log: the Host
header must also name this device (loopback, localhost, tailnet address
or `*.ts.net`; `isAllowedControlHost`). A DNS-rebound foreign page
arrives from a loopback address too, and without the Host check it
would be handed the credential in its page even though its Origin
could never open the socket. `/healthz` answers only `{ok, ui}` — it
used to include the dist path. Static serving resolves symlinks and
refuses a link that points outside `web/dist`. An existing
`secrets/control-token` or `identity.json` left at a loose mode is
tightened to `0600` when adopted.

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
`~/.Roan/state/chain.db` (`src/daemon/paths.ts`), written by
`src/chain/store.ts`. Beside it, the audit log
(`workspace/logs/audit.jsonl`, redacted, rotated) records tool decisions on
this device, and `/log` serves the daemon's recent stderr from memory.

**Error messages.** `src/providers/anthropic.ts` and `src/providers/google.ts`
each keep a one-line `redact`/`scrub` that replaces the configured API key
literally (`text.split(apiKey).join("[redacted]")`) before an error leaves the
module; since the round 5 re-audit the OpenAI-compatible adapter does
the same (literal key plus the shared `redact` shapes). Any error that
survives that becomes an `error` event via `turn-runner.ts` and is appended to the
chain, so an unscrubbed error text is the one that can carry
key-adjacent material.

**Commits.** `.gitignore` covers `node_modules/`, `dist/`, `*.log` and `.env`.
There is a `.githooks/pre-push` guard for `main`, but no pre-commit secret
scanner. Protecting a commit from a pasted key is still a review discipline,
not a mechanism.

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
have refused (the dangerous-shell classifier and the approval rule are the
mitigations there, not a path guard). Nesting deeper than 4 is not walked.
Only `*.pem` is caught by extension; a private key named `id_rsa` or a `.env`
is not. `decide` itself is live: the guard calls it before every tool call of
a turn and before every relayed call on the executor. Section 9 describes the
one setting that relaxes the containment rule, and what it still refuses.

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

Reach is partial: `redact` is used by the audit store (every audit line is
scrubbed before it is written), by `src/connectors/github.ts` (live as the
`github_issues`/`github_file` tools). `src/daemon/diagnostics.ts` — live
behind the `doctor`/`health` request — still carries a private copy of a few
patterns plus its own `collapseHome`, with a stale comment saying `redact.ts`
"does not exist yet". Event payloads are still never redacted: `redactDeep`
does not sit in front of chain appends.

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
section 5). The *content* scan is live: the guard runs `scanTextForSecrets`
over what a write/edit call is about to put on disk and asks the owner first
when it matches. The *tree* scan (`scanForSecrets`) still has no caller
outside its test: nothing scans a whole workspace before a turn or a commit.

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
The permission preset (Settings → Permissions, synced `permissionMode`)
layers over the per-tool rules: `open` (the default, today's behaviour),
`accept-edits` (file edits free, everything else that changes something
asks), and `ask` (edits ask too). Read-only tools never ask because of the
mode, a learned allow still silences a tool, and an explicit ask rule still
asks. No mode silences the guard's own reasons — a dangerous shell line
asks in all three, by design; there is no bypass variant.

With nobody answering, the call is refused after three minutes. The `ask` and
`allow` verdicts are not used: an ordinary command runs as before, and whether
`run_shell` asks at all is the chain's `tool_rule` plus the permission preset.

**Relayed calls are covered too:** a `run_shell` that arrives from a peer as a
`tool_req` is re-checked on the executor through the same guard (policy,
classifier, rate limit, audit) before it runs; the dangerous-line question is
also asked on the asking node, where the owner is.

## 8. What holds, what is written but unwired, and what does not hold

**Holds at runtime:**

| Piece | File | Called by |
| --- | --- | --- |
| identity + control credential at `0600` | `src/daemon/identity.ts`, `control-credential.ts` | daemon boot; `/ws` requires the credential |
| `secrets/`/`state/` outside the env packer | `src/env/types.ts`, `src/env/pack.ts` | `packEnv` (live: `publishEnv` on change) |
| policy `decide()` + path rules | `src/tools/policy.ts` via `src/tools/guard.ts` | every tool call of a turn and every relayed call |
| dangerous shell lines always ask | `src/tools/guard.ts` over `src/tools/shell-allowlist.ts` | `run_shell`, `process` start, relayed `run_shell` |
| pre-write secrets scan asks first | `src/tools/secrets-scan.ts` via `guard-checks.ts` | write/edit calls in the guard |
| untrusted marking of web/browser output | `src/safety/untrusted.ts` via `guard-checks.ts` | guard, on tool output |
| dry-run preview on approval cards | `src/tools/dry-run.ts` via `guard-checks.ts` | guard, when asking |
| per-tool rate limit (synced knob) | `src/safety/rate-limit.ts` | guard; Settings → Tools & rules |
| editing rules: read-only paths + post-edit check (synced) | `src/tools/editing.ts` | guard (local and relayed); Settings → Tools & rules. The patterns bind the file tools, not the shell — the screen says so |
| audit log, persisted + viewable | `src/safety/audit-log.ts`, `src/daemon/audit-store.ts` | guard; `audit_list`; Settings → Audit |
| hooks trust gate | `src/hooks/trust.ts` | synced `hooks.json` runs only after per-device approval of its exact hash; Settings → Hooks |
| sandbox wrap (opt-in) | `src/safety/sandbox.ts` | `ROAN_SANDBOX=1` wraps every `run_shell`; unsupported host refuses |
| signed webhooks out | `src/webhooks/dispatch.ts`, `sign.ts` | the `send_webhook` tool (https-only, signed) |
| GitHub connector | `src/connectors/github.ts` | `github_issues` / `github_file` tools |
| device control between own nodes | `src/sync/device-control.ts`, `src/tools/device-tools.ts` | allowlisted read-only commands under a `device_grant` |
| health + diagnostics | `src/daemon/health.ts`, `diagnostics.ts` | `doctor`/`health` request, About screen |
| provider key scrub | `src/providers/{anthropic,google}.ts` | their own error paths |

**Payload bounds (round 5 re-audit).** Every unauthenticated or
peer-facing surface has a finite cap that is enforced while reading,
not after: control-socket frames 16 MiB (`maxPayload`), `/pair` and
`/instance/link` bodies cut off at their caps with a 413 as soon as
they cross, inbound webhook bodies likewise at 64 KiB, peer sockets
capped at 64 connections counted from arrival (before auth), env
snapshots capped at 20,000 entries / 128 MiB total on top of the
per-entry cap, MCP answers at 4 MiB with redirects refused and a
sign-in token never sent over plaintext http off loopback, hook
output kept as a bounded tail, and the pairing failure map swept so
attacker-chosen source addresses cannot grow it without bound.

**Sender binding and SSRF spelling (round 5 re-audit).** A relayed
delegation is only served when the event's actual sender (`event.node`)
is the claimed `from`, and `callNode` only accepts a result appended
by the addressed node itself — a peer may not attribute work or
answers to another node. `web_fetch` refuses private spellings
comprehensively (`src/protocol/hosts.ts`): loopback, RFC1918, the
tailnet 100.64.0.0/10 range, link-local/metadata, CGNAT,
documentation/multicast, IPv6 loopback/ULA/link-local and
IPv4-mapped forms, `*.localhost`/`*.local`/`*.internal`, and URLs
with embedded credentials. It is a spelling check: a public name
that resolves to a private address (DNS rebinding) is not caught.
The outbound webhook URL is owner-configured, not model-chosen, so
private https targets there remain the owner's choice. A home
plugin's manifest id must match its folder (it is the shadow-check
owner key) and its entry's real path must stay inside the folder,
symlinks included. Webhook payloads are fenced with a backtick run
longer than any in the payload, and source/event labels strip all
control characters.

**Written and tested, but no caller that a turn reaches:**

| Piece | File | Called by |
| --- | --- | --- |
| registry built from a policy | `src/tools/registry.ts` | nothing (the guard is the live seam) |
| redaction in front of chain appends | `src/protocol/redact.ts` (`redactDeep`) | audit lines and the GitHub connector only |
| tree-wide secrets scan | `src/tools/secrets-scan.ts` (`scanForSecrets`) | its own test (the content scan is live) |
| elevation | — | no tool ships; section 10 lists owner options |
| inbound webhook trigger | `src/daemon/webhook-inbound.ts` | `POST /webhook`, HMAC + replay guard, off until a secret is set |
| rotated file logger | — | deleted round 3; `/log` serves stderr from memory |

**Keys in the chain are the design, not a leak** (section 1): the env carries the
model key so a joining device can answer. What must stay out is `secrets/` (the
node id and peer token) and the workspace. The docs that said "keys never enter
the chain" describe the earlier design and are wrong for this one.

So the guarantees enforced at runtime, plainly: `secrets/` and `state/` are
outside the set the env packer walks; identity and control credential are
`0600` and the control socket requires the credential; every tool call —
local or relayed — passes policy, classifier, secrets scan, approval, rate
limit and audit; synced hooks run only after per-device trust; and two of the
provider adapters strip the configured key from their own error text.

The honest remainder: a turn can still read a key inside `secrets/` through
`run_shell` (the classifier judges command text, not paths), and the result
will be appended to the chain as a `tool_result`, because event payloads are
not redacted. `redactDeep` in front of `append` is the missing piece there.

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
`policy.decide` and `pathAccessViolation`, both live in the guard. The daemon
builds its policy with the flag (`parsePolicy(..., { fullDisk })` at boot and
on settings change) and the builtin file tools resolve through the same
policy (`setFullDiskAccess`), so `read_file`/`write_file`/`list_dir` see it
too. The trap list above still refuses with the flag on.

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

## 12. Residual risks after the round 5 re-audit

Found, understood, and deliberately not decided here — each needs the
owner's call or a bigger change than a hardening pass:

- **Chain membership is full trust.** Any peer holding the chain token
  can append events every device folds: env snapshots (config, hooks,
  policy), delegations, grants. Sender binding stops attribution
  spoofing, not a malicious or compromised member. There is no
  per-device key, revocation, or event signing; removing a node is a
  tombstone, not a credential rotation — the chain token itself never
  rotates. Rotating it (and what happens to offline devices) is an
  owner decision.
- **Delegations do not expire.** A `run_on_node` request addressed to
  an offline machine runs when it returns, however old, by design
  (the request survives disconnect). A freshness cap would change
  that promise; not taken here. Executor policy still turns `ask`
  into `allow` for relayed calls — the default-ask posture for
  relayed work is an owner decision, unchanged.
- **Plugins run in-process** (section 11) and **elevation does not
  exist** (section 10). Both unchanged.
- **Keys travel and rest in plaintext** by design (section 1): env
  files at `0600`, chain history and exports carry them. A chain
  copy is as sensitive as the keys. No at-rest encryption.
- **Event payloads are not redacted before append.** Tool output and
  error text enter the chain verbatim; the log sink and diagnostics
  scrub known credential shapes, but `redactDeep` in front of
  `append` remains unwired because it would also rewrite legitimate
  file contents the owner asked to read.
- **DNS rebinding against outbound fetches.** `web_fetch` and the
  webhook sender judge hostnames by spelling; a public name that
  resolves to a private address is not re-checked after resolution.
  Pinning resolved addresses needs a custom agent — not taken here.
- **The control token in a URL** (`?control=…`, the manual tailnet
  path) can land in browser history; pairing codes are the preferred
  path. Any `*.ts.net` origin may attempt pairing redemption or open
  the socket *with* the token — tailnet membership is treated as
  semi-trusted, and a hostile tailnet page can burn a pairing code
  with failed guesses (rate-limited, single-use, five minutes).
- **Signed webhooks are trusted senders.** The prompt frames the
  payload as data, but the turn still acts on it with tools under
  the normal approval rules; whoever holds the inbound secret can
  start turns. Replay after the freshness window dedupes on the
  chain event id; the in-memory replay guard evicts oldest-first
  under flood, with the chain dedupe as the backstop.
- **MCP server URLs are synced config.** A token is bound to a
  connection id, not to the URL it was issued for; a chain member
  who edits the URL to another https host would receive the token
  on the next connect. Plaintext-http and redirect leaks are closed;
  origin binding is not.
- **MCP Apps are display-only.** A tool's `ui://` HTML document
  (capped at 512 KiB) renders in a sandboxed frame — scripts only, no
  same-origin, forms, popups or top navigation — fed inline, never by
  a server-chosen URL. The bridge answers `ui/initialize` and hands
  over the tool input/result; app-initiated tool calls, messages and
  link opens are refused by name. The document rides the chain event
  so every device draws the same app, and it never reaches the model.
- **Same-user processes** can read `secrets/` and the loopback page;
  the control credential defends against other users, sandboxed
  apps, websites and tailnet peers, not a compromised owner account.

## 13. Supply chain: what CI pins down

The daemon's runtime supply chain is one package: `ws`. The web bundle
adds React and the Tauri bridge packages; everything else in both
lockfiles is a dev dependency. `scripts/check-deps.mjs`
(`npm run check:deps`, plain Node, no install needed) pins that shape:
the direct dependency sets in `package.json` and `web/package.json`
must equal the reviewed lists in the script, so adding a dependency
fails CI until the list is edited in the same commit — that edit is
the review AGENTS.md asks for. It also proves each lockfile agrees
with its manifest, every locked package carries an integrity hash and
resolves only from registry.npmjs.org, every license is on a
permissive allowlist (MIT/Apache-2.0/ISC/BSD/BlueOak, plus CC-BY-4.0
for the dev-only caniuse-lite data tables — copyleft, unknown and
missing licenses fail), and only allowlisted packages (esbuild,
fsevents, both dev-only) may run install scripts. CI installs with
`npm ci`, the frozen install: it refuses a lockfile that disagrees
with the manifest instead of resolving fresh versions.

Known-vulnerability data needs the registry advisory database, which
the offline script cannot see; CI runs `npm audit` for both trees
(see `.github/workflows/ci.yml`). The Rust shell's crates are not
covered by either check yet — `src-tauri/Cargo.lock` is pinned by the
release build, but no license or advisory gate runs over it.

The repository itself is scanned by `scripts/scan-secrets.mjs`
(`npm run scan:secrets`, plain Node so it runs before any install):
every tracked file plus every added line and commit message in git
history, for provider key shapes (OpenAI/Anthropic/GitHub/GitLab/
Slack/Google/AWS), JWTs, private-key blocks, bearer tokens and
assigned credentials. Findings print file, line, kind and length
only — never any part of the value. Test fixtures that necessarily
contain key-shaped fakes are allowlisted by exact value fingerprint
(truncated SHA-256) in one path, so a different key-shaped string in
the same file still fails. A real secret in history would be
reported, not rewritten: rotation is the owner's call. First run
(round 8): tracked tree and 508 commits clean apart from 25
allowlisted fixture hits, all in redaction/scanner/connector tests.
The product scanner in section 6 keeps its runtime job; this gate
exists because that scanner is compiled TypeScript and cannot run
before the install it would protect.

CI (`.github/workflows/ci.yml`) runs the gates in that order —
dependency/license gate and secret scan before any install (plain
Node, fail fast; the checkout is full-history for the history scan),
then `npm audit --package-lock-only` on both trees: runtime
dependencies gate at moderate, the full trees including dev at high.
Installs are `npm ci` (frozen), and the perf budgets run after the
unit tests. No new third-party action was added for any of this —
checkout and setup-node were already there, everything else is a
script in `scripts/` or npm itself, so the workflow adds no supply
chain of its own. The existing actions stay on their major-version
tags (`@v4`); pinning them to commit SHAs is possible but the SHAs
could not be verified from the build machine, so it was not done
blind. `scripts/check-release.mjs` pins the gate steps by name, so a
workflow edit that drops one fails `npm run check:release`.
