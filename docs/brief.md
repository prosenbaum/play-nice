# Play nice

Teams using several coding agents need to work concurrently and hand off tasks safely. The [original rules](decisions/0001-worktrees.md) give each task a worktree, branch and written record.

[Guard v3](decisions/0002-guard.md) aims to admit one writer per worktree, protect the default branch and primary checkouts with linked worktrees, and make incomplete checks visible. Success means the race, patch and commit tests pass and a fresh install can be diagnosed locally. This is not a sandbox or a task assignment service.

[Standalone clones](decisions/0003-standalone.md) allow a dedicated session to start a feature branch without configuring an exception.
