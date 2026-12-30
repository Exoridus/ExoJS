import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { expect, it } from 'vitest';

const shell = resolve(import.meta.dirname, '../../scripts/release/github-release.sh');

const run = (withRaw: boolean, existing = true, retry = false) => {
  const root = mkdtempSync(join(tmpdir(), 'exo-public-assets-'));
  const state = join(root, 'state.json');
  const env = {
    ...process.env,
    PATH: `${root}${delimiter}${process.env.PATH}`,
    STATE: state,
    TARGET_TAG: 'v0.24.0',
    GITHUB_REPOSITORY: 'fixture/nonexistent-release-test',
    GH_CONFIG_DIR: root,
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
  };

  try {
    mkdirSync(join(root, '.release/artifacts'), { recursive: true });
    const files = [
      'exojs-v0.24.0-full.zip',
      'exojs-v0.24.0-full.zip.sha256',
      'artifacts/checksums.sha256',
      'artifacts/release-manifest.json',
    ];

    for (const file of files) {
      writeFileSync(join(root, '.release', file), file);
    }

    writeFileSync(join(root, '.release/release-notes.md'), 'Release notes');
    writeFileSync(
      state,
      JSON.stringify({
        existing,
        draft: true,
        edited: false,
        assets: withRaw
          ? [{ id: 1, name: 'benchmark-evidence-v0.24.0.tar.gz', state: 'uploaded', size: 12, digest: 'sha256:private' }]
          : [],
      }),
    );
    writeFileSync(
      join(root, 'gh'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.STATE, 'utf8'));
const save = () => fs.writeFileSync(process.env.STATE, JSON.stringify(state));
if (args[0] === 'api') {
  const q = args[args.indexOf('--jq') + 1];
  if (args.some(arg => arg.includes('releases?per_page'))) { if (state.existing) console.log('42'); }
  else if (!args.includes('--jq')) console.log(JSON.stringify(state.assets));
  else {
    const name = q.match(/\\.name == "([^\"]+)"/)?.[1];
    const asset = state.assets.find(entry => entry.name === name);
    if (asset) console.log(q.includes('join(') ? [asset.id, asset.state, asset.size, asset.digest].join('|') : asset.digest);
  }
} else if (args[0] === 'release' && args[1] === 'upload') {
  const file = args[3];
  const bytes = fs.readFileSync(file);
  state.assets.push({ id: state.assets.length + 2, name: path.basename(file), state: 'uploaded', size: bytes.length, digest: 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex') });
  save();
} else if (args[0] === 'release' && args[1] === 'create') {
  if (state.existing || args[2] !== 'v0.24.0' || !args.includes('--draft') || !args.includes('--verify-tag')) throw Error('Unsafe or duplicate creation');
  state.existing = true; save();
} else if (args[0] === 'release' && args[1] === 'view') console.log(state.draft);
else if (args[0] === 'release' && args[1] === 'edit') { state.edited = true; state.draft = false; save(); }
else throw Error('Unexpected fake GitHub command: ' + args.join(' '));
`,
      { mode: 0o755 },
    );
    const publish = () => spawnSync('bash', [shell, 'assets'], { cwd: root, env, encoding: 'utf8' });
    const first = publish();
    const result = retry && first.status === 0 ? publish() : first;

    return { status: result.status, stderr: result.stderr, ...JSON.parse(readFileSync(state, 'utf8')) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

it('never makes the production draft public when an unapproved raw attachment is present', () => {
  const result = run(true);
  expect(result.status).toBe(1);
  expect(result.edited).toBe(false);
  expect(result.draft).toBe(true);
});

it('creates the public draft from the pinned tag and idempotently publishes only five verified assets', () => {
  const result = run(false, false, true);
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
  expect(result.edited).toBe(true);
  expect(result.draft).toBe(false);
  expect(result.assets).toHaveLength(5);
});
