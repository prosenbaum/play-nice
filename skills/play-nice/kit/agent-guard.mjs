#!/usr/bin/env node
// agent-guard v2. Keeps agents that share this repo out of each other's way.
// Rules and reasons: docs/working-together.md. Installed by the play-nice skill.
//
// Called by Claude Code hooks (.claude/settings.json), Codex hooks (.codex/hooks.json, with
// --agent codex), .githooks/pre-commit, and by hand:
//   node .claude/hooks/agent-guard.mjs status    who is working in this folder, and its state
//   node .claude/hooks/agent-guard.mjs conflicts branches whose committed work conflicts with yours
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
const PATCH_TOOLS = new Set(['apply_patch']); // Codex file edits: the patch text names the files
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const GIT_CHANGING =
  /\bgit\s+(?:-C\s+("[^"]+"|'[^']+'|\S+)\s+)?(commit|add|stash|checkout|switch|reset|clean|merge|rebase|pull|restore|rm|mv|cherry-pick|revert|am|apply)\b/;

// Commands that throw away uncommitted work across the whole folder.
const DISCARDS_ALL =
  /\bgit\s+(?:-C\s+\S+\s+)?(reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+(?:--\s+)?\.(?:\s|$)|restore\s+(?:--\S+\s+)*\.(?:\s|$)|stash\b)/;

const FORCE_PUSH = /\bgit\s+(?:-C\s+\S+\s+)?push\b[^|;&]*\s(--force\b|--force-with-lease\b|-f\b)/;

// The process that owns a claim is the Claude Code session that ran this hook (our parent).
// AGENT_GUARD_PID overrides it for tests.
const OWNER_PID = Number(process.env.AGENT_GUARD_PID) || process.ppid;

// Other agents run hooks through a shell, so the parent process is gone at once and can't
// show that the session is alive. Their claims count as live for HEARTBEAT_MINUTES after the
// session's last guarded action instead.
const AGENT = process.argv.includes('--agent') ? process.argv[process.argv.indexOf('--agent') + 1] : 'claude';
const HEARTBEAT = AGENT !== 'claude';
const HEARTBEAT_MINUTES = 60; // rule of thumb

const mode = process.argv[2] || 'status';
const scriptDir = path.dirname(fileURLToPath(import.meta.url));

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 }).trimEnd();
  } catch {
    return null;
  }
}

// Resolve links, so a folder reached through a linked path (macOS /var, a junction, a symlink)
// is still recognised as the same folder.
function norm(p) {
  let r = path.resolve(p);
  try {
    r = fs.realpathSync.native(r);
  } catch {}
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

// On macOS and Linux a process that has exited can linger in the process list until its
// parent collects it. It still answers a signal check, so look at its state too.
function zombie(pid) {
  try {
    if (process.platform === 'win32') return false;
    if (process.platform === 'linux') return fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8').split(') ').pop().startsWith('Z');
    return execFileSync('ps', ['-o', 'stat=', '-p', String(Number(pid))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 }).trim().startsWith('Z');
  } catch {
    return false;
  }
}

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return !zombie(pid);
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// When a process started, as an opaque string. Process numbers get reused, so a claim is
// only live if the process with that number is also the one that made the claim.
function pidStart(pid) {
  try {
    if (process.platform === 'win32') {
      return execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${Number(pid)}).StartTime.ToFileTimeUtc()`], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000,
      }).trim() || null;
    }
    if (process.platform === 'linux') return fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8').split(') ').pop().split(' ')[19] || null;
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(Number(pid))], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 }).trim() || null;
  } catch {
    return null;
  }
}

function liveForeign(claim, sid) {
  if (!claim || claim.session_id === sid) return false;
  if (claim.heartbeat) return Date.now() - claim.last_seen < HEARTBEAT_MINUTES * 60000;
  if (!pidAlive(claim.pid)) return false;
  if (!claim.pid_started) return true;
  const now = pidStart(claim.pid);
  return now === null || now === claim.pid_started;
}

// Open pull requests are the list of work already taken. Needs the GitHub CLI, signed in.
function fetchPrs(r) {
  try {
    const out = execFileSync('gh', ['pr', 'list', '--state', 'open', '--limit', '30', '--json', 'number,title,headRefName,isDraft,files'], {
      cwd: r.top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000,
    });
    const prs = JSON.parse(out);
    return Array.isArray(prs) ? prs : null;
  } catch {
    return null;
  }
}

function prLines(prs) {
  if (!prs) return ['Open pull requests could not be listed (GitHub CLI missing or signed out). Check GitHub for work in progress before choosing yours.'];
  if (!prs.length) return ['No open pull requests.'];
  const lines = ['Open pull requests (work already taken; do not start a task that changes the same files without telling the owner):'];
  for (const pr of prs) {
    const files = (pr.files || []).map((f) => f.path);
    const shown = files.slice(0, 6).join(', ') + (files.length > 6 ? `, +${files.length - 6} more` : '');
    lines.push(`  #${pr.number}${pr.isDraft ? ' (draft)' : ''} ${pr.title} [${pr.headRefName}]${shown ? ' files: ' + shown : ''}`);
  }
  return lines;
}

// Real conflicts, not only shared file names: try a merge in memory (nothing on disk changes)
// between this branch and every other branch in progress, which means the branches checked
// out in this repo's other worktrees and the fetched branches of open pull requests.
// Only committed work is compared.
function conflicts(r, prs) {
  if (!r.branch || r.branch === r.def) return [];
  const others = new Map();
  const trees = git(['worktree', 'list', '--porcelain'], r.top) || '';
  for (const m of trees.matchAll(/^branch refs\/heads\/(.+)$/gm)) {
    if (m[1] !== r.branch && m[1] !== r.def) others.set('refs/heads/' + m[1], `branch ${m[1]} (another folder on this computer)`);
  }
  for (const pr of prs || []) {
    if (pr.headRefName === r.branch || pr.headRefName === r.def) continue;
    const ref = 'refs/remotes/origin/' + pr.headRefName;
    if (others.has('refs/heads/' + pr.headRefName)) others.set('refs/heads/' + pr.headRefName, `pull request #${pr.number} [${pr.headRefName}]`);
    else if (git(['rev-parse', '--verify', '--quiet', ref], r.top)) others.set(ref, `pull request #${pr.number} [${pr.headRefName}]`);
  }
  // Report only files this branch itself changed. A conflict in any other file is between the
  // other branch and the default branch (a stale branch, say), and is not this session's to fix.
  let mine = null;
  for (const base of ['refs/remotes/origin/' + r.def, 'refs/heads/' + r.def]) {
    if (!git(['rev-parse', '--verify', '--quiet', base], r.top)) continue;
    const out = git(['diff', '--name-only', `${base}...HEAD`], r.top);
    if (out !== null) mine = new Set(out.split('\n').filter(Boolean));
    break;
  }
  const found = [];
  for (const [ref, label] of [...others].slice(0, 20)) {
    try {
      execFileSync('git', ['merge-tree', '--write-tree', '--name-only', 'HEAD', ref], { cwd: r.top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
    } catch (e) {
      if (e.status !== 1 || !e.stdout) continue; // 1 means conflicts. Anything else: can't tell, say nothing.
      const files = e.stdout.split('\n\n')[0].split('\n').slice(1).filter((f) => f && (!mine || mine.has(f)));
      if (files.length) found.push({ label, files });
    }
  }
  return found;
}

function conflictLines(found) {
  if (!found.length) return [];
  const lines = ['CONFLICT: your committed work cannot be merged cleanly with work in progress elsewhere:'];
  for (const c of found) lines.push(`  ${c.label}: ${c.files.slice(0, 8).join(', ')}${c.files.length > 8 ? `, +${c.files.length - 8} more` : ''}`);
  lines.push('Tell the owner now. Do not edit the other branch. Whichever merges second resolves the conflict on its own branch by merging the default branch into it.');
  return lines;
}

// Take or refresh this session's claim. A new claim records which files were already
// changed, so the session is never asked to commit work that isn't its own.
function touch(r, sid, claim) {
  if (!sid) return;
  if (claim && claim.session_id === sid) {
    claim.last_seen = Date.now();
    if (!HEARTBEAT && claim.pid !== OWNER_PID) {
      claim.pid = OWNER_PID;
      claim.pid_started = pidStart(OWNER_PID);
    }
    claim.branch = r.branch;
    writeClaim(r, claim);
  } else {
    writeClaim(r, {
      session_id: sid, agent: AGENT, heartbeat: HEARTBEAT, pid: HEARTBEAT ? null : OWNER_PID, pid_started: HEARTBEAT ? null : pidStart(OWNER_PID),
      started: Date.now(), last_seen: Date.now(), branch: r.branch, baseline: changes(r).map((c) => c.file),
    });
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
  const who = `${git(['config', 'user.name'], r.top) || '(no name set)'} <${git(['config', 'user.email'], r.top) || 'no email set'}>`;
  lines.push(`Commits made here will be recorded as ${who}. If that is wrong for this repo, tell the owner before committing.`);
  const prs = fetchPrs(r);
  lines.push(...prLines(prs));
  lines.push(...conflictLines(conflicts(r, prs)));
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
  if (mode === 'status' || mode === 'release' || mode === 'pre-commit' || mode === 'conflicts') {
    const r = repo(process.cwd());
    if (!r) return;
    if (mode === 'status') console.log(report(r, null).text);
    if (mode === 'conflicts') {
      const found = conflicts(r, fetchPrs(r));
      console.log(found.length ? conflictLines(found).join('\n') : '[agent-guard] No conflicts with other branches in progress (committed work only).');
    }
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
    let editFile = null;
    if (EDIT_TOOLS.has(tool) || PATCH_TOOLS.has(tool)) {
      const fromPatch = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(ti.command || '');
      const file = ti.file_path || ti.notebook_path || (fromPatch && fromPatch[1].trim());
      if (!file) return;
      editFile = path.resolve(input.cwd || process.cwd(), file);
      dir = path.dirname(editFile);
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
        const ignored = git(['check-ignore', '-q', editFile], r.top) !== null;
        if (!ignored) block(`Blocked: ${r.top} is on the default branch (${r.def}), which must stay clean.\n` + worktreeHelp(r));
      }
    }
    if (gitVerb && DISCARDS_ALL.test(ti.command || '')) {
      const mine = claim && claim.session_id === sid;
      const notMine = changes(r).filter((c) => !mine || (claim.baseline || []).includes(c.file));
      if (notMine.length) {
        block(
          `Blocked: this command would discard or move uncommitted changes in ${r.top} that are not yours (${notMine.slice(0, 5).map((c) => c.file).join(', ')}${notMine.length > 5 ? ', ...' : ''}). ` +
            `Undo only your own files by path (git restore <file>), and tell the owner about the others.`,
        );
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
    if (!tracked.length) {
      // Work is committed. Once per new commit, check it still merges with everyone else's.
      const head = git(['rev-parse', 'HEAD'], r.top);
      if (head && claim.conflict_checked !== head) {
        const fresh = readClaim(r) || claim;
        fresh.conflict_checked = head;
        writeClaim(r, fresh);
        const found = conflicts(r, fetchPrs(r));
        if (found.length) block(conflictLines(found).join('\n'));
      }
      return;
    }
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
