# Standalone clone defaults

2026-12-13. Accepted. Clarifies [Guard v3](0002-guard.md).

## Context

A cloud session may start from a new clone with no local configuration.

## Decision

Allow named feature branches in a clone with no linked worktrees. Keep the default branch protected. Once a linked worktree exists, protect the primary checkout on every branch. Keep the two other exceptions disabled by default.

## Why

A dedicated clone already isolates its files. A shared primary checkout may be used by several agents. The owner can set `playnice.allowStandalone` to false for stricter protection even without linked worktrees. This repo still requires contributors to use linked worktrees.

[Local settings](../working-together.md)
