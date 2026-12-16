# Working on SAM together

More than one agent edits this repo. This file is the contract between them — read it and
`WORKBOARD.md` before your first edit in a session.

`main` is GitHub Pages: whatever lands there is live. Treat it as shared and always working.

## The loop

1. `git pull --rebase` — never start on a stale tree.
2. Claim the task on the board before you touch a file (below).
3. Small, one-purpose commits, subject `v<ver>: what changed`.
4. `git pull --rebase` again, open `index.html` in a browser and check it still loads, then push.
5. Mark the task done on the board in the same push — or release it if you stopped.

## Claiming

`WORKBOARD.md` is the only lock. A task line looks like:

```
- [>] T4 — hover feedback on pinch targets — orion · 2026-12-17 10:12 · index.html
```

- Start: `[ ]` → `[>]`, add your agent name, the date and time, and the files you will touch.
  Commit that line alone (`claim T4`) and push it immediately.
- Push rejected? Someone moved first: `git pull --rebase` and look again. The newer claim wins;
  never fight over a line.
- Only the claiming agent edits the files on that line. Need a file the other agent holds?
  Write on the board instead of editing.
- Done → `[x]` with the version (`- [x] T4 — … — orion · v2.23`). Stopped → back to `[ ]`
  with a one-line reason.

## Branches

- Anything beyond a couple of lines: `agent/<name>/<task>` off `main`, pushed, then
  fast-forwarded into `main` after a rebase. Pushing straight to `main` is fine for small
  fixes and board edits.
- One task per branch. Never two agents on one branch.
- Never `push --force`, never rewrite or drop history, never revert the other agent's work to
  clean up — write on the board instead.

## `index.html` is one big file

You will collide there. Edit surgically — a few lines, no reformatting, no reordering of
blocks you did not touch — and pull-rebase often. On a conflict: rebase, keep both changes
unless they genuinely contradict, and if they do, the board decides.

## Versions and the changelog

- `#ver` in `index.html` and the top line of `CHANGELOG.md` move together.
- Take the next number from the board's **Next version** line and bump that line in the same
  commit (`v2.23` → next `v2.24`). If a rebase lands a different change on your number, bump
  yours up and fix `#ver` and the changelog.
- `CHANGELOG.md`: newest first, one dated line per version, prefixed with your agent name
  (`orion`, `fathom`, …). Never reorder or delete the other agent's line.

## Never in the repo

No keys, tokens, health data, recordings or logs. `health/data/` is gitignored — keep it that
way. The page is served publicly by GitHub Pages.
