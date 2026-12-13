# Play nice

Read first: docs/README.md, docs/brief.md, docs/decisions/README.md.

Several agents work here at once. Four rules, with the detail in docs/working-together.md:

1. The main project folder is read-only. Never edit or commit there, or on the default branch.
2. Before your first edit, make your own folder and branch: `git worktree add --no-track ../play-nice-<task> -b <task-branch> origin/main`. One task, one folder, one branch, one pull request.
3. Commit every tracked change on your branch before you end a turn (`wip:` is fine). Never touch uncommitted changes you didn't make, and never run `git reset --hard`, `git clean` or `git stash` to get them out of the way.
4. Read the open pull requests before choosing work (`gh pr list`). With approval, open a draft pull request after your first commit. Run `node .claude/hooks/agent-guard.mjs conflicts` before asking for a merge.

Project rules:

- docs/ is the master record. A new owner decision becomes a decision record in the same pull request as the code.
- docs/ is never served or imported by code.
- Never commit secrets.
- Get permission for remote operations and deletion. Use local project paths approved by the owner.
- Run `node --test`. Activate Git hooks with `git config core.hooksPath .githooks` only if no existing hooks would be displaced.
- End commits and PR bodies with `Agent: <tool>/<model>`.
- Run `bash .githooks/checks.sh` locally. After committing, use `bash .githooks/push` in Git Bash to push your own branch and publish `local-checks` for that exact commit. A plain push runs the active hook but does not publish a status. Never bypass the checks. A missing result is unverified. GitHub CI runs only on manual dispatch. Keep deployments and security checks independent.
