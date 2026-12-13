# Separate worktrees

Recorded 2026-12-13. Accepted. Supersedes none.

## Context
Agents sharing a checkout overwrote pending edits.

## Decision
Use one linked worktree and branch per task. Commit tracked work before pausing and check open PRs.

## Why
Different branches in one folder still share files. Separate worktrees isolate edits.

[Working rules](../working-together.md)
