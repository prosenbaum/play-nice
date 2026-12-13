# play-nice

A Claude Code plugin that sets up a git repo so several AI agents can work in it at the same time, from different tools, without overwriting each other. It also gives the repo a written record that lets any agent start where the last one stopped.

It was written after a Gemini agent and a Claude agent shared one project folder on one computer, overwrote each other's uncommitted edits and opened pull requests that conflicted.

## What it installs in your repo

Run the skill once in a repo and it opens a pull request that adds:

| File | What it does |
|---|---|
| `AGENTS.md` | Four working rules, read by every agent. `CLAUDE.md` and `GEMINI.md` point to it. |
| `docs/working-together.md` | The detail behind the rules. |
| `.githooks/pre-commit` | Refuses commits on the default branch, for every agent and person. |
| `.claude/hooks/agent-guard.mjs` and `.claude/settings.json` | Claude Code hooks that check the rules in every session. |
| `docs/` | A record of decisions, the product brief and the roadmap, so context lives in the repo and not in one tool's memory. |

## The four rules

1. The main project folder is read-only. Nobody edits or commits there, or on the default branch.
2. Each agent makes its own folder (a git worktree) and its own branch before its first edit. One task, one folder, one branch, one pull request.
3. Each agent commits its work before ending a turn.
4. Each agent reads the open pull requests before choosing work.

A branch without its own folder is not enough. Two agents in one folder share the same files on disk, whatever branches they name.

## What the Claude Code hooks do

- At session start they report who else is working in the folder, changes that were already there, and the open pull requests with the files each one touches.
- They block edits and commits on the default branch.
- They block edits and git commands in a folder that another running session is using. A session keeps its folder for as long as it is running, with no time limit.
- They block force-pushes.
- They stop a turn from ending while that session's tracked changes are uncommitted.

The guard is one Node script of about 300 lines. It contacts nothing except the GitHub CLI, to list open pull requests.

## Limits

- The hooks run only in Claude Code and need Node. Other agents get `AGENTS.md`, the commit lock and the written rules. Nothing can block them from editing a folder they have been given, so give each tool its own folder (the skill walks through this).
- The pull request list needs the GitHub CLI (`gh`), signed in. It informs and does not block.
- Two agents handed overlapping tasks before either has pushed can't be detected.
- Tested on Windows with the Claude Code command line. macOS, Linux, the desktop app's worktree sessions and git hosts other than GitHub are not tested yet.
- For a project in SharePoint or OneDrive there is no git, so the skill only points agents at Microsoft's own version history, check-out and content approval. That part is untested.

## Install

In Claude Code:

```
/plugin marketplace add prosenbaum/play-nice
/plugin install play-nice@play-nice
```

Then, in a session opened on your repo, type `/play-nice` or ask for the repo to be made safe for several agents. The skill tells you what it will push and waits for your OK before it does.

## Update

```
/plugin marketplace update play-nice
```

## Remove from a repo

Delete `.claude/hooks/agent-guard.mjs`, the four hook entries in `.claude/settings.json` and `.githooks/pre-commit`. The rules in `AGENTS.md` and `docs/working-together.md` are plain text and can stay or go.
