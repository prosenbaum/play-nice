// Tests for skills/play-nice/kit/agent-guard.mjs. Run with: node --test tests/
// Each test builds a throwaway git repo under the system temp folder, with two worktrees,
// and plays the part of agent sessions by piping hook input to the guard.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'play-nice', 'kit');
const GUARD = path.join('.claude', 'hooks', 'agent-guard.mjs');

let root, main, wa, wb, procA, procB;

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

// Run the guard as a hook. `pid` stands in for the session's process.
function guard(cwd, mode, input, { pid, agent } = {}) {
  const args = [GUARD, mode];
  if (agent) args.push('--agent', agent);
  const env = { ...process.env };
  if (pid) env.AGENT_GUARD_PID = String(pid);
  const r = spawnSync('node', args, { cwd, input: input ? JSON.stringify(input) : '', encoding: 'utf8', env });
  return { code: r.status, out: r.stdout + r.stderr };
}

const edit = (sid, cwd, file) => ({ session_id: sid, cwd, tool_name: 'Edit', tool_input: { file_path: path.join(cwd, file) } });
const bash = (sid, cwd, command) => ({ session_id: sid, cwd, tool_name: 'Bash', tool_input: { command } });
const sess = (sid, cwd) => ({ session_id: sid, cwd });
const claimFile = (name) => path.join(main, '.git', 'worktrees', name, 'agent-guard-claim.json');

function standIn() {
  return spawn('node', ['-e', 'setTimeout(()=>{},300000)'], { stdio: 'ignore' });
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'play-nice-test-'));
  main = path.join(root, 'repo');
  fs.mkdirSync(path.join(main, '.claude', 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(main, '.githooks'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main', 'repo');
  git(main, 'config', 'user.email', 't@example.com');
  git(main, 'config', 'user.name', 'tester');
  git(main, 'config', 'core.autocrlf', 'false');
  fs.copyFileSync(path.join(KIT, 'agent-guard.mjs'), path.join(main, GUARD));
  fs.copyFileSync(path.join(KIT, 'pre-commit'), path.join(main, '.githooks', 'pre-commit'));
  fs.writeFileSync(path.join(main, 'a.txt'), 'line1\nline2\nline3\n');
  fs.writeFileSync(path.join(main, 'b.txt'), 'keep\n');
  fs.chmodSync(path.join(main, '.githooks', 'pre-commit'), 0o755);
  git(main, 'add', '.');
  git(main, 'update-index', '--chmod=+x', '.githooks/pre-commit');
  git(main, 'commit', '-q', '-m', 'init');
  git(main, 'config', 'core.hooksPath', '.githooks');
  wa = path.join(root, 'wa');
  wb = path.join(root, 'wb');
  git(main, 'worktree', 'add', '-q', wa, '-b', 'task-a');
  git(main, 'worktree', 'add', '-q', wb, '-b', 'task-b');
  procA = standIn();
  procB = standIn();
});

after(() => {
  procA.kill();
  procB.kill();
});

test('default branch: edits and commits are blocked, ignored files and new branches are not', () => {
  assert.equal(guard(main, 'pre-tool', edit('M', main, 'a.txt'), { pid: procA.pid }).code, 2);
  assert.equal(guard(main, 'pre-tool', bash('M', main, 'git commit -m x'), { pid: procA.pid }).code, 2);
  assert.equal(guard(main, 'pre-tool', bash('M', main, 'git checkout -b feat'), { pid: procA.pid }).code, 0);
  guard(main, 'release');
});

test('git pre-commit hook refuses a commit on the default branch', () => {
  const r = spawnSync('git', ['commit', '--allow-empty', '-m', 'x'], { cwd: main, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /agent-guard/);
});

test('session start reports identity and takes the folder', () => {
  const r = guard(wa, 'session-start', sess('A', wa), { pid: procA.pid });
  assert.equal(r.code, 0);
  assert.match(r.out, /Commits made here will be recorded as tester <t@example.com>/);
  const claim = JSON.parse(fs.readFileSync(claimFile('wa'), 'utf8'));
  assert.equal(claim.session_id, 'A');
  assert.equal(claim.heartbeat, false);
});

test('a second session is blocked in an occupied folder, however long the first has waited', () => {
  assert.equal(guard(wa, 'pre-tool', edit('A', wa, 'a.txt'), { pid: procA.pid }).code, 0);
  const claim = JSON.parse(fs.readFileSync(claimFile('wa'), 'utf8'));
  claim.last_seen = claim.started = Date.now() - 5 * 86400000; // five days idle
  fs.writeFileSync(claimFile('wa'), JSON.stringify(claim));
  assert.equal(guard(wa, 'pre-tool', edit('B', wa, 'a.txt'), { pid: procB.pid }).code, 2);
  assert.equal(guard(wa, 'pre-tool', bash('B', wa, 'git stash'), { pid: procB.pid }).code, 2);
  assert.equal(guard(wa, 'pre-tool', bash('B', wa, 'ls -la'), { pid: procB.pid }).code, 0);
});

test('a turn cannot end with the session\'s own tracked changes uncommitted', () => {
  fs.appendFileSync(path.join(wa, 'b.txt'), 'more\n');
  assert.equal(guard(wa, 'stop', sess('A', wa), { pid: procA.pid }).code, 2);
  assert.equal(guard(wa, 'stop', { ...sess('A', wa), stop_hook_active: true }, { pid: procA.pid }).code, 0);
  assert.equal(guard(wa, 'stop', sess('B', wa), { pid: procB.pid }).code, 0, 'another session is not asked to commit it');
  git(wa, 'checkout', '--', 'b.txt');
  assert.equal(guard(wa, 'stop', sess('A', wa), { pid: procA.pid }).code, 0);
});

test('force-push is blocked, plain push is not', () => {
  assert.equal(guard(wa, 'pre-tool', bash('A', wa, 'git push --force origin task-a'), { pid: procA.pid }).code, 2);
  assert.equal(guard(wa, 'pre-tool', bash('A', wa, 'git push --force-with-lease'), { pid: procA.pid }).code, 2);
  assert.equal(guard(wa, 'pre-tool', bash('A', wa, 'git push -u origin task-a'), { pid: procA.pid }).code, 0);
});

test('real conflicts with another folder\'s committed work are reported once per commit', () => {
  fs.writeFileSync(path.join(wa, 'a.txt'), 'line1\nline2 from A\nline3\n');
  git(wa, 'commit', '-q', '-am', 'A change');
  fs.writeFileSync(path.join(wb, 'a.txt'), 'line1\nline2 from B\nline3\n');
  git(wb, 'commit', '-q', '-am', 'B change');
  const first = guard(wa, 'stop', sess('A', wa), { pid: procA.pid });
  assert.equal(first.code, 2);
  assert.match(first.out, /CONFLICT/);
  assert.match(first.out, /task-b.*a\.txt/);
  assert.equal(guard(wa, 'stop', sess('A', wa), { pid: procA.pid }).code, 0, 'told once, then allowed to stop');
  assert.match(guard(wa, 'conflicts').out, /task-b/);
});

test('changes to different files are not reported as conflicts', () => {
  git(wb, 'reset', '-q', '--hard', 'main');
  fs.writeFileSync(path.join(wb, 'c.txt'), 'other\n');
  git(wb, 'add', 'c.txt');
  git(wb, 'commit', '-q', '-m', 'B different file');
  assert.match(guard(wa, 'conflicts').out, /No conflicts/);
});

test('a conflict between another branch and the default branch is not reported', () => {
  // main and task-b both change b.txt. task-a never touched it, so it is not task-a's conflict.
  const wm = path.join(root, 'wm');
  git(main, 'worktree', 'add', '-q', '--detach', wm, 'main');
  fs.writeFileSync(path.join(wm, 'b.txt'), 'changed on main\n');
  git(wm, 'commit', '-q', '-am', 'main change');
  git(main, 'update-ref', 'refs/heads/main', git(wm, 'rev-parse', 'HEAD'));
  git(main, 'worktree', 'remove', '--force', wm);
  fs.writeFileSync(path.join(wb, 'b.txt'), 'changed on B\n');
  git(wb, 'commit', '-q', '-am', 'B stale change');
  git(wa, 'merge', '-q', '--no-edit', 'main');
  assert.match(guard(wa, 'conflicts').out, /No conflicts/);
  git(wb, 'reset', '-q', '--hard', 'HEAD~1');
});

test('a crashed session frees its folder at once', async () => {
  const gone = new Promise((resolve) => procA.once('exit', resolve));
  procA.kill('SIGKILL');
  await gone;
  assert.equal(guard(wa, 'pre-tool', edit('C', wa, 'a.txt'), { pid: procB.pid }).code, 0);
});

test('commands that discard everything are blocked while changes that are not yours exist', () => {
  guard(wa, 'release');
  fs.appendFileSync(path.join(wa, 'b.txt'), 'stray, made by someone else\n');
  guard(wa, 'session-start', sess('D', wa), { pid: procB.pid });
  assert.equal(guard(wa, 'pre-tool', bash('D', wa, 'git reset --hard HEAD'), { pid: procB.pid }).code, 2);
  assert.equal(guard(wa, 'pre-tool', bash('D', wa, 'git stash'), { pid: procB.pid }).code, 2);
  assert.equal(guard(wa, 'pre-tool', bash('D', wa, 'git checkout -- .'), { pid: procB.pid }).code, 2);
  assert.equal(guard(wa, 'pre-tool', bash('D', wa, 'git restore a.txt'), { pid: procB.pid }).code, 0, 'undoing one of your own files by path is fine');
  assert.equal(guard(wa, 'stop', sess('D', wa), { pid: procB.pid }).code, 0, 'not asked to commit the stray change');
  git(wa, 'checkout', '--', 'b.txt');
  guard(wa, 'session-end', sess('D', wa), { pid: procB.pid });
  assert.equal(fs.existsSync(claimFile('wa')), false, 'session end clears the claim');
});

test('a reused process number is not mistaken for the session that made the claim', () => {
  fs.writeFileSync(claimFile('wa'), JSON.stringify({ session_id: 'OLD', pid: procB.pid, pid_started: 'not-the-real-start-time', last_seen: Date.now(), branch: 'task-a', baseline: [] }));
  assert.equal(guard(wa, 'pre-tool', edit('E', wa, 'a.txt'), { pid: procB.pid }).code, 0);
  guard(wa, 'release');
});

test('Codex: patches are checked, and its claim holds the folder by heartbeat', () => {
  const patch = '*** Begin Patch\n*** Update File: a.txt\n@@\n-line1\n+x\n*** End Patch';
  const codex = (cwd, command, tool = 'apply_patch') => ({ session_id: 'X', cwd, tool_name: tool, tool_input: { command } });
  assert.equal(guard(main, 'pre-tool', codex(main, patch), { agent: 'codex' }).code, 2, 'patch on the default branch');
  assert.equal(guard(main, 'pre-tool', codex(main, 'git commit -m x', 'Bash'), { agent: 'codex' }).code, 2);
  assert.equal(guard(wa, 'pre-tool', codex(wa, patch), { agent: 'codex' }).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(claimFile('wa'), 'utf8')).heartbeat, true);
  assert.equal(guard(wa, 'pre-tool', edit('F', wa, 'a.txt'), { pid: procB.pid }).code, 2, 'a Claude session is kept out');
  guard(wa, 'session-end', sess('X', wa), { agent: 'codex' });
  assert.equal(guard(wa, 'pre-tool', edit('F', wa, 'a.txt'), { pid: procB.pid }).code, 0);
  guard(wa, 'release');
});

test('edits in a different repo are never blocked, and bad input fails open', () => {
  const other = path.join(root, 'other');
  git(root, 'init', '-q', '-b', 'main', 'other');
  assert.equal(guard(main, 'pre-tool', edit('G', other, 'z.txt'), { pid: procB.pid }).code, 0);
  const r = spawnSync('node', [GUARD, 'pre-tool'], { cwd: main, input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
});
