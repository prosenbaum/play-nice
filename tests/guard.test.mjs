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

// A hook or parent Git operation must never redirect fixture commands into a live repo.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('GIT_')) delete process.env[key];
}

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
  const env = { ...process.env, AGENT_GUARD_OFFLINE: '1', TMP: root };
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

test('default branch: edits and commits are blocked, branch switches are blocked too', () => {
  assert.equal(guard(main, 'pre-tool', edit('M', main, 'a.txt'), { pid: procA.pid }).code, 2);
  assert.equal(guard(main, 'pre-tool', bash('M', main, 'git commit -m x'), { pid: procA.pid }).code, 2);
  assert.equal(guard(main, 'pre-tool', bash('M', main, 'git checkout -b feat'), { pid: procA.pid }).code, 2);
  guard(main, 'release');
});

test('main exceptions are separate and only allow clean updates and ignored targets', () => {
  const pull = cmd => guard(main, 'pre-tool', bash('M', main, cmd)).code;
  fs.appendFileSync(path.join(main, '.git', 'info', 'exclude'), '\n.env\ndata/\n');
  assert.equal(pull('git pull --ff-only'), 2);
  assert.equal(guard(main, 'pre-tool', edit('M', main, '.env')).code, 2);
  git(main, 'config', 'playnice.allowFastForward', 'true');
  git(main, 'config', 'playnice.allowIgnored', 'true');
  assert.equal(pull('git pull --ff-only'), 0);
  assert.equal(pull('git pull --ff-only origin main'), 0);
  assert.equal(pull('git pull --ff-only origin other'), 2);
  assert.equal(pull('echo x > data/out.txt'), 0);
  assert.equal(pull('echo x > data/out.txt && echo x > a.txt'), 2);
  assert.equal(pull('git pull --ff-only && git add a.txt'), 2);
  assert.equal(pull('git pull'), 2);
  for (const name of ['.env', 'data/x.json']) assert.equal(guard(main, 'pre-tool', edit('M', main, name)).code, 0);
  const command = '*** Begin Patch\n*** Update File: .env\n*** Update File: a.txt\n*** End Patch';
  assert.equal(guard(main, 'pre-tool', { ...sess('M', main), tool_name: 'apply_patch', tool_input: { command } }).code, 2);
  fs.writeFileSync(path.join(main, 'dirty.txt'), 'pending');
  assert.equal(pull('git pull --ff-only'), 2);
  git(main, 'config', 'playnice.allowFastForward', 'false');
  git(main, 'config', 'playnice.allowIgnored', 'false');
});

test('standalone feature branches work by default until disabled or linked', () => {
  const clone = path.join(root, 'solo');
  git(root, 'clone', '-q', main, clone);
  git(clone, 'config', 'core.hooksPath', '.githooks');
  git(clone, 'config', 'user.name', 'tester');
  git(clone, 'config', 'user.email', 't@example.com');
  const run = (command, sid = 'solo') => guard(clone, 'pre-tool', bash(sid, clone, command), { agent: 'codex' }).code;
  assert.equal(run('git switch -c feature && git add a.txt'), 2);
  assert.equal(run('git switch -c feature'), 0);
  assert.equal(run('git checkout -b second', 'other'), 2);
  assert.equal(guard(clone, 'pre-commit').code, 1);
  git(clone, 'switch', '-qc', 'feature');
  git(clone, 'commit', '--allow-empty', '-qm', 'standalone feature');
  git(clone, 'config', 'playnice.allowStandalone', 'false');
  assert.equal(guard(clone, 'pre-commit').code, 1);
  assert.equal(guard(clone, 'pre-tool', edit('solo', clone, 'a.txt')).code, 2);
  git(clone, 'config', '--unset', 'playnice.allowStandalone');
  assert.equal(guard(clone, 'pre-commit').code, 0);
  assert.equal(guard(clone, 'pre-tool', edit('solo', clone, 'a.txt'), { agent: 'codex' }).code, 0);
  guard(clone, 'session-end', sess('solo', clone), { agent: 'codex' });
  assert.equal(fs.existsSync(path.join(clone, '.git', 'agent-guard-claim.json')), false);
  git(clone, 'config', 'playnice.allowStandalone', 'true');
  git(clone, 'worktree', 'add', '-q', '-b', 'task', path.join(root, 'linked'));
  assert.equal(guard(clone, 'pre-tool', edit('solo', clone, 'a.txt')).code, 2);
  assert.equal(guard(clone, 'pre-commit').code, 1);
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
  assert.equal(claim.agent, 'claude');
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
  const { out } = guard(wa, 'conflicts');
  assert.match(out, /INCOMPLETE: PR list unavailable/);
  assert.doesNotMatch(out, /CONFLICT:/);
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
  assert.doesNotMatch(guard(wa, 'conflicts').out, /CONFLICT:/);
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

test('Codex: patches are checked, and its claim holds the folder until released', () => {
  const patch = '*** Begin Patch\n*** Update File: a.txt\n@@\n-line1\n+x\n*** End Patch';
  const codex = (cwd, command, tool = 'apply_patch') => ({ session_id: 'X', cwd, tool_name: tool, tool_input: { command } });
  assert.equal(guard(main, 'pre-tool', codex(main, patch), { agent: 'codex' }).code, 2, 'patch on the default branch');
  assert.equal(guard(main, 'pre-tool', codex(main, 'git commit -m x', 'Bash'), { agent: 'codex' }).code, 2);
  assert.equal(guard(wa, 'pre-tool', codex(wa, patch), { agent: 'codex' }).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(claimFile('wa'), 'utf8')).agent, 'codex');
  assert.equal(guard(wa, 'pre-tool', edit('F', wa, 'a.txt'), { pid: procB.pid }).code, 2, 'a Claude session is kept out');
  guard(wa, 'session-end', sess('X', wa), { agent: 'codex' });
  assert.equal(guard(wa, 'pre-tool', edit('F', wa, 'a.txt'), { pid: procB.pid }).code, 0);
  guard(wa, 'release');
});

test('edits in a different repo are never blocked, and bad input fails closed', () => {
  const other = path.join(root, 'other');
  git(root, 'init', '-q', '-b', 'main', 'other');
  assert.equal(guard(main, 'pre-tool', edit('G', other, 'z.txt'), { pid: procB.pid }).code, 0);
  const r = spawnSync('node', [GUARD, 'pre-tool'], { cwd: main, input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('simultaneous claims grant exactly one writer', async () => {
  const attempt = id => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [GUARD, 'pre-tool', '--agent', 'codex'], { cwd: wa });
    p.on('error', reject);
    p.on('exit', resolve);
    p.stdin.end(JSON.stringify(edit(id, wa, 'a.txt')));
  });
  const results = await Promise.all(['A1','B1','C1','D1'].map(attempt));
  assert.deepEqual(results.sort(), [0, 2, 2, 2]);
  const claim = JSON.parse(fs.readFileSync(claimFile('wa')));
  const parallel = await Promise.all(Array.from({ length: 12 }, () => attempt(claim.session_id)));
  assert.deepEqual(parallel, Array(12).fill(0));
  claim.last_seen = Date.now() - 2 * 60 * 60 * 1000;
  fs.writeFileSync(claimFile('wa'), JSON.stringify(claim));
  assert.equal(guard(wa, 'pre-tool', edit('late', wa, 'b.txt')).code, 2);
  claim.last_seen = Date.now() - 30 * 86400000;
  fs.writeFileSync(claimFile('wa'), JSON.stringify(claim));
  assert.equal(guard(wa, 'pre-tool', edit('late', wa, 'b.txt'), { agent: 'codex' }).code, 0);
  guard(wa, 'release');
});

test('all patch paths and moves are checked', () => {
  for (const op of ['Update File', 'Delete File', 'Add File', 'Move to']) {
    const command = '*** Begin Patch\n*** Update File: a.txt\n*** ' + op + ': ../repo/b.txt\n*** End Patch';
    const input = { ...sess('P', wa), tool_name: 'apply_patch', tool_input: { command } };
    assert.equal(guard(wa, 'pre-tool', input, { agent: 'codex' }).code, 2, op);
  }
  guard(wa, 'release');
});

test('main checkout stays read-only on a task branch, including shell writes', () => {
  git(main, 'switch', '-q', '-c', 'other');
  assert.equal(guard(main, 'pre-commit').code, 1);
  assert.equal(guard(main, 'pre-tool', edit('E', main, 'a.txt')).code, 2);
  for (const cmd of ['echo hi > ../repo/a.txt','Set-Content ../repo/b.txt hello','cd ../repo && git add a.txt','rm ../repo/b.txt']) {
    assert.equal(guard(wa, 'pre-tool', bash('S', wa, cmd)).code, 2, cmd);
  }
  git(main, 'switch', '-q', 'main');
});

test('owner hooks and release recover abandoned locks', () => {
  const lock = claimFile('wa') + '.lock';
  for (const mode of ['pre-tool', 'stop', 'session-end', 'release']) {
    fs.mkdirSync(lock);
    if (mode !== 'release') fs.writeFileSync(path.join(lock, '2147483647-Abc123'), '');
    const result = guard(wa, mode, edit('z', wa, 'a.txt'), { agent: 'codex' });
    assert.equal(result.code, 0, result.out);
    assert.equal(fs.existsSync(lock), false);
  }
});

test('a live PID started after an abandoned lock cannot strand it', () => {
  const lock = claimFile('wa') + '.lock';
  fs.mkdirSync(lock);
  const marker = path.join(lock, process.pid + '-Abc123');
  fs.writeFileSync(marker, '');
  fs.utimesSync(marker, new Date(0), new Date(0));
  const result = guard(wa, 'release');
  assert.equal(result.code, 0, result.out);
  assert.equal(fs.existsSync(lock), false);
});

test('quoted arrows and external redirection are reads in main', () => {
  for (const command of ['git log --format="%h -> %s" -3', 'node -e "console.log([1].map(x => x))"',
    'grep -c "a>b" a.txt', 'git status > "$TMP/s.txt"', 'ls x 2>/dev/null']) {
    assert.equal(guard(main, 'pre-tool', bash('S', main, command)).code, 0, command);
  }
});

test('malformed claim cannot be silently overwritten', () => {
  fs.writeFileSync(claimFile('wa'), '{');
  assert.match(guard(wa, 'pre-tool', edit('E', wa, 'a.txt')).out, /Unreadable claim/);
  guard(wa, 'release');
});

test('doctor checks the effective Git hook and both clients offline', () => {
  assert.equal(guard(wa, 'doctor').code, 1);
  for (const dir of ['docs', '.codex']) fs.mkdirSync(path.join(wa, dir));
  for (const f of ['AGENTS.md', 'docs/README.md', 'docs/working-together.md']) fs.writeFileSync(path.join(wa,f), 'test');
  fs.copyFileSync(path.join(KIT,'settings-hooks.json'), path.join(wa,'.claude/settings.json'));
  fs.copyFileSync(path.join(KIT,'codex-hooks.json'), path.join(wa,'.codex/hooks.json'));
  const result = guard(wa, 'doctor');
  assert.equal(result.code, 0, result.out);
  git(wa, 'config', 'core.hooksPath', '.other');
  assert.equal(guard(wa, 'doctor').code, 1);
});

test('existing checks run after the guard and can still reject a commit', () => {
  git(wa, 'config', 'core.hooksPath', '.githooks');
  const file = path.join(wa, '.githooks', 'pre-commit');
  fs.appendFileSync(file, 'echo "existing hook rejected" >&2\nexit 1\n');
  const result = spawnSync('git', ['commit', '--allow-empty', '-m', 'test'], { cwd: wa, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /existing hook rejected/);
});

test('session end clears its own claims across worktrees only', () => {
  const codex = { agent: 'codex' };
  const act = (cwd, sid) => guard(cwd, 'pre-tool', edit(sid, cwd, 'a.txt'), codex).code;
  assert.equal(act(wa, 'S'), 0);
  assert.equal(act(wb, 'T'), 0);
  assert.equal(guard(main, 'session-end', sess('S', main), codex).code, 0);
  assert.equal(fs.existsSync(claimFile('wa')), false);
  assert.equal(fs.existsSync(claimFile('wb')), true);
  assert.equal(guard(wb, 'session-end', sess('T', wb), codex).code, 0);
});

test('shell target checks allow reads and protect occupied worktrees', () => {
  assert.equal(guard(wa, 'pre-tool', edit('A', wa, 'b.txt'), { agent: 'codex' }).code, 0);
  for (const command of ['Get-Content ../wa/a.txt', 'git status 2>&1', 'cp ../wa/a.txt ../wb/b.txt']) {
    assert.equal(guard(wb, 'pre-tool', bash('B', wb, command), { agent: 'codex' }).code, 0, command);
  }
  for (const command of ['echo test >> ../wa/a.txt', 'Copy-Item b.txt ../wa/b.txt', 'Set-Content -Path "../wa/b.txt" -Value x']) {
    assert.equal(guard(wb, 'pre-tool', bash('B', wb, command), { agent: 'codex' }).code, 2, command);
  }
  for (const command of ['git -c core.x=1 reset --hard', 'git --no-pager checkout .', 'git --work-tree=. reset --hard', 'find . -name a.txt -delete',
    'bash -c "echo x > a.txt"', 'tee a.txt', 'echo x >> a.txt']) {
    assert.equal(guard(wa, 'pre-tool', bash('B', wa, command)).code, 2, command);
  }
  for (const command of ['git -C ../wa -c core.x=1 reset --hard', 'git --work-tree=../wa reset --hard', 'W=../wa; cd "$W" && echo x > a.txt', '(cd ../wa && rm a.txt)']) {
    assert.equal(guard(wb, 'pre-tool', bash('B', wb, command)).code, 2, command);
  }
  guard(wa, 'release');
  guard(wb, 'release');
});

test('script heredocs keep body comparisons separate from shell redirects', () => {
  const check = (command, code) => assert.equal(guard(main, 'pre-tool', bash('H', main, command)).code, code, command);
  check("python - <<'EOF'\nimport sys\nif len(sys.argv) > 5: print(1)\nEOF", 0);
  check("node - <<'EOF'\nconst f = (x) => x > 2;\nEOF", 0);
  check('node - <<-"DATA"\r\n\tx => x > 2\r\n\tDATA', 0);
  check('cat <<X > a.txt\ntext\nX', 2);
  check('cat <<X\nx > y\nX\necho hi > a.txt', 2);
  check('bash <<EOF\necho hi > a.txt\nEOF', 2);
  check('echo "<<X"\necho hi > a.txt\nX', 2);
});
