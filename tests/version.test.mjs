// VERSION, the plugin manifest and the skill's front matter must name the same version,
// because agents compare their copy's front matter with VERSION on GitHub to decide whether to update.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

test('VERSION, plugin.json and SKILL.md agree', () => {
  const version = read('VERSION').trim();
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const manifest = JSON.parse(read('.claude-plugin', 'plugin.json'));
  assert.equal(manifest.version, version);
  const frontMatter = read('skills', 'play-nice', 'SKILL.md').split(/^---$/m)[1];
  const line = frontMatter.match(/^version:\s*"?([^"\r\n]+)"?\s*$/m);
  assert.ok(line, 'SKILL.md front matter has a version line');
  assert.equal(line[1], version);
});
