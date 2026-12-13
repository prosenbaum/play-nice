#!/usr/bin/env node
// agent-guard v1. Keeps agents that share this repo out of each other's way.
// Rules and reasons: docs/working-together.md. Installed by the play-nice skill.
//
// Called by Claude Code hooks (.claude/settings.json), by .githooks/pre-commit, and by hand:
//   node .claude/hooks/agent-guard.mjs status    who is working in this folder, and its state
//   node .claude/hooks/agent-guard.mjs release   clear this folder's claim (only when the owner
//                                                confirms the other session is finished)
//
// A session "claims" a folder by writing agent-guard-claim.json inside that worktree's git
// directory (never tracked, one per worktree). A claim is live for as long as the session's
// process is running, however long it waits, and ends when the session ends or its process
// is gone. There is no timer. The guard fails open: if it can't work something out,
// it allows the action.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const GIT_CHANGING =
  /\bgit\s+(?:-C\s+("[^"]+"|'[^']+'|\S+)\s+)?(commit|add|stash|checkout|switch|reset|clean|merge|rebase|pull|restore|rm|mv|cherry-pick|revert|am|apply)\b/;

const FORCE_PUSH = /\bgit\s+(?:-C\s+\S+\s+)?push\b[^|;&]*\s(--force\b|--force-with-lease\b|-f\b)/;

// The process that owns a claim is the Claude Code session that ran this hook (our parent).
// AGENT_GUARD_PID overrides it for tests.
const OWNER_PID = Number(process.env.AGENT_GUARD_PID) || process.ppid;

const mode = process.argv[2] || 'status';
const scriptDir = path.dirname(fileURLToPath(import.meta.url));

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trimEnd();
  } catch {
    return null;
  }
}

function norm(p) {
  const r = path.resolve(p);
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function existingDir(p) {
  let d = path.resolve(p);
  while (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) {
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return d;
}

function commonDir(dir) {
  const c = git(['rev-parse', '--git-common-dir'], dir);
  return c ? norm(path.resolve(dir, c)) : null;
}

function repo(dir) {
  const d = dir && existingDir(dir);
  if (!d) return null;
  const top = git(['rev-parse', '--show-toplevel'], d);
  const gitDir = git(['rev-parse', '--absolute-git-dir'], d);
  if (!top || !gitDir) return null;
  // Guard only this repo (any of its worktrees), never another repo a session happens to edit.
  if (commonDir(d) !== commonDir(scriptDir)) return null;
  let def = git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], d);
  def = def ? def.replace(/^origin\//, '') : null;
  if (!def) def = ['refs/remotes/origin/main', 'refs/heads/main'].some((ref) => git(['rev-parse', '--verify', '--quiet', ref], d)) ? 'main' : 'master';
  return {
    top,
    def,
    branch: git(['branch', '--show-current'], d) || '',
    claimFile: path.join(gitDir, 'agent-guard-claim.json'),
  };
}

function changes(r) {
  const out = git(['status', '--porcelain'], r.top);
  if (!out) return [];
  return out.split('\n').filter(Boolean).map((l) => ({ code: l.slice(0, 2), file: l.slice(3) }));
}

function readClaim(r) {
  try {
    return JSON.parse(fs.readFileSync(r.claimFile, 'utf8'));
  } catch {
    return null;
  }
}

function writeClaim(r, claim) {
  try {
    fs.writeFileSync(r.claimFile, JSON.stringify(claim, null, 1));
  } catch {}
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function liveForeign(claim, sid) {
  return claim && claim.session_id !== sid && pidAlive(claim.pid);
}

// Open pull requests are the list of work already taken. Needs the GitHub CLI, signed in.
function openPrs(r) {
  let out = null;
  try {
    out = execFileSync('gh', ['pr', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,headRefName,isDraft,files'], {
      cwd: r.top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000,
    });
  } catch {}
  let prs = null;
  try {
    prs = JSON.parse(out);
  } catch {}
  if (!Array.isArray(prs)) return ['Open pull requests could not be listed (GitHub CLI missing or signed out). Check GitHub for work in progress before choosing yours.'];
  if (!prs.length) return ['No open pull requests.'];
  const lines = ['Open pull requests (work already taken; do not start a task that changes the same files without telling the owner):'];
  for (const pr of prs) {
    const files = (pr.files || []).map((f) => f.path);
    const shown = files.slice(0, 6).join(', ') + (files.length > 6 ? `, +${files.length - 6} more` : '');
    lines.push(`  #${pr.number}${pr.isDraft ? ' (draft)' : ''} ${pr.title} [${pr.headRefName}]${shown ? ' files: ' + shown : ''}`);
  }
  return lines;
}

// Take or refresh this session's claim. A new claim records which files were already
// changed, so the session is never asked to commit work that isn't its own.
function touch(r, sid, claim) {
  if (!sid) return;
  if (claim && claim.session_id === sid) {
    claim.last_seen = Date.now();
    claim.pid = OWNER_PID;
    claim.branch = r.branch;
    writeClaim(r, claim);
  } else {
    writeClaim(r, { session_id: sid, pid: OWNER_PID, started: Date.now(), last_seen: Date.now(), branch: r.branch, baseline: changes(r).map((c) => c.file) });
  }
}

function worktreeHelp(r) {
  // Name new worktrees after the main checkout, also when called from inside a worktree.
  const common = git(['rev-parse', '--git-common-dir'], r.top);
  const name = path.basename(common && path.basename(common) === '.git' ? path.dirname(path.resolve(r.top, common)) : r.top);
  return `Make your own worktree and work there:\n  git fetch origin\n  git worktree add ../${name}-<task> -b <task-branch> origin/${r.def}`;
}

function report(r, sid) {
  const claim = readClaim(r);
  const foreign = liveForeign(claim, sid);
  const dirty = changes(r);
  const lines = [`[agent-guard] Folder ${r.top}, branch ${r.branch || '(detached)'}, default branch ${r.def}.`];
  const trees = git(['worktree', 'list'], r.top);
  if (trees && trees.includes('\n')) lines.push('Worktrees of this repo (each may have an agent working in it):', ...trees.split('\n').map((t) => '  ' + t));
  if (foreign) {
    lines.push(
      (sid ? 'STOP: another session is working in this folder' : 'A session is working in this folder. Unless that session is you, STOP') + ` (branch ${claim.branch || '?'}, still running).`,
      'Do not edit, commit, stash, switch branch, reset or clean here. Edits and git commands that change this folder will be blocked.',
      worktreeHelp(r),
    );
  }
  const notMine = claim && claim.session_id === sid ? dirty.filter((c) => (claim.baseline || []).includes(c.file)) : dirty;
  if (notMine.length) {
    lines.push(
      `${notMine.length} uncommitted change(s) were already in this folder. They are not yours: do not edit, stage, stash, commit or discard these files, and tell the owner they are here:`,
      ...notMine.slice(0, 15).map((c) => `  ${c.code} ${c.file}`),
    );
    if (notMine.length > 15) lines.push(`  ... and ${notMine.length - 15} more`);
    if (!foreign) lines.push(worktreeHelp(r));
  }
  if (r.branch === r.def) {
    lines.push(`This folder is on the default branch, which must stay clean. Edits to tracked files and commits are blocked here.`);
    if (!foreign && !notMine.length) lines.push(worktreeHelp(r));
  } else if (!foreign && claim && claim.session_id !== sid) {
    lines.push(`Branch ${r.branch} was last used here by another session, which has ended. Carry on with it only if your task is that branch's task. For a different task, make a new worktree.`);
  }
  if (!git(['config', 'core.hooksPath'], r.top) && fs.existsSync(path.join(r.top, '.githooks'))) {
    lines.push('Git hooks are off in this folder. Turn them on now: git config core.hooksPath .githooks');
  }
  lines.push(...openPrs(r));
  lines.push('Before your first edit, read AGENTS.md and docs/working-together.md.');
  return { text: lines.join('\n'), foreign, claim };
}

function readInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

function block(msg) {
  process.stderr.write(`[agent-guard] ${msg}\nRules: docs/working-together.md\n`);
  process.exit(2);
}

function main() {
  if (mode === 'status' || mode === 'release' || mode === 'pre-commit') {
    const r = repo(process.cwd());
    if (!r) return;
    if (mode === 'status') console.log(report(r, null).text);
    if (mode === 'release') {
      fs.rmSync(r.claimFile, { force: true });
      console.log('[agent-guard] Claim cleared for ' + r.top);
    }
    if (mode === 'pre-commit' && r.branch === r.def && process.env.AGENT_GUARD_ALLOW_DEFAULT !== '1') {
      process.stderr.write(
        `[agent-guard] Commit refused: ${r.def} is the default branch. Commit on a task branch in your own worktree.\n` +
          worktreeHelp(r) +
          '\nThe owner can allow one commit with AGENT_GUARD_ALLOW_DEFAULT=1. Rules: docs/working-together.md\n',
      );
      process.exit(1);
    }
    return;
  }

  const input = readInput();
  const sid = input.session_id || null;

  if (mode === 'session-start') {
    const r = repo(input.cwd || process.cwd());
    if (!r) return;
    const rep = report(r, sid);
    if (!rep.foreign) touch(r, sid, rep.claim);
    console.log(rep.text);
    return;
  }

  if (mode === 'pre-tool') {
    const tool = input.tool_name || '';
    const ti = input.tool_input || {};
    let dir = null;
    let gitVerb = null;
    if (EDIT_TOOLS.has(tool)) {
      const file = ti.file_path || ti.notebook_path;
      if (!file) return;
      dir = path.dirname(path.resolve(input.cwd || process.cwd(), file));
    } else if (SHELL_TOOLS.has(tool)) {
      if (FORCE_PUSH.test(ti.command || '')) block('Blocked: no force-push. To catch up with the default branch, merge it into your branch.');
      const m = GIT_CHANGING.exec(ti.command || '');
      if (!m) return;
      gitVerb = m[2];
      const base = input.cwd || process.cwd();
      dir = m[1] ? path.resolve(base, m[1].replace(/^["']|["']$/g, '')) : base;
    } else return;

    const r = repo(dir);
    if (!r) return;
    const claim = readClaim(r);
    if (liveForeign(claim, sid)) {
      block(
        `Blocked: another session is working in ${r.top} (branch ${claim.branch || '?'}, still running). Leave this folder as it is.\n` +
          worktreeHelp(r) +
          `\nIf the owner confirms that session is finished, run: node .claude/hooks/agent-guard.mjs release`,
      );
    }
    if (r.branch === r.def) {
      if (gitVerb === 'commit') block(`Blocked: no commits on the default branch (${r.def}).\n` + worktreeHelp(r));
      if (!gitVerb) {
        const file = path.resolve(input.cwd || process.cwd(), ti.file_path || ti.notebook_path);
        const ignored = git(['check-ignore', '-q', file], r.top) !== null;
        if (!ignored) block(`Blocked: ${r.top} is on the default branch (${r.def}), which must stay clean.\n` + worktreeHelp(r));
      }
    }
    touch(r, sid, claim);
    return;
  }

  if (mode === 'stop') {
    if (input.stop_hook_active) return;
    const r = repo(input.cwd || process.cwd());
    if (!r) return;
    const claim = readClaim(r);
    if (!claim || claim.session_id !== sid) return;
    touch(r, sid, claim);
    const mine = changes(r).filter((c) => !(claim.baseline || []).includes(c.file));
    const tracked = mine.filter((c) => c.code !== '??');
    if (!tracked.length) return;
    const where = r.branch === r.def ? `a task branch (you are on the default branch, so first run: git switch -c <task-branch>)` : r.branch || 'your branch';
    block(
      `Before ending this turn, commit your work on ${where} (a "wip: ..." commit is fine, staged by path, never git add -A). Uncommitted:\n` +
        mine.slice(0, 20).map((c) => `  ${c.code} ${c.file}`).join('\n') +
        `\nLeave out files that are scratch, and say so. Committing is not merging: ask the owner about pushing or merging separately if that needs their OK.`,
    );
  }

  if (mode === 'session-end') {
    const r = repo(input.cwd || process.cwd());
    if (!r) return;
    const claim = readClaim(r);
    if (claim && claim.session_id === sid) fs.rmSync(r.claimFile, { force: true });
  }
}

try {
  main();
} catch (e) {
  process.stderr.write(`[agent-guard] skipped (${e && e.message})\n`);
  process.exit(0);
}
