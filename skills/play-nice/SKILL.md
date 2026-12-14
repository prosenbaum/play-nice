---
name: "play-nice"
description: "Sets up a git repo (GitHub first, other hosts too) so several AI agents of any type or provider (Claude, Gemini, Codex and others) can work in it at the same time without colliding, and so any agent can pick up where the last one left off. Installs shared working rules in AGENTS.md, a folder and branch per agent, hooks that enforce the rules, and a docs/ record of decisions and context. Use when someone wants a repo made safe for multiple or parallel agents, reports agents overwriting each other or opening conflicting pull requests, wants agent rules kept current across tools, or wants a project's context backed up into its repo. For a project kept in SharePoint or OneDrive it only points agents at Microsoft's own versioning and check-out."
---

# Play nice

## Before each use: check you have the latest

The one source of this skill is https://github.com/prosenbaum/play-nice. Copies on any computer can fall behind, so check on every use, before anything else:

1. Respect network permission rules. When offline skip the lookup and report that the version was not checked. Otherwise read the latest version: `https://raw.githubusercontent.com/prosenbaum/play-nice/main/VERSION` (or `gh api repos/prosenbaum/play-nice/contents/VERSION --jq .content`, which is base64).
2. Compare with the local plugin's root `VERSION` or its manifest. If neither is present, report that the installed version is unknown.
3. If a newer release is available, explain what will change and ask for approval before replacing any files. Follow the owner's installation process. Never edit a shared checkout, overwrite local changes or download code over a live install. Review hook changes before trusting them. After an approved update, read the skill again.
4. If GitHub can't be reached, say so in one line and carry on with this copy.

Goal: any agent, from any tool, can walk into the project's repo and work safely alongside the others, starting from where the last one left off. Two things make that true, and this skill installs and maintains both in one PR:

- **Working rules and hooks** so agents working at the same time can't collide: each in its own folder and branch, committed before every pause, aware of the open pull requests.
- **`docs/` as the single master record** of everything that isn't code, so a new session can rebuild full context from the repo alone. Project memory then shrinks to short pointers into docs/, so the two can't drift.

## Starting

If this skill started without the user asking for it, say "Starting play-nice automatically because <reason>." and ask whether to continue.

On every use, including when the user asked by name, tell them before anything is pushed and wait for their OK:

- Full setup: "This puts approved project context and decisions into <repo> and installs local Claude Code, Codex and Git hooks. Trusted session hooks can query GitHub for open PRs."
- Upkeep: "This updates working rules and hooks in <repo>. Trusted session hooks can query GitHub for open PRs. No project memory is copied."

Include anything section 0 turned up, such as uncommitted changes that aren't yours. In a scheduled or unattended run, do the work locally, skip the push and the PR, and report that they were skipped.

Pick where the project lives:

- **Git repo** (GitHub, GitLab, Azure DevOps, Bitbucket or any other host): the full skill applies. Commands below use GitHub's `gh`. On another host use its own tool or web page for the same step (list open pull or merge requests, open a draft one).
- **SharePoint or OneDrive library**, with no git: go to section 8, which is short. This skill is built for git. For a library it adds the shared record and points agents at Microsoft's own versioning and check-out, and builds nothing of its own on top.
- **A git repo inside a synced folder**: stop and tell the user. Syncing corrupts git's own files. The repo has to move out of the synced folder first.

Then, for a git repo, pick the mode:

- **Full setup**: the repo has no `docs/decisions/`. Do every section.
- **Upkeep**: the repo already has its docs/ record. Do section 0, section 7 (install or update the working rules and hooks) and section 6, as its own small PR.

## Data leaving this session

- Check the host and repository visibility before gathering. Pushing publishes the staged files to everyone with repository access. Use public sources only in public repos unless the owner explicitly approves specific additional material.
- The version check reads GitHub. Status, conflicts, SessionStart and Stop can run `gh pr list`. Get permission where required or set `AGENT_GUARD_OFFLINE=1` or append `--offline` to those hook commands. Offline reports are incomplete. Doctor works offline. Respect local restrictions on fetching, pushing, external sources and deleting.

## Fallbacks

- Any agent with Git and file access can perform Full setup. Start with the repo, its history and approved project sources. Use native tools for the current host. Skip inaccessible memory, threads, exports and accounts, document gaps and never imply the backup is complete. Do not replace memory for missing or unverified sources.
- A source in section 1 can't be read from this session (another tool's memory, a chat history, a shared drive): gather from what the repo and the user can provide, and list in docs/README.md what could not be read.
- No `gh`, or a git host other than GitHub: use that host's tool or connector, or give the user the branch name and ask them to open the pull request.
- No shell or file tools: say the skill can't run here and ask the user to open it in a coding session with shell access.
- Without Node 18+ do not install executable hooks. Install written guidance, report missing protection and arrange a follow-up. If Node or the guard later goes missing, the commit hook warns and continues existing checks. Git 2.38+ is needed for conflict checks.
- AskUserQuestion unavailable: ask in plain text and wait.
- pandoc or Pillow missing: keep the original file in plans/originals/ or skip the picture, and note it in docs/README.md.

## Principles (apply all of them)

1. **One master copy.** docs/ is the source of truth. Memory, AGENTS.md and PRODUCT.md point into it and never repeat it. Where two copies disagree, docs/ wins.
2. **One short agent file that every tool reads.** AGENTS.md is a few lines: what to read first, the four working rules, the 2 or 3 project rules, and links. CLAUDE.md and GEMINI.md each hold only the line `@AGENTS.md`, so Claude, Gemini, Codex and any other agent start from the same rules. Agents read it every session, so every extra line costs.
3. **Product brief.** One page, `docs/brief.md`: what it is, who it's for, goals, non-goals, how we'll know it works. Link each line to its decision record.
4. **Decision records, not topic notes.** One file per decision, numbered `NNNN-slug.md`, with Date, Status (Proposed / Accepted / Superseded by NNNN), Supersedes, Context, Decision, Why, and a Detail link. A changed decision gets a NEW record and the old one only changes its Status. "How it works" detail goes in `reference/`.
5. **Images only when they explain a decision.** Keep about one picture per decision that is easier to see than read, linked from that record. PR before/after checks stay on the PR.
6. **Safe for several agents, of any kind.** Any number of agents may be in the repo at once: different tools, one computer or many, with any amount of time between the owner's approvals. The main project folder is read-only, each agent works in its own folder on its own branch, commits before ending a turn, and reads the open pull requests before choosing work. A branch without its own folder is not enough, because agents in one folder share the same files on disk. Hooks enforce what can be enforced, and separate folders per tool cover the agents that hooks can't reach.

## 0. Before touching the repo (this skill follows its own rules)

- If `.claude/hooks/agent-guard.mjs` exists, run `node .claude/hooks/agent-guard.mjs status` and do what it says.
- Otherwise check by hand: `git status --short`, `git worktree list`, `git branch --show-current`, `gh pr list --state open` (without `gh`: `git fetch origin` then `git branch -r` to see branches in progress). Uncommitted changes you didn't make mean someone else is working there. Don't edit, stash, commit or discard them. Tell the owner.
- Work in your own worktree on a new branch from the fetched default branch: `git fetch origin`, then `git worktree add --no-track ../<repo>-<task> -b <branch> origin/<default>`, with `docs/project-backup` as the branch for a Full setup and `chore/working-rules` for Upkeep (add a date if that branch exists). Push later with `bash .githooks/push`. Never edit the main checkout. It may be a live folder that an updater pulls into.
- If an open PR already touches docs/, AGENTS.md or CLAUDE.md, tell the owner and build on it or wait. Don't open a second one.

## 1. Gather (read everything before writing anything)

The aim is to move what agents know about the project out of any one tool and into the repo. Use every source this session can reach, and list in docs/README.md the ones it could not.

- **Agent memory, from whichever tool holds it.** Read every document, not only the index. The topic notes hold the dates, reasons and PR numbers. In a Claude project that is `memory_list` then `memory_read` on each one. Elsewhere it may be a memory folder, a rules file, or notes the tool keeps per project.
- **Existing agent files in the repo.** AGENTS.md, CLAUDE.md, GEMINI.md, `.cursor/rules`, `.github/copilot-instructions.md`, PRODUCT.md, DESIGN.md. They get merged into AGENTS.md and docs/ (section 7), and stale lines get fixed.
- **Project files and uploads** attached to the session or kept beside the repo (in Claude projects, `/mnt/project-files/`, trailing slash, and never search the whole mount). `du -sh` each top folder and `file *` to see docx, pdf, zip, video. Check uploads with `file` and `md5sum`, since they are often duplicates. Never commit reference images the owner said must stay out of the repo.
- **Shared documents** the project relies on: Claude Docs, Google Docs, SharePoint or OneDrive files, wiki pages. Export or convert each to Markdown with a link back to the live copy. A Claude Docs `export` comes back as base64 inside the tool result only, never as a file, so transcribe it or convert a .docx copy with pandoc. Web-page mockups: list the link and the decision each led to, and don't copy them.
- **Conversations and threads** that hold decisions, in whatever tool has them. Read the titles and states, then the last two messages of each blocked one to learn what it waits on. Copy decisions, not conversations. If this session can't read them, ask the owner for the decisions that aren't written down anywhere.
- **Repo state.** Open pull requests, existing docs/, and what the build and deploy actually serve.

## 2. Layout

```
AGENTS.md          a few lines of links + rules, read by every agent (never served, no secrets)
CLAUDE.md  GEMINI.md   one line each: @AGENTS.md
.claude/           settings.json hooks + hooks/agent-guard.mjs (section 7)
.codex/            hooks.json, the same guard for Codex sessions (section 7)
docs/
  README.md        start here: reading order, folder map, "master copy" note, what's left out and why, how to keep current
  working-together.md   rules for several agents at once (section 7)
  brief.md         product brief
  decisions/       README.md index table (# | decision | date | status) + NNNN-slug.md records
  reference/       how-it-works notes, one per subject (the old memory topic docs)
  ROADMAP.md       ONE page: done / waiting on owner / before launch / go-live / after launch
  links.md         live Claude Docs + mockups, sites, accounts (no secrets), every thread + state
  plans/  legal/   Markdown, with docx/pdf kept in plans/originals/ and pandoc images in media/
  assets/          the few decision pictures, flat, WebP
  prices/ design/ audit/ history/   as the project needs
```

- Build decision records from memory: every dated owner decision in the index and topic docs becomes one record. Generate them from a small Python list (id, slug, title, date, status, superseded_by, context, decision, why, reference) so the index table and the Supersedes back-links are computed, not hand-typed.
- Status: Accepted when the owner said yes and it shipped or stands. Proposed when it waits on their OK or an unmerged PR. Superseded when a later record replaced it (e.g. a domain that was dropped).
- Rewrite memory wiki links `[[name]]` to relative links. After moving files, run a link check over every .md (resolve each relative target, report missing).
- Each copied Claude Doc starts with a one-line note: source link, snapshot date, and what later decisions supersede.
- ROADMAP merges the punch list, go-live checklist, launch plan and open threads. Drop what's done and name open PRs by number.

## 3. Privacy and deploy exclusion (check, don't assume)

- If the project deploys, read its build and deploy configuration. Keep docs/, .claude/ and .codex/ outside every served folder.
- For deployable projects build, then check the output for docs paths and internal markers using filename-only searches. Never print matching lines.
- For sites add a test that no shipped code or built output exposes internal project documents.
- Scan staged text with a redacting scanner. As a minimum use `git grep --cached -IlE "(sk_(test|live)_|rk_(test|live)_|whsec_|re_[A-Za-z0-9]{16,}|ghp_|github_pat_|AKIA|BEGIN .*PRIVATE KEY)" -- docs` which prints only filenames. Check other staged paths, exports and binaries separately. Never print matching lines or copy .env files. Resolve all findings before committing. A pattern scan cannot certify privacy.
- Mark internal sources clearly and keep them out of public builds.
- If the repo is public, stop and ask before committing anything from memory.
- Pushing a branch may trigger a preview deploy. Know what it overwrites.

## 4. Binaries

- Pick the decision pictures first, then convert only those: PNG → WebP with Pillow `quality=82, method=6` (Python `-I` on shared-folder files). Aim for a couple of MB total (rule of thumb).
- docx → Markdown: `pandoc -f docx -t gfm --wrap=none --extract-media=<dir>`, fix media paths to relative, keep originals.
- Skip one-off bug uploads, videos, duplicates (md5). Say in docs/README.md what was left out and why.
- No Git LFS unless the repo already uses it.
- Never let a big binary land in a commit you'll later prune: add images only after choosing them. If it happens, ask the owner to **squash-merge** (force-pushing is against the working rules) and say so in the PR body.

## 5. Keep it in sync

AGENTS.md, in a few lines (start from `kit/AGENTS.md`): read docs/README.md, brief.md and decisions/README.md first. The four working rules. docs/ is the master record, so a new owner decision becomes a decision record in the same PR as the code. docs/ is never served or imported. No secrets. If the repo already has a CLAUDE.md with rules in it, move them into AGENTS.md and leave `@AGENTS.md` behind. Put the detailed upkeep rules once, in docs/README.md "Keeping this folder current".

Memory, after the PR merges (before that, main has no docs/ and pointers would dangle): replace each memory topic doc with 1 to 3 lines pointing at its record/reference path, and keep in memory only what can't live in the repo (private personal details, things the owner said must stay out of git). Tell the owner you'll do this at merge.

## 6. Ship

- Full test suite and build once at the end, and report counts.
- `git add` only the paths you changed (docs/, .claude/, .codex/, the git hooks folder, AGENTS.md, CLAUDE.md, GEMINI.md, PRODUCT.md, the test). Never `git add -A` (stray symlinks like node_modules, and other agents' files).
- PR body: what's in docs/, privacy checks run, what was left out, merge method, test results, and that the hooks start working in each folder once it contains the merged default branch. Assign the owner and subscribe to PR activity.

## 7. Working rules for several agents (every repo, and kept current)

This is what makes the skill's rules apply in every later session, in every tool, without the skill being run: the rules live in the repo, every agent's start file points at them, hooks check them in Claude Code, and each tool is set up to give its agents their own folder. The files are in this skill's `kit/` folder.

Install, or in Upkeep mode update:

1. `kit/agent-guard.mjs` → `.claude/hooks/agent-guard.mjs`, unchanged. Its header carries a version (`agent-guard v3`). If the repo's copy is older than the kit's, replace it.
2. `kit/settings-hooks.json` → merge or update its four hook entries once by event and guard action into `.claude/settings.json`, or copy it there if the repo has none. Keep every hook and permission already there, and never touch `settings.local.json`.
   Also `kit/codex-hooks.json` → `.codex/hooks.json`, so Codex sessions run the same guard. If the repo already has a `.codex/hooks.json`, update the four guard actions without duplicating them or disturbing other hooks. Tell the owner that Codex will ask them to review and trust these hooks once (`/hooks`).
   Use .worktreeinclude only for approved non-secret configuration. Never copy secrets automatically.
3. Inspect existing commit workflows and `git config --show-origin --get core.hooksPath` plus `git rev-parse --git-path hooks/pre-commit`. Confirm any intentional direct commits with the owner. Never modify global, shared or generated hooks. If the hook is managed, integrate via its supported project configuration or stop and report the gap. For an existing tracked POSIX pre-commit, preserve the shebang and existing checks. Insert the entire kit conditional block once before any early exit or exec, never replace the original script. Test both failure paths. For a new setup copy `kit/pre-commit` to `.githooks/pre-commit`. Stage it with `git add --chmod=+x <path>`, set the executable bit on Unix and ensure LF via .gitattributes. Document one-time activation with `git config core.hooksPath .githooks` only for clones without competing hooks. Run doctor after activation.
   For GitHub projects, inspect the existing test workflow, deployment triggers, required checks and local hooks. Put the full local verification commands in an executable `.githooks/checks.sh` with `set -e`. Install `kit/pre-push` and `kit/push` as executable LF files under `.githooks`. Preserve other hooks, including secret scanning. Use only `workflow_dispatch` for hosted tests and remove runner-based gates. Keep deployment and security triggers intact. Document dependency setup. Exercise failure and success locally. Use `bash .githooks/push` for authorized GitHub pushes. For other hosts adapt the status publisher and the instructions before installation.
4. `kit/working-together.md` → `docs/working-together.md`. Fill in the "This repo" section at the end (default branch, owners, check command, path of the main project folder) and replace `<default>` and `<repo>` in the commands. Keep the four rules as they are. Drop the ROADMAP mentions if the repo has no docs/ROADMAP.md.
5. AGENTS.md carries the four rules (copy them from `kit/AGENTS.md`, filling in `<repo>` and `<default>`). CLAUDE.md becomes the single line `@AGENTS.md`. GEMINI.md gets that line plus "If the line above did not load a file, open AGENTS.md and follow it.", because the import is confirmed for Claude Code only. Move any rules they held into AGENTS.md first, so nothing is lost and nothing is said twice.
6. Add working-together.md to the reading order in docs/README.md, and add a decision record (Proposed until the owner merges) for adopting the rules.
7. Optional, ask the owner first: task claiming. If several agents pick their own work from a list, two can take the same task before either has pushed, and nothing above catches that. A task tracker with atomic claiming closes the gap. Beads (github.com/gastownhall/beads) is the widely used one. Don't install it yourself: its installer downloads a program and adds its own hooks, so describe it and let the owner decide. If the repo already uses one, say so in the "This repo" section of docs/working-together.md.
8. Set up each tool the owner uses so its agents get their own folder without being asked. List the tools (ask if unsure), then for each one tell the owner the setting and ask before changing it:
   - Claude desktop app: start sessions with their own worktree.
   - T3 Code: Settings, new threads, set the default to a new worktree (the setting is `defaultThreadEnvMode`). T3 keeps its worktrees under `~/.t3/worktrees`, so say so if that drive is short of space.
   - A tool with no worktree option: create a linked worktree with Git and point the tool there.
   - A dedicated cloud or local clone without linked worktrees can use a named feature branch by default. Protect live folders with `git config --local playnice.allowStandalone false` after owner approval. Stricter project instructions still apply.
   - Review the optional local exceptions in working-together.md with the owner. Keep ignored edits and fast-forward updates off unless explicitly approved. Standalone feature branches, ignored file edits and clean fast-forward updates each have a separate setting.
9. Commit the install, then test in the PR branch before shipping (before the commit, `status` lists your own new files as changes that aren't yours):
   - `node .claude/hooks/agent-guard.mjs status` prints the folder, branch and worktrees.
   - In a disposable linked worktree with no active session, simulate two agents. The second must be refused (exit 2). Never release the current session to run this test.
     `echo '{"session_id":"a","cwd":"."}' | node .claude/hooks/agent-guard.mjs session-start --agent codex`
     `echo '{"session_id":"b","cwd":".","tool_name":"Edit","tool_input":{"file_path":"README.md"}}' | node .claude/hooks/agent-guard.mjs pre-tool`
     then `node .claude/hooks/agent-guard.mjs release`.
   - `node .claude/hooks/agent-guard.mjs doctor` checks the local install. `node .claude/hooks/agent-guard.mjs conflicts` exits 1 for conflicts or incomplete comparisons. Investigate warnings.
   - In a disposable clone with the hooks enabled, verify the default branch refuses commits, then create a feature branch and verify it can commit. Add a linked task worktree. Confirm the primary checkout now refuses feature commits and the linked task branch accepts them. Follow local approval rules for cleanup.

Describe the checks and limits from docs/working-together.md. The guard protects the default branch and primary checkouts with linked worktrees, serializes claims, checks every direct patch target and recognizes common shell writes. Unknown shell constructs, scripts and untrusted hooks can escape coverage. Never rely on it as a sandbox.

State in the PR which clients were tested, which hooks are active, what the owner needs to trust, and any gaps. Codex claims end on SessionEnd, confirmed release or 24 hours of inactivity. Claude also checks process liveness. Only committed work is compared. Cached origin tips can be used with a warning for same-repo PRs, scoped to this branch's changed files. Checks can be incomplete. Other agents depend on Git hooks and separate worktrees. Two agents picking the same task still need a shared task tracker.

## 8. SharePoint or OneDrive library (no git)

Microsoft 365 already has what agents need to share files safely: version history with draft and published versions, check-out so only one editor has a file at a time, and content approval so a new version is reviewed before others see it. Use those. Don't add claim files, change logs or copies with version names.

1. Ask the library's owner to turn on version history with minor versions, required check-out, and content approval if they want reviews. These are library settings, and only the owner should change them.
2. Do section 1 (gather) and build the `docs/` layout from section 2 in the library, as Markdown.
3. `kit/AGENTS.md` → `AGENTS.md` at the top of the library, with its four rules replaced by the four from `kit/working-together-shared-folder.md`.
4. `kit/working-together-shared-folder.md` → `docs/working-together.md`, with the "This project" section filled in.
5. Run a redacting, filename-only scan over docs/ before saving (without Git, use a local scanner), and check who the library is shared with. If it is shared outside the owner's organisation, stop and ask before writing anything from memory.
6. Skip sections 0, 3 (deploy checks), 6 and 7. There is no pull request: tell the user what was added and where.

Limits to tell the user: a personal OneDrive has version history but no required check-out or content approval, so it protects less than a SharePoint library. Microsoft has not published guidance written for agents editing shared files (checked December 2026), so these are its practices for people applied to agents. This section has not been run end to end.

## Lessons learned

- Claude Docs `export` never writes a file. Plan for transcription, or find a docx copy.
- Memory can lag the code: check PR states before writing Accepted or Proposed.
- Thread lists show state, not why. The last two messages of a blocked thread give the "waiting on" line.
- Project files can be older than the repo copy of the same doc. Diff before overwriting and keep the newer.
- Old design-tool files (PRODUCT.md, DESIGN.md) go stale quietly. Check them against the brief.
- A Gemini agent started from T3 Code and a Claude agent in the desktop app shared one project folder on one computer, overwrote each other's uncommitted edits and opened PRs that conflicted. The repo had only CLAUDE.md, so the Gemini agent read no rules at all. Rules have to live in AGENTS.md, and each tool needs its own folder by setup, because hooks cannot reach every client.
- The git stash list is shared across all worktrees of a repo. Use `wip:` commits.
- An agent that finds another agent's uncommitted edits may treat them as mess and run `git reset` or `git restore` to clean up, and a rule file alone doesn't reliably stop it. Separate folders are what prevents this, and the guard checks common forms of those commands when changes that aren't the session's own are present.
- Two files changing in the same pull requests is not a conflict. Only a trial merge tells. The guard uses `git merge-tree`, which changes nothing on disk.
