import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('local CI blocks dirty, failed and unrelated pushes and accepts a clean tested tip', t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'local-ci-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env };
  // Git exports paths from the outer pre-push hook. Never use its index for the fixture.
  for (const name of Object.keys(env)) if (name.startsWith('GIT_')) delete env[name];
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'topic');
  git('init', '-q', '--bare', 'remote.git');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.hooksPath', '.githooks');
  git('config', 'commit.gpgsign', 'false');
  const write = (file, text) => fs.writeFileSync(path.join(cwd, file), text);
  write('.gitignore', '/remote.git\n');
  fs.mkdirSync(path.join(cwd, '.githooks'));
  for (const file of ['pre-push', 'push']) {
    const source = fs.readFileSync(new URL('../skills/play-nice/kit/' + file, import.meta.url), 'utf8');
    assert.equal(source, fs.readFileSync(new URL('../.githooks/' + file, import.meta.url), 'utf8'));
    write('.githooks/' + file, source);
    fs.chmodSync(path.join(cwd, '.githooks', file), 0o755);
  }
  const commit = code => {
    write('.githooks/checks.sh', 'test -z "$GIT_DIR$GIT_WORK_TREE$GIT_INDEX_FILE" || exit 42\nexit ' + code + '\n');
    git('add', '.gitignore', '.githooks');
    git('commit', '-qm', 'fixture');
  };
  const push = (ref = 'HEAD') => git('push', 'remote.git', ref + ':refs/heads/result');
  commit(1);
  assert.throws(() => push(), /Checks failed/);
  commit(0);
  assert.throws(() => push('HEAD~1'), /checked-out commit/);
  write('extra', 'untracked');
  assert.throws(() => push(), /dirty/);
  fs.unlinkSync(path.join(cwd, 'extra'));
  assert.equal(git('ls-remote', 'remote.git'), '');
  push();
  assert.ok(git('ls-remote', 'remote.git').startsWith(git('rev-parse', 'HEAD')));
});
