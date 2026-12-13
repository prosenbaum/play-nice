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
| `.codex/hooks.json` | The same guard for Codex sessions. |
| `docs/` | A record of decisions, the product brief and the roadmap, so context lives in the repo and not in one tool's memory. |

## The four rules

1. The main project folder is read-only. Nobody edits or commits there, or on the default branch.
2. Each agent makes its own folder (a git worktree) and its own branch before its first edit. One task, one folder, one branch, one pull request.
3. Each agent commits its work before ending a turn.
4. Each agent reads the open pull requests before choosing work.

A branch without its own folder is not enough. Two agents in one folder share the same files on disk, whatever branches they name.

## What the hooks do

In Claude Code and Codex sessions:

- At session start they report who else is working in the folder, changes that were already there, who commits will be recorded as, and the open pull requests with the files each one touches.
- They block edits and commits on the default branch.
- They block edits and git commands in a folder that another running session is using. A Claude session keeps its folder for as long as it is running, with no time limit, and a crashed session frees it at once.
- They block force-pushes, and commands that would discard uncommitted changes that are not the session's own (`git reset --hard`, `git clean`, `git stash` and similar).
- They stop a turn from ending while that session's tracked changes are uncommitted.
- After each commit they try a merge in memory against every other branch in progress (other folders on the same computer and fetched pull request branches) and report real conflicts at once. Any agent can run the same check by hand: `node .claude/hooks/agent-guard.mjs conflicts`.

The guard is one Node script with no dependencies. It contacts nothing except the GitHub CLI, to list open pull requests.

## Limits

- The hooks need Node. They run in Claude Code and Codex. Other agents get `AGENTS.md`, the commit lock and the written rules. Nothing can block them from editing a folder they have been given, so give each tool its own folder (the skill walks through this).
- The Codex hooks were written from OpenAI's hook documentation and have not been run against Codex yet.
- The pull request list needs the GitHub CLI (`gh`), signed in. It informs and does not block.
- The conflict check compares committed work only.
- Two agents handed the same task before either has committed can't be detected. A task tracker with claiming, such as Beads, covers that, and the skill offers it as an option.
- The guard's tests run on Windows, macOS and Linux. Real sessions have been tried only with the Claude Code command line on Windows.
- For a project in SharePoint or OneDrive there is no git, so the skill only points agents at Microsoft's own version history, check-out and content approval. That part is untested.

## Install

In Claude Code:

```
/plugin marketplace add prosenbaum/play-nice
/plugin install play-nice@play-nice
```

Then, in a session opened on your repo, type `/play-nice` or ask for the repo to be made safe for several agents. The skill tells you what it will push and waits for your OK before it does.

## Other agents (Codex, Gemini and others)

Clone this repo somewhere every agent can read, and point the agent's skills folder at `skills/play-nice` in the clone. The skill checks `VERSION` on GitHub at the start of every use and tells the agent to `git pull` when its copy is behind.

## Update

```
/plugin marketplace update play-nice
```

The current version is in `VERSION`. It must match `version` in `.claude-plugin/plugin.json` and in the skill's front matter. The tests check this.

## Remove from a repo

Delete `.claude/hooks/agent-guard.mjs`, the four hook entries in `.claude/settings.json`, `.codex/hooks.json` and `.githooks/pre-commit`. The rules in `AGENTS.md` and `docs/working-together.md` are plain text and can stay or go.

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
