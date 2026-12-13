import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

test('release versions agree and skill metadata uses only portable keys', () => {
  const version = read('VERSION').trim();
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const manifest = JSON.parse(read('.claude-plugin', 'plugin.json'));
  assert.equal(manifest.version, version);
  const frontMatter = read('skills', 'play-nice', 'SKILL.md').split(/^---$/m)[1];
  assert.deepEqual(frontMatter.trim().split('\n').map(line => line.split(':')[0]), ['name', 'description']);
});
