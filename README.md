# play-nice

A Claude Code plugin that sets up a git repo so several AI agents can work in it at the same time, from different tools, without overwriting each other. It also gives the repo a written record that lets any agent start where the last one stopped.

It was written after a Gemini agent and a Claude agent shared one project folder on one computer, overwrote each other's uncommitted edits and opened pull requests that conflicted.

## What it installs in your repo

Run the skill once in a repo and it opens a pull request that adds:

| File | What it does |
|---|---|
| `AGENTS.md` | Four working rules, read by every agent. `CLAUDE.md` and `GEMINI.md` point to it. |
| `docs/working-together.md` | The detail behind the rules. |
| `.githooks/pre-commit` | Refuses commits on the default branch and in a primary checkout with linked worktrees when active. |
| `.claude/hooks/agent-guard.mjs` and `.claude/settings.json` | Claude Code hooks that check the rules in every session. |
| `.codex/hooks.json` | The same guard for Codex sessions. |
| `docs/` | A record of decisions, the product brief and the roadmap, so context lives in the repo and not in one tool's memory. |

## The four rules

1. The main project folder is read-only. Nobody edits or commits there, or on the default branch.
2. Each agent uses its own folder (a linked worktree or dedicated clone) and its own branch before its first edit. One task, one folder, one branch, one pull request.
3. Each agent commits its work before ending a turn.
4. Each agent reads the open pull requests before choosing work.

A branch without its own folder is not enough. Two agents in one folder share the same files on disk, whatever branches they name.

## What the hooks check

- Session start reports the checkout, existing edits, commit identity and open PRs. A short exclusive lock allows only one session to take a worktree claim. Contending writers must retry or use another worktree.
- Direct edits, every patch path including move destinations, common shell writes and recognized Git changes are checked against the main checkout, default branch and other sessions' claims. The guard rejects malformed hook input and unreadable claims. It blocks common force pushes and broad commands that discard pre-existing work.
- Stop checks tracked changes in the current worktree. Once per new commit observed at Stop, Git tries merging other linked branches and fetched PR tips. Only conflicts in files this branch changed are reported. A missing PR list, unfetched tip, time limit or comparison failure produces an incomplete result.
- A Claude claim can be reclaimed when its process dies. Codex claims expire after 24 hours without a guarded action or at SessionEnd. Concurrent hooks wait up to two seconds and recover abandoned locks. A resumed task with a new session ID counts as a different session. If a crash leaves a claim, confirm the previous session is finished before running `node .claude/hooks/agent-guard.mjs release`. See the [recovery instructions](docs/working-together.md) for stale locks.

## Check an installation

Run these in the project after setup. Use Node 18+ and Git 2.38+.

```sh
node .claude/hooks/agent-guard.mjs doctor
node .claude/hooks/agent-guard.mjs status
node .claude/hooks/agent-guard.mjs conflicts
```

**Doctor** works offline. It checks tool versions, the effective executable Git hook, both clients' hook definitions, required files, checkout protection and claim state. Exit 1 means an installation check failed. Review trust in each client separately. On a fresh clone with no existing hooks, activate the Git hook once with `git config core.hooksPath .githooks`. Preserve existing hooks and hook managers as described in [setup](skills/play-nice/SKILL.md).

**Status and conflicts** can use the signed-in GitHub CLI to read PR metadata. So can SessionStart and Stop. Set `AGENT_GUARD_OFFLINE=1` or pass `--offline` to skip network access. This repo's automatic hooks use offline mode. Conflict checks return 1 on conflicts or incomplete coverage. For same-repo PRs a cached origin branch can be compared with an explicit warning. Fetch missing tips and retry. The guard checks up to 101 PRs and reports when the cap is reached. The skill separately reads the published version from GitHub.

## Optional local exceptions

Standalone feature branches are enabled by default. Ignored-file edits and fast-forward updates remain off. With owner approval, use `git config --local <key> true` or `false` to change a setting. Local config applies to the clone and all linked worktrees. Owner approval is a written rule. The guard cannot enforce who changes local Git config. An agent must never enable an exception on its own.

| Key | Effect |
|---|---|
| `playnice.allowStandalone` | On by default. A dedicated clone can use a named feature branch. Adding any linked worktree protects the primary checkout again. Set this to false for a live folder or a shared checkout. |
| `playnice.allowIgnored` | Permit direct file edits, patch paths and simple shell redirects that Git confirms are ignored. Tracked files remain protected. This does not grant permission to read or expose secrets. |
| `playnice.allowFastForward` | Permit `git pull --ff-only` with no arguments or with `origin <default>` in a clean primary checkout on the default branch. Get any required network approval first. |

## Limits

- These checks help prevent mistakes. The guard checks common shell operations, including redirects around heredocs. It does not interpret Python, JavaScript or other program bodies. Scripts, aliases, complex shell syntax and tools that do not invoke hooks can still write files. Give every task its own linked worktree or dedicated clone. Keep one session per worktree. If Node or the script is missing, pre-commit warns and continues other checks. Git hooks require local activation and client hooks require trust.
- Windows Codex CLI 0.177.4 was exercised with a local test provider for session start, a blocked shell write and session end. Patch coverage uses simulated events. See [Codex hook configuration](https://developers.openai.com/codex/hooks/). Claude Code was previously tried on Windows. Gemini relies on written rules and the Git hook.
- Untracked files, uncommitted work on other branches and duplicate task assignments need human review. A shared task tracker can help.
- The SharePoint and OneDrive guidance is untested. It relies on Microsoft's versioning and check-out features.

## Install

In Claude Code:

```
/plugin marketplace add prosenbaum/play-nice
/plugin install play-nice@play-nice
```

Then, in a session opened on your repo, type `/play-nice` or ask for the repo to be made safe for several agents. The skill tells you what it will push and waits for your OK before it does.

## Other agents (Codex, Gemini and others)

Any capable agent can run full setup from accessible sources. Record gaps in docs/README.md. Clone this repo somewhere every agent can read, and point the agent's skills folder at `skills/play-nice` in the clone. The skill checks `VERSION` on GitHub at the start of every use and asks permission before updating.

## Update

```
/plugin marketplace update play-nice
```

The current version is in `VERSION`. It must match the plugin manifest. The skill metadata accepts name and description. The tests check this.

## Remove from a repo

Remove only the play-nice entries from both client hook configurations and the Git pre-commit script. Preserve unrelated hooks. Restore the previous hooks path if setup changed it, then remove the guard when nothing references it. Keep the written rules if useful.

## Develop

```
node --test
```

The tests build a throwaway repo with two worktrees and play the part of agent sessions.

## Credits

Ideas borrowed from other people's work on the same problem:

- [Clash](https://github.com/clash-sh/clash): checking for real conflicts with a trial merge.
- [agent-lease-mcp](https://github.com/Buggy1111/agent-lease-mcp): running one guard from both Claude Code and Codex hooks.
- [agent-lock](https://github.com/lovieco/agent-lock): checking a process's start time as well as its number.
- [steipete/agent-scripts](https://github.com/steipete/agent-scripts): git-safety rules for agents.
- [claude-bulkhead](https://github.com/dooly6276/claude-bulkhead): blocking commands that discard other sessions' work.
- [Beads](https://github.com/gastownhall/beads): task claiming.
- [AGENTS.md](https://agents.md): one rules file for every agent.
