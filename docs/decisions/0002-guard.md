# Guard v3

2026-12-13. Proposed. Supersedes none.

## Context
Simultaneous agents could both claim a folder. A patch could name a protected file after a permitted one.

## Decision
Serialize claims, check every patch path, keep Codex claims through idle periods and report incomplete comparisons. Use the kit in this repo with offline session hooks.

## Why
An explicit failure is easier to recover from than a silent collision. Keeping one guard source lets this repo exercise the code it distributes.

[Guard and diagnostic commands](../../README.md)
