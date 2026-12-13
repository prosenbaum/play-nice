#!/usr/bin/env node
// agent-guard v3. Keeps agents that share this repo out of each other's way.
// Rules and reasons: docs/working-together.md. Installed by the play-nice skill.
//
// Called by Claude Code hooks (.claude/settings.json), Codex hooks (.codex/hooks.json, with
// --agent codex), .githooks/pre-commit, and by hand:
//   node .claude/hooks/agent-guard.mjs status    who is working in this folder, and its state
//   node .claude/hooks/agent-guard.mjs conflicts branches whose committed work conflicts with yours
//   node .claude/hooks/agent-guard.mjs release   clear this folder's claim (only when the owner
//                                                confirms the other session is finished)
//
// Each worktree owns one claim. Mutations are serialized by an exclusive lock.
// Codex releases on SessionEnd. Claude can also recover a dead process.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const PATCH_TOOLS = new Set(['apply_patch']); // Codex file edits: the patch text names the files
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'exec_command']);
const GIT_CHANGING =
  /\bgit\s+(?:-C\s+("[^"]+"|'[^']+'|\S+)\s+)?(commit|add|stash|checkout|switch|reset|clean|merge|rebase|pull|restore|rm|mv|cherry-pick|revert|am|apply|bisect|sparse-checkout)\b/;

// Commands that throw away uncommitted work across the whole folder.
const DISCARDS_ALL =
  /\bgit\s+(?:-C\s+\S+\s+)?(reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+(?:--\s+)?\.(?:\s|$)|restore\s+(?:--\S+\s+)*\.(?:\s|$)|stash\b)/;

const FORCE_PUSH = /\bgit\s+(?:-C\s+(?:"[^"]+"|'[^']+'|\S+)\s+)?push\b[^|;&]*\s(--force\b|--force-with-lease\b|-f\b)/;

// The process that owns a claim is the Claude Code session that ran this hook (our parent).
// AGENT_GUARD_PID overrides it for tests.
const OWNER_PID = Number(process.env.AGENT_GUARD_PID) || process.ppid;

const AGENT = process.argv.includes('--agent') ? process.argv[process.argv.indexOf('--agent') + 1] : 'claude';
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
  const [top, gitDir, commonPath] = (git(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'], d) || '').split(/\r?\n/);
  if (!top || !gitDir) {
    // Outside any checkout is fine. A broken checkout or missing Git is not.
    for (let p = d; ; p = path.dirname(p)) {
      if (fs.existsSync(path.join(p, '.git'))) throw Error('Cannot inspect checkout at ' + p);
      if (p === path.dirname(p)) return null;
    }
  }
  // Guard only this repo (any of its worktrees), never another repo a session happens to edit.
  const common = commonPath && norm(path.resolve(d, commonPath));
  const home = commonDir(scriptDir);
  if (!common || !home) throw Error('Cannot resolve Git common directory');
  if (common !== home) return null;
  let def = git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], d);
  def = def ? def.replace(/^origin\//, '') : null;
  if (!def) def = ['refs/remotes/origin/main', 'refs/heads/main'].some((ref) => git(['rev-parse', '--verify', '--quiet', ref], d)) ? 'main' : 'master';
  const branch = git(['branch', '--show-current'], d);
  if (branch === null) throw Error('Cannot determine branch');
  return {
    primary: norm(gitDir) === common,
    top,
    def,
    branch,
    claimFile: path.join(gitDir, 'agent-guard-claim.json'),
  };
}

function changes(r) {
  const out = git(['status', '--porcelain'], r.top);
  if (out === null) throw Error('Cannot inspect pending changes');
  if (!out) return [];
  return out.split('\n').filter(Boolean).map((l) => ({ code: l.slice(0, 2), file: l.slice(3) }));
}

// A recycled PID is not the original owner. Only pay the process lookup
// cost for old markers. If the OS cannot confirm reuse, leave the lock alone.
function abandoned(marker, pid) {
  if (!pidAlive(pid)) return true;
  const created = fs.statSync(marker).mtimeMs;
  if (Date.now() - created < 1000) return false;
  try {
    const started = process.platform === 'win32'
      ? Number(pidStart(pid)) / 10000 - 11644473600000
      : Date.parse(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
          encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
        }).trim());
    return started > created + 1000;
  } catch {
    return false;
  }
}

// Publish an already populated directory. A contender can only remove the
// unique marker it observed, never a successor's. Nonempty dirs resist rmdir.
function locked(r, action) {
  const lock = r.claimFile + '.lock';
  const staging = fs.mkdtempSync(lock + '-');
  const marker = process.pid + '-' + path.basename(staging).slice(-6);
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 2000;
  let held = false;
  try {
    fs.writeFileSync(path.join(staging, marker), '');
    while (!held) {
      try {
        fs.renameSync(staging, lock);
        held = true;
      } catch (e) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
        try {
          const entries = fs.readdirSync(lock);
          const owner = /^(\d+)-[a-zA-Z0-9]{6}$/.exec(entries[0]);
          if (entries.length === 1 && owner && abandoned(path.join(lock, entries[0]), Number(owner[1]))) {
            fs.unlinkSync(path.join(lock, entries[0]));
          }
          // Also recover empty locks left by older versions.
          if (!fs.readdirSync(lock).length) fs.rmdirSync(lock);
        } catch (err) {
          if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM'].includes(err.code)) throw err;
        }
        if (Date.now() >= deadline) throw Error('Claim still busy. Retry or run doctor: ' + lock);
        Atomics.wait(pause, 0, 0, 20 + Math.random() * 30);
      }
    }
    return action();
  } finally {
    const dir = held ? lock : staging;
    fs.rmSync(path.join(dir, marker), { force: true });
    try { fs.rmdirSync(dir); } catch (e) {
      // A waiting process can remove the empty directory or already own it.
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(e.code)) throw e;
    }
  }
}

function readClaim(r) {
  try {
    const claim = JSON.parse(fs.readFileSync(r.claimFile, 'utf8'));
    if (!claim?.session_id || !Array.isArray(claim.baseline)) throw Error('Invalid claim');
    return claim;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw Error('Unreadable claim. Confirm ownership before release: ' + r.claimFile);
  }
}

function writeClaim(r, claim) {
  const tmp = r.claimFile + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(claim, null, 1));
  fs.renameSync(tmp, r.claimFile);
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
  if (claim.agent === 'codex' || claim.heartbeat) {
    // Preserve long pauses without letting a missed SessionEnd lock out work forever.
    return !Number.isFinite(claim.last_seen) || Date.now() - claim.last_seen < 24 * 60 * 60 * 1000;
  }
  if (!pidAlive(claim.pid)) return false;
  if (!claim.pid_started) return true;
  const now = pidStart(claim.pid);
  return now === null || now === claim.pid_started;
}

// Open pull requests are the list of work already taken. Needs the GitHub CLI, signed in.
function fetchPrs(r) {
  if (process.env.AGENT_GUARD_OFFLINE === '1' || process.argv.includes('--offline')) return null;
  try {
    const out = execFileSync('gh', ['pr', 'list', '--state', 'open', '--limit', '101', '--json', 'number,title,headRefName,isDraft,files,headRefOid,isCrossRepository'], {
      cwd: r.top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000,
    });
    const prs = JSON.parse(out);
    return Array.isArray(prs) ? prs : null;
  } catch {
    return null;
  }
}

function prLines(prs) {
  if (!prs) return ['Open pull requests could not be listed (offline, GitHub CLI unavailable or signed out). Check GitHub for work in progress before choosing yours.'];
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
  const warnings = [];
  if (!prs) warnings.push('PR list unavailable');
  if (prs?.length >= 101) warnings.push('PR list limited to 101 entries');
  if (!r.branch || r.branch === r.def) return { found: [], warnings: ['No task branch to compare'] };
  const others = new Map();
  const trees = git(['worktree', 'list', '--porcelain'], r.top);
  if (!trees) warnings.push('Worktree list unavailable');
  for (const m of (trees || '').matchAll(/^branch refs\/heads\/(.+)$/gm)) {
    if (m[1] !== r.branch && m[1] !== r.def) others.set('refs/heads/' + m[1], `branch ${m[1]} (another folder on this computer)`);
  }
  // Prefer the exact PR tip. Only fall back to origin for same-repository PRs.
  const head = git(['rev-parse', 'HEAD'], r.top);
  const refs = git(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads', 'refs/remotes'], r.top);
  const fetched = new Map((refs || '').split('\n').map(line => line.split(' ')));
  const names = new Set((refs || '').split('\n').map(line => line.split(' ')[1]));
  if (refs === null) warnings.push('Local refs unavailable');
  for (const pr of prs || []) {
    if (pr.headRefOid === head) continue;
    let ref = fetched.get(pr.headRefOid);
    const remote = 'refs/remotes/origin/' + pr.headRefName;
    if (!ref && pr.isCrossRepository === false && names.has(remote)) {
      ref = remote;
      warnings.push('Comparing cached ' + remote + ' for PR #' + pr.number + ', possibly behind');
    }
    if (!ref) warnings.push('Fetch PR #' + pr.number + ' before comparing');
    else others.set(ref, 'pull request #' + pr.number + ' [' + pr.headRefName + ']');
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
  if (!mine) warnings.push('Could not determine files changed from ' + r.def);
  const found = [];
  const deadline = Date.now() + 12000;
  for (const [ref, label] of others) {
    if (Date.now() >= deadline) { warnings.push('Comparison time limit reached'); break; }
    try {
      execFileSync('git', ['merge-tree', '--write-tree', '--name-only', 'HEAD', ref], { cwd: r.top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: Math.max(1, deadline - Date.now()) });
    } catch (e) {
      if (e.status !== 1 || !e.stdout) { warnings.push('Could not compare ' + label); continue; }
      const files = e.stdout.split('\n\n')[0].split('\n').slice(1).filter((f) => f && (!mine || mine.has(f)));
      if (files.length) found.push({ label, files });
    }
  }
  return { found, warnings };
}

function conflictLines({ found, warnings }) {
  const notes = warnings.map(w => 'INCOMPLETE: ' + w);
  if (!found.length) return notes;
  const lines = ['CONFLICT: your committed work cannot be merged cleanly with work in progress elsewhere:'];
  for (const c of found) lines.push(`  ${c.label}: ${c.files.slice(0, 8).join(', ')}${c.files.length > 8 ? `, +${c.files.length - 8} more` : ''}`);
  lines.push('Tell the owner now. Do not edit the other branch. Whichever merges second resolves the conflict on its own branch by merging the default branch into it.');
  return lines.concat(notes);
}

// Take or refresh this session's claim. A new claim records which files were already
// changed, so the session is never asked to commit work that isn't its own.
function touch(r, sid, claim) {
  if (!sid) throw Error('Missing session ID');
  if (claim && claim.session_id === sid) {
    claim.last_seen = Date.now();
    if (AGENT !== 'codex' && claim.pid !== OWNER_PID) {
      claim.pid = OWNER_PID;
      claim.pid_started = pidStart(OWNER_PID);
    }
    claim.branch = r.branch;
    writeClaim(r, claim);
  } else {
    writeClaim(r, {
      session_id: sid, agent: AGENT, pid: AGENT === 'codex' ? null : OWNER_PID, pid_started: AGENT === 'codex' ? null : pidStart(OWNER_PID),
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
  if (protectedFolder(r)) {
    lines.push(`Read-only: main checkout or default branch.`);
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

function policy(r, key, fallback = 'false') {
  return git(['config', '--local', '--bool', '--default', fallback, 'playnice.' + key], r.top) === 'true';
}

function standalone(r) {
  if (!r.primary || !policy(r, 'allowStandalone', 'true')) return false;
  const trees = git(['worktree', 'list', '--porcelain'], r.top);
  return trees?.match(/^worktree /gm)?.length === 1;
}

function protectedFolder(r) {
  return r.branch === r.def || (r.primary && (!r.branch || !standalone(r)));
}

function claimTarget(dir, sid, command = '', file = null) {
  const r = repo(dir);
  if (!r) return;
  // A clean, dedicated clone can start its own branch. Claim the folder
  // before the switch so two sessions cannot both start work here.
  const create = /^git[ \t]+(?:switch[ \t]+-c|checkout[ \t]+-b)[ \t]+([a-zA-Z0-9_][a-zA-Z0-9_./-]*)$/.exec(command.trim());
  const starting = create && create[1] !== r.def && r.branch === r.def && standalone(r) && !changes(r).length;
  if (!starting && protectedFolder(r)) {
    if (file && policy(r, 'allowIgnored') && git(['check-ignore', '-q', '--', file], r.top) !== null) return;
    const update = command.trim().split(/\s+/).join(' ');
    if (r.primary && r.branch === r.def &&
        (update === 'git pull --ff-only' || update === 'git pull --ff-only origin ' + r.def) &&
        policy(r, 'allowFastForward') && !changes(r).length) return;
    block('Blocked: the main checkout and default branch are read-only.\n' + worktreeHelp(r));
  }
  locked(r, () => {
    const claim = readClaim(r);
    if (liveForeign(claim, sid)) block('Blocked: another session owns ' + r.top + '.\n' + worktreeHelp(r));
    if (DISCARDS_ALL.test(command.replace(GLOBAL_OPTIONS, 'git '))) {
      const mine = claim?.session_id === sid;
      if (changes(r).some(c => !mine || claim.baseline.includes(c.file))) {
        block('Blocked: this command risks discarding changes that are not yours.');
      }
    }
    touch(r, sid, claim);
  });
}

// Recognize common direct writes. This is not a shell interpreter or a sandbox.
const WRITE_CMD = /^\s*(?:rm|mv|cp|touch|mkdir|tee|truncate|del|move|copy|ren|set-content|add-content|clear-content|remove-item|move-item|copy-item|rename-item|new-item|out-file|sc|ac|ni|ri|sed\s+-i)\s+(.+)/i;
const unquote = word => word.replace(/^["']|["']$/g, '');
const GLOBAL_OPTIONS = /\bgit\s+(?:(?:(?:-C\s+|--work-tree(?:=|\s+))(?:"[^"]+"|'[^']+'|\S+)|--no-pager|--paginate|-p|--literal-pathspecs|-c\s+(?:"[^"]+"|'[^']+'|\S+))\s+)+/g;

// A script's input is data to the outer shell. Keep its command line (which
// can redirect output), subsequent commands and shell interpreter bodies.
function shellLines(command) {
  if (!command.includes('<<')) return command;
  const lines = command.split(/\r?\n/);
  const result = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    result.push(line);
    if (/(?:^|[\s/|;&])(?:ba|da|z|k)?sh\b/.test(line)) continue;
    const tokens = /"(?:\\.|[^"\\])*"|'[^']*'|(?<!<)<<(-?)[ \t]*(['"]?)([\w.-]+)\2(?=\s|$|[;|&<>])/g;
    for (const [, strip, , delimiter] of line.matchAll(tokens)) {
      if (!delimiter) continue;
      let end = i + 1;
      while (end < lines.length && (strip ? lines[end].replace(/^\t+/, '') : lines[end]) !== delimiter) end++;
      if (end === lines.length) break;
      i = end;
    }
  }
  return result.join('\n');
}

// Normalize interleaved Git global options while preserving the target
// directory. Repeated -C arguments resolve relative to the preceding one.
function gitCommand(part, base, expand) {
  const words = part.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [];
  if (words[0] !== 'git') return { part, base };
  let workTree;
  let i = 1;
  while (i < words.length) {
    const opt = words[i];
    if (opt === '-C' && words[i + 1]) base = path.resolve(base, expand(words[++i]));
    else if (opt === '-c' && words[i + 1]) i++;
    else if (opt === '--work-tree' && words[i + 1]) workTree = expand(words[++i]);
    else if (opt.startsWith('--work-tree=')) workTree = expand(opt.slice(12));
    else if (!['--no-pager', '--paginate', '-p', '--literal-pathspecs'].includes(opt)) break;
    i++;
  }
  return { part: 'git ' + words.slice(i).join(' '), base: workTree ? path.resolve(base, workTree) : base };
}

function shellTargets(base, command, vars = new Map()) {
  if (typeof command !== 'string' || !command.trim()) block('Missing command');
  const expand = word => unquote(word).replace(/\$(?:env:)?\{?(\w+)\}?/gi, (raw, key) =>
    vars.get(key) ?? process.env[key] ?? raw);
  const targets = new Set();
  // Keep separators and arrows in quoted arguments out of operator detection.
  const parts = shellLines(command).match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\n;&|"'])+/g) || [];
  for (const raw of parts) {
    const { part, base: gitBase } = gitCommand(raw.trim().replace(/^\(\s*|\s*\)$/g, ''), base, expand);
    const assign = /^\$?(\w+)\s*=\s*(.+)$/.exec(part);
    if (assign) vars.set(assign[1], expand(assign[2]));
    const nested = /^(?:bash|sh|zsh|pwsh|powershell)\s+-(?:c|command)\s+(['"])(.*)\1$/i.exec(part);
    if (nested) {
      for (const dir of shellTargets(base, nested[2], new Map(vars))) targets.add(dir);
      continue;
    }
    if (FORCE_PUSH.test(part) || /\bgit\s+push\b.*\s\+\S/.test(part)) block('Blocked: no force-push.');
    const cd = /^(?:cd|chdir|set-location|pushd)\s+(?:-LiteralPath\s+|-Path\s+)?(.+)$/i.exec(part);
    if (cd) base = path.resolve(base, expand(cd[1]));
    const gitCmd = GIT_CHANGING.exec(part);
    if (gitCmd) targets.add(gitCmd[1] ? path.resolve(gitBase, expand(gitCmd[1])) : gitBase);
    if (/^find\s+.*\s-delete\b/.test(part)) targets.add(path.resolve(base, expand(part.split(/\s+/)[1])));
    const writes = WRITE_CMD.exec(part);
    const paths = [];
    for (const m of part.matchAll(/"(?:\\.|[^"\\])*"|'[^']*'|>>?\s*("[^"]+"|'[^']+'|[^\s>&]+)/g)) {
      if (!m[1]) continue;
      const file = expand(m[1]);
      if (!/^(?:nul|\$null|\/dev\/null)$/i.test(file)) targets.add({ file: norm(path.resolve(base, file)) });
    }
    if (writes) {
      const args = writes[1].match(/"[^"]+"|'[^']+'|\S+/g) || [];
      const positional = args.filter(a => !a.startsWith('-'));
      if (/^(cp|copy|copy-item)\s/i.test(part)) paths.push(...positional.slice(-1));
      else paths.push(...positional);
    }
    for (const arg of paths) {
      const file = expand(arg);
      if (/^(?:nul|\$null|\/dev\/null)$/i.test(file)) continue;
      const target = norm(path.resolve(base, file));
      targets.add(fs.existsSync(target) && fs.statSync(target).isDirectory() ? target : path.dirname(target));
    }
  }
  return targets;
}

function preTool(input, sid) {
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  const base = path.resolve(input.cwd || process.cwd(), ti.workdir || ti.cwd || '.');
  if (!tool) block('Missing tool name');
  if (SHELL_TOOLS.has(tool)) {
    const command = ti.command || ti.cmd;
    for (const target of shellTargets(base, command)) {
      if (typeof target === 'string') claimTarget(target, sid, command);
      else claimTarget(path.dirname(target.file), sid, command, target.file);
    }
    return;
  }
  if (!EDIT_TOOLS.has(tool) && !PATCH_TOOLS.has(tool)) return;
  const files = [];
  if (ti.file_path || ti.notebook_path) files.push(ti.file_path || ti.notebook_path);
  for (const m of (ti.command || ti.patch || '').matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)) {
    files.push(m[1].trim());
  }
  if (!files.length) block('Missing edit target');
  for (const file of new Set(files.map(file => norm(path.resolve(base, file))))) {
    claimTarget(path.dirname(file), sid, '', file);
  }
}

function doctor(r) {
  const check = (ok, msg) => {
    console.log((ok ? 'OK ' : 'FAIL ') + msg);
    if (!ok) process.exitCode = 1;
  };
  const version = git(['--version'], r.top);
  const [, major, minor] = version.match(/(\d+)\.(\d+)/) || [];
  check(+major > 2 || (+major === 2 && +minor >= 38), version + ' (merge-tree requires Git 2.38+)');
  check(+process.versions.node.split('.')[0] >= 18, 'Node ' + process.version + ' (18+)');
  console.log('Checkout: ' + r.top + ' (' + (protectedFolder(r) ? 'read-only' : 'task') + ')');
  check(!!git(['rev-parse', '--verify', 'HEAD'], r.top), 'Git repository with a commit');
  for (const file of ['AGENTS.md', 'docs/README.md', 'docs/working-together.md', '.claude/hooks/agent-guard.mjs']) {
    check(fs.existsSync(path.join(r.top, file)), file);
  }
  for (const file of ['.claude/settings.json', '.codex/hooks.json']) {
    let hooks;
    try { hooks = JSON.parse(fs.readFileSync(path.join(r.top, file), 'utf8')).hooks; } catch {}
    for (const [event, action] of Object.entries({SessionStart:'session-start', PreToolUse:'pre-tool', Stop:'stop', SessionEnd:'session-end'})) {
      check(hooks?.[event]?.some(g => g.hooks?.some(h => {
        const cmd = [h.command, ...(h.args || [])].join(' ');
        return cmd.includes('agent-guard.mjs') && cmd.includes(action);
      })), file + ' ' + event);
    }
  }
  const hook = git(['rev-parse', '--git-path', 'hooks/pre-commit'], r.top);
  let enabled = false;
  if (hook) {
    try {
      const p = path.resolve(r.top, hook);
      fs.accessSync(p, fs.constants.X_OK);
      enabled = /agent-guard\.mjs.*pre-commit/.test(fs.readFileSync(p, 'utf8'));
    } catch {}
  }
  check(enabled, 'Active Git pre-commit calls agent-guard');
  check(!fs.existsSync(r.claimFile + '.lock'), 'No pending claim lock at ' + r.claimFile + '.lock');
  console.log('Claim: ' + (readClaim(r)?.agent || 'none'));
  try {
    execFileSync('gh', ['--version'], { stdio: 'ignore' });
    console.log('OK GitHub CLI installed');
  } catch { console.log('WARN GitHub CLI missing. PR checks unavailable.'); }
  console.log('Offline checks only. A pass does not verify hook trust, GitHub CLI availability or sign-in.');
}

function block(msg) {
  throw Error(msg);
}

function main() {
  if (mode === 'doctor' || mode === 'status' || mode === 'release' || mode === 'pre-commit' || mode === 'conflicts') {
    const r = repo(process.cwd());
    if (!r) block('Run inside the installed repository');
    if (mode === 'doctor') doctor(r);
    if (mode === 'status') console.log(report(r, null).text);
    if (mode === 'conflicts') {
      const found = conflicts(r, fetchPrs(r));
      console.log(conflictLines(found).join('\n') || '[agent-guard] No conflicts in checked commits.');
      if (found.found.length || found.warnings.length) process.exitCode = 1;
    }
    if (mode === 'release') {
      locked(r, () => fs.rmSync(r.claimFile, { force: true }));
      console.log('[agent-guard] Claim cleared for ' + r.top);
    }
    if (mode === 'pre-commit' && protectedFolder(r) && process.env.AGENT_GUARD_ALLOW_DEFAULT !== '1') {
      process.stderr.write(
        `[agent-guard] Commit refused: main checkout and default branch are read-only. Commit on a task branch in your own worktree.\n` +
          worktreeHelp(r) +
          '\nThe owner can allow one commit with AGENT_GUARD_ALLOW_DEFAULT=1. Rules: docs/working-together.md\n',
      );
      process.exit(1);
    }
    return;
  }

  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const sid = input.session_id;
  if (typeof sid !== 'string' || !sid) block('Missing session ID');
  // SessionEnd has a short deadline. Resolve Git once and release every linked
  // worktree this session touched, including edits made from another cwd.
  if (mode === 'session-end') {
    const common = commonDir(scriptDir);
    if (!common) block('Cannot locate claims');
    const root = path.join(common, 'worktrees');
    const dirs = [common];
    if (fs.existsSync(root)) {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) dirs.push(path.join(root, entry.name));
      }
    }
    for (const dir of dirs) {
      const target = { claimFile: path.join(dir, 'agent-guard-claim.json') };
      if (readClaim(target)?.session_id !== sid) continue;
      locked(target, () => {
        if (readClaim(target)?.session_id === sid) fs.rmSync(target.claimFile, { force: true });
      });
    }
    return;
  }
  if (mode === 'pre-tool') return preTool(input, sid);
  const r = repo(input.cwd || process.cwd());
  if (!r) return;
  if (mode === 'session-start') {
    if (!protectedFolder(r)) locked(r, () => {
      const claim = readClaim(r);
      if (liveForeign(claim, sid)) block('STOP: another session owns ' + r.top + '. ' + worktreeHelp(r));
      touch(r, sid, claim);
    });
    console.log(report(r, sid).text);
    return;
  }
  if (mode === 'stop') {
    if (input.stop_hook_active) return;
    const claim = locked(r, () => {
      const current = readClaim(r);
      if (current?.session_id === sid) writeClaim(r, { ...current, last_seen: Date.now() });
      return current;
    });
    if (!claim || claim.session_id !== sid) return;
    const mine = changes(r).filter((c) => !(claim.baseline || []).includes(c.file));
    const tracked = mine.filter((c) => c.code !== '??');
    if (!tracked.length) {
      // Work is committed. Once per new commit, check it still merges with everyone else's.
      const head = git(['rev-parse', 'HEAD'], r.top);
      if (head && claim.conflict_checked !== head) {
        locked(r, () => {
          const fresh = readClaim(r);
          if (fresh?.session_id === sid) writeClaim(r, { ...fresh, conflict_checked: head });
        });
        const found = conflicts(r, fetchPrs(r));
        if (found.found.length) block(conflictLines(found).join('\n'));
        if (found.warnings.length) console.error(conflictLines(found).join('\n'));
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

  block('Unknown mode: ' + mode);
}

try {
  main();
} catch (e) {
  process.stderr.write('[agent-guard] ' + e.message + '\n');
  process.exitCode = mode === 'pre-commit' ? 1 : 2;
}
