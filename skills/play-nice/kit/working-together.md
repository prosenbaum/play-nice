# Working together

Several agents work in this repo at the same time: different tools (Claude, Gemini, Codex and others), sometimes on the same computer, with any amount of time between the owner's approvals. These rules apply to every one of them. AGENTS.md carries the four rules and this page carries the detail.

## The four rules

1. **The main project folder is read-only.** Never edit, commit, stash, switch branch, reset or clean in the repo's main checkout. It stays on the default branch and clean, because deploys and updaters read it and because every tool opens it first.
2. **Your own folder and your own branch, before your first edit.** One task gets one worktree, one branch and one pull request. A branch alone is not enough: two agents in one folder share the same files on disk whatever branches they name. The folder is yours for as long as the task lives, however long you wait on the owner.
3. **Commit before you end a turn.** Every edit to a tracked file is committed on your branch before you stop, including work that waits on the owner's OK. A commit named `wip: ...` is fine. Push before the session ends so the work exists outside this computer. Asking to merge is a separate question from committing.
4. **Look at the open pull requests before choosing work.** They are the list of tasks already taken. If your task changes the same files as an open pull request, tell the owner, and wait, build on that branch, or take a different task. After your first commit, push and open a draft pull request so others can see yours. If the repo uses a task tracker that agents claim work from (for example Beads, `bd update <id> --claim`), claim your task there before you start. A claim there is how two agents avoid taking the same task before either has pushed.

## Your own folder

```
git fetch origin
git worktree add --no-track ../<repo>-<task> -b <task-branch> origin/<default>
cd ../<repo>-<task>
git push -u origin <task-branch>      after your first commit
```

- Install dependencies inside it. They aren't shared between folders.
- Files git ignores that a new folder needs (for example `.env`) are listed in `.worktreeinclude` at the top of the repo, one pattern per line. The Claude and Codex apps copy them into each new worktree. With plain git, copy them yourself.
- In a fresh clone, turn on the git hooks once: `git config core.hooksPath .githooks`.
- If your tool makes a worktree for each thread or session (the Claude desktop app and T3 Code can), use that and skip the commands above.
- A cloud session has its own clone, so it already has its own folder. Rules 3 and 4 still apply.
- When the pull request merges: `git worktree remove ../<repo>-<task>` and delete the branch. Remove only folders you created.

## Never touch what isn't yours

- Uncommitted changes you didn't make belong to another agent or the owner. Don't edit, stage, stash, commit or discard those files. Tell the owner they are there and work in your own folder.
- Don't push to a branch another agent opened unless the owner told you to take it over.
- Stage by path: `git add <paths you changed>`, never `git add -A` or `git add .`. Check `git status` before each commit.
- No `git reset --hard`, `git clean`, `git checkout -- .` or `git restore .` unless the owner asked for it. To undo your own change, restore that file by path.
- Before your first commit, check who it will be recorded as (`git config user.name` and `git config user.email`). If that is wrong for this repo, tell the owner.
- Don't amend or rewrite a commit that has been pushed.
- Don't end processes, dev servers or sessions you didn't start. If a port is taken, use another.

## Git habits that keep others safe

- No force-push, and no rebase of a pushed branch. To catch up with the default branch, merge it into yours (`git fetch origin`, then `git merge origin/<default>`) and rerun the checks. Resolve conflicts on your own branch only.
- No `git stash`. The stash list is shared by every worktree of the repo, so another agent's `git stash pop` can take yours. Use a `wip:` commit.
- Before asking for a merge, run `node .claude/hooks/agent-guard.mjs conflicts`. It tries a merge in memory between your branch and every other branch in progress, and lists the files that conflict. Only committed work is compared.

## Files everyone edits

- **Decision records.** Take the next free number after checking the default branch and every open pull request. If two end up with the same number, the one that merges second renumbers its record.
- **docs/ROADMAP.md (if the repo has one) and index tables.** Change only your own lines, and merge the default branch into yours just before asking for a merge.
- **Lockfiles and generated files.** On a conflict, take the default branch's copy and regenerate. Don't merge them by hand.

## Handing over

The next agent starts from the repo, not from your conversation. Before your session ends, the pull request body says what is done, what is left, how to check it, and anything waiting on the owner. A decision the owner made goes in a decision record in the same pull request.

## What enforces this

- **Every agent:** `.githooks/pre-commit` refuses commits on the default branch.
- **Claude Code sessions:** `.claude/hooks/agent-guard.mjs` reports the folder's state, the open pull requests and any real conflicts at session start. It blocks edits on the default branch and in a folder another running session is using, blocks force-pushes, blocks commands that would discard changes that aren't yours, and won't let a turn end with that session's tracked changes uncommitted. After each commit it tries a merge in memory against every other branch in progress and says at once if they conflict.
- **Codex sessions:** `.codex/hooks.json` runs the same guard. Codex asks you to review and trust the hooks once (`/hooks`). A Codex session holds its folder for 60 minutes after its last action, because the guard can't see whether a Codex session is still running.
- **Any other agent:** run `node .claude/hooks/agent-guard.mjs status` before your first edit and follow what it prints. Nothing blocks you, so the four rules are yours to keep.

When the guard blocks you, the message says why. Fix the cause (make your own folder, commit your work) and carry on. Never turn the hooks off to get past a block. If the owner confirms another session is finished and its claim is still there, run `node .claude/hooks/agent-guard.mjs release` in that folder.

## This repo

- Default branch: `<default>`
- Owners: <names>
- Checks to run before asking for a merge: `<command>`
- Main project folder on the owner's computer: `<path>`
