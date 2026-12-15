# How the team works

The owner changed the shape of the team on 2026-12-02: the manager owns
integration, architecture and the release gate; three leads (Core, Tools, App)
own the paths in `docs/manager/ownership.md`.
This file is the operating manual. It changes only through a reviewed merge.

## The line

`main` takes reviewed merges only. That includes the manager's own work.

1. Every change starts on a branch named `feat/…`, `fix/…` or `chore/…`.
2. The branch is pushed and opened as a pull request.
3. A reviewer who did not write it reads the diff, runs `npm run typecheck`,
   `npm run build`, `npm test`, both `tests/` suites and the web suite, and
   records a verdict on the PR. For layout or shell changes, the reviewer also
   demands the device proof (emulator screenshots at minimum; real phone where
   the change touches sync or the phone UI).
4. Only then is the PR merged (merge commit, never squash: the reasoning in the
   messages stays).
5. `main` is always green. A red main is the whole team's next task.

Direct pushes to `main` are refused twice: locally by `.githooks/pre-push` (run
`git config core.hooksPath .githooks` once per checkout) and on the server by
branch protection (PR required, CI check `Typecheck, test, build` required).
Emergency bypass exists only for the owner, and it is recorded in the PR that
would have been.

## The gate unit

There are no calendar targets. Each phase and each task ends with an artifact
that either exists or does not: a file, a test, a screenshot, a released asset.
"Almost" is not a state. A change that was never run is not done.

## House rules

- Docs change in the same commit as behaviour. A doc that disagrees with the
  code is a bug.
- No key, token or sign-in in a commit, a log line or an error message.
- Device proof is a gate, not a note: the real phone, the Windows and macOS
  computer-use drivers, and the signed installers are all currently unproven.
- One file, one owner. If two streams need to change the same file, the file
  belongs to one seam and the other asks.
- The manager reviews every diff and runs the gate before merge.

## Current phase

Phases 1–4 have landed: the reviewed-merge line, the truth list
(`docs/manager/truth.md`), the split of `main.ts`/`App.tsx`, and the ownership
map (`ownership.json` + generated `ownership.md`, checked by
`npm run ownership`). Phase 5's decisions: join-adopts is implemented;
rule 5 (per-call addressing) is partly implemented (`run_on_node`, addressed
mentions); conflict semantics still await the owner's call
(`docs/manager/truth.md` §1.7).
