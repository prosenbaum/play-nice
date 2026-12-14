# Working together

Several agents work in this repo at the same time: different tools (Claude, Gemini, Codex and others), sometimes on the same computer, with any amount of time between the owner's approvals. These rules apply to every one of them. AGENTS.md carries the four rules and this page carries the detail.

## The four rules

1. **The main project folder is read-only.** Never edit, commit, stash, switch branch, reset or clean in the repo's main checkout. It stays on the default branch and clean, because deploys and updaters read it and because every tool opens it first.
2. **Your own folder and your own branch, before your first edit.** One task gets one worktree, one branch and one pull request. A branch alone is not enough: two agents in one folder share the same files on disk whatever branches they name. The folder is yours for as long as the task lives, however long you wait on the owner.
3. **Commit before you end a turn.** Every edit to a tracked file is committed on your branch before you stop, including work that waits on the owner's OK. A commit named `wip: ...` is fine. Get any required permission before pushing. Asking to merge is a separate question from committing.
4. **Look at the open pull requests before choosing work.** They are the list of tasks already taken. If your task changes the same files as an open pull request, tell the owner, and wait, build on that branch, or take a different task. After your first commit and any required approval, push and open a draft pull request so others can see yours. If the repo uses a task tracker that agents claim work from (for example Beads, `bd update <id> --claim`), claim your task there before you start. A claim there is how two agents avoid taking the same task before either has pushed.

## Your own folder

```
git fetch origin
git worktree add --no-track ../play-nice-<task> -b <task-branch> origin/main
cd ../play-nice-<task>
bash .githooks/push                  # after activation and any required approval
```

- Install dependencies inside it. They aren't shared between folders.
- Use the owner-approved setup for local configuration. Never copy secrets automatically.
- In a fresh clone with no existing hooks or hook manager, activate the tracked hook once with `git config core.hooksPath .githooks`.
- If your tool makes a worktree for each thread or session (the Claude desktop app and T3 Code can), use that and skip the commands above.
- A dedicated clone with no linked worktrees can start a feature branch with `git switch -c <task-branch>` from a clean default branch. Follow stricter project rules where they apply.
- After merge and permission for cleanup run `git worktree remove ../play-nice-<task>` and delete the branch. Remove only folders you created.

## Never touch what isn't yours

- Uncommitted changes you didn't make belong to another agent or the owner. Don't edit, stage, stash, commit or discard those files. Tell the owner they are there and work in your own folder.
- Don't push to a branch another agent opened unless the owner told you to take it over.
- Stage by path: `git add <paths you changed>`, never `git add -A` or `git add .`. Check `git status` before each commit.
- No `git reset --hard`, `git clean`, `git checkout -- .` or `git restore .` unless the owner asked for it. To undo your own change, restore that file by path.
- Before your first commit, check who it will be recorded as (`git config user.name` and `git config user.email`). If that is wrong for this repo, tell the owner.
- Don't amend or rewrite a commit that has been pushed.
- Don't end processes, dev servers or sessions you didn't start. If a port is taken, use another.

## Git habits that keep others safe

- No force-push, and no rebase of a pushed branch. To catch up with the default branch, merge it into yours (`git fetch origin`, then `git merge origin/main`) and rerun the checks. Resolve conflicts on your own branch only.
- No `git stash`. The stash list is shared by every worktree of the repo, so another agent's `git stash pop` can take yours. Use a `wip:` commit.
- Before asking for a merge, run `node .claude/hooks/agent-guard.mjs conflicts`. It tries a merge in memory between your branch and every other branch in progress, and lists the files that conflict. Only committed work is compared.

## Files everyone edits

- **Decision records.** Take the next free number after checking the default branch and every open pull request. If two end up with the same number, the one that merges second renumbers its record.
- **docs/ROADMAP.md (if the repo has one) and index tables.** Change only your own lines, and merge the default branch into yours just before asking for a merge.
- **Lockfiles and generated files.** On a conflict, take the default branch's copy and regenerate. Don't merge them by hand.

## Handing over

The next agent starts from the repo, not from your conversation. Before your session ends, the pull request body says what is done, what is left, how to check it, and anything waiting on the owner. A decision the owner made goes in a decision record in the same pull request.

## What enforces this

- **Git** rejects commits on the default branch or in a primary checkout with linked worktrees when the hook is active. A missing Node executable or guard script produces a warning and lets existing checks run. Run `node .claude/hooks/agent-guard.mjs doctor` offline to check the install. Review hook trust separately.
- **Claude Code and Codex** check direct edits, patch targets, common shell writes and Git commands. A busy claim blocks other writers. Scripts, complex shell expressions and tools outside those clients may go unchecked. Stop checks tracked changes in the current worktree. Keep one worktree per session.
- **Codex** releases claims on SessionEnd or after 24 hours without a guarded action. **Claude Code** also checks the session process. A resumed task with a new session ID counts as a different session. If a client crashes or a hook times out, confirm the session has ended before running `node .claude/hooks/agent-guard.mjs release`. Concurrent hooks wait up to two seconds. The next call recovers abandoned locks. For persistent errors, run doctor and inspect permissions before touching Git metadata.
- **Other clients** follow the written rules and Git hook. Separate worktrees remain essential.
- **Network** status, conflicts, SessionStart and Stop may query GitHub through gh. Use `AGENT_GUARD_OFFLINE=1` when offline or permission is missing. A partial comparison is reported as incomplete. Fetch the missing PR tips and retry when authorized.

## Optional local exceptions

Standalone feature branches are enabled by default. Ignored-file edits and fast-forward updates remain off. With owner approval, use `git config --local <key> true` or `false` to change a setting. Local config applies to the clone and all linked worktrees. Owner approval is a written rule. The guard cannot enforce who changes local Git config. An agent must never enable an exception on its own.

| Key | Effect |
|---|---|
| `playnice.allowStandalone` | On by default. A dedicated clone can use a named feature branch. Adding any linked worktree protects the primary checkout again. Set this to false for a live folder or a shared checkout. |
| `playnice.allowIgnored` | Permit direct file edits, patch paths and simple shell redirects that Git confirms are ignored. Tracked files remain protected. This does not grant permission to read or expose secrets. |
| `playnice.allowFastForward` | Permit `git pull --ff-only` with no arguments or with `origin main` in a clean primary checkout on the default branch. Get any required network approval first. |

## Local verification

Install dependencies in each worktree. In a fresh clone inspect `git config --get core.hooksPath` and `git rev-parse --git-path hooks/pre-push` first. If there are no other hooks, enable `git config core.hooksPath .githooks`. Preserve existing hooks and secret scanning when integrating a hook manager.

Use Git Bash from the project root. Commit your work, then run `bash .githooks/push`. It runs the local suite before sending a new branch tip to origin. A failed check, changed checkout or missing dependency blocks the push. If posting the status fails after the push, fix GitHub CLI access and rerun the command. Check the latest `local-checks` status on the PR head before merging. This status records the developer?s own test run. A missing status requires local verification.

For a second opinion, manually select the correct branch in GitHub Actions and choose Run workflow. That uses hosted compute and may be blocked by billing. A runner that never started says nothing about whether tests passed. Review any actual test failure. Never start a hosted run automatically.

## This repo

Session hooks here run offline. Check GitHub separately with permission. Keep the guard source in skills/play-nice/kit. The repository hook imports that file.

- Default branch: `main`
- Owners: prosenbaum
- Checks to run before asking for a merge: `node --test`
- Main project folder on the owner's computer: `the first checkout in git worktree list`

Use Node.js 22. The manual matrix also covers Linux, macOS and Windows.
