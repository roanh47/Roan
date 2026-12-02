# How the team works

The owner changed the shape of the team on 2026-12-02: the manager owns
integration, architecture and the release gate; three leads (Core, Tools, App)
will own the paths in `docs/manager/ownership.md` (phase 4, written later) and
run their own developers.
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

Phase 1 (own the line) is what this branch establishes. The truth list
(`docs/manager/truth.md`) is phase 2, the split of `main.ts` and `App.tsx` is
phase 3, the ownership map is phase 4, and the three decisions (rule 5,
conflict semantics, join-adopts) are phase 5. Leads are hired only after all
five gates pass.
