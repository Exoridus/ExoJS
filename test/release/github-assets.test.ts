import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { afterEach, expect, it } from 'vitest';

import { createRecordingRunner, fail, ok } from '../../scripts/release/command-runner.ts';
import { releaseAssets } from '../../scripts/release/github-assets.ts';

const dir = mkdtempSync(join(tmpdir(), 'exo-private-assets-'));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const fixture = () => {
  mkdirSync(join(dir, 'artifacts'), { recursive: true });

  for (const file of [
    'exojs-v0.23.1-full.zip',
    'exojs-v0.23.1-full.zip.sha256',
    'artifacts/checksums.sha256',
    'artifacts/release-manifest.json',
  ]) {
    writeFileSync(join(dir, file), file);
  }

  const target = { id: 10, tag_name: 'v0.23.1', draft: true, prerelease: false };
  const staging = { id: 20, tag_name: 'benchmark-evidence-v0.23.1', draft: true, prerelease: false };
  const releases = [target, staging];
  const originals = ['tar.gz', 'sha256'].map((suffix, i) => ({
    name: `${staging.tag_name}.${suffix}`,
    id: i + 1,
    state: 'uploaded',
    digest: `sha256:${String(i).repeat(64)}`,
  }));
  const evidence = structuredClone(originals);
  const assets: typeof evidence = [];
  const deleted: number[] = [];
  const state = { stop: '', edits: 0, uploads: 0 };
  const runner = createRecordingRunner(({ args }) => {
    if (args[1] === '--paginate') {
      expect(args[2]).toBe('--slurp');
      const path = args[3]!;
      const entries = path.endsWith('releases?per_page=100') ? releases : path.endsWith('/20/assets?per_page=100') ? evidence : assets;

      if (state.stop === 'read' && !evidence.length) {
        return fail();
      }

      return ok(JSON.stringify([entries.slice(0, 1), entries.slice(1)]));
    }

    if (args[1] === 'upload') {
      expect(args[2]).toBe(target.tag_name);
      expect(target.draft).toBe(true);
      const file = args[3]!;
      const digest = `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`;
      assets.push({ id: 100 + state.uploads++, state: 'uploaded', name: basename(file), digest });

      if (state.stop === 'upload') {
        return fail();
      }

      if (state.stop === 'conflict') {
        assets[0]!.digest = 'invalid';
      }

      return ok();
    }

    if (args[2] === 'DELETE') {
      expect(assets).toHaveLength(5);
      expect(staging.draft).toBe(true);
      const id = Number(args[3]!.split('/').at(-1));
      expect([1, 2]).toContain(id);

      if (state.stop === `delete${id}`) {
        return fail();
      }

      deleted.push(id);
      evidence.splice(
        evidence.findIndex(a => a.id === id),
        1,
      );

      if (!evidence.length) {
        if (state.stop === 'extra') {
          assets.push(originals[0]!);
        }

        if (state.stop === 'missing') {
          assets.pop();
        }

        if (state.stop === 'starter') {
          assets[3]!.state = 'starter';
        }

        if (state.stop === 'digest') {
          assets[4]!.digest = 'changed';
        }

        if (state.stop === 'duplicate') {
          assets.push(assets[1]!);
        }

        if (state.stop === 'stale') {
          evidence.push(originals[1]!);
        }

        if (state.stop === 'identity') {
          target.id++;
        }

        if (state.stop === 'state') {
          target.draft = false;
        }
      }

      return ok();
    }

    expect(args[2]).toBe('PATCH');
    expect(args[3]).toBe('repos/{owner}/{repo}/releases/10');
    expect(args).toContain('draft=false');
    expect(evidence).toHaveLength(0);
    expect(assets).toHaveLength(5);
    expect(staging.draft && target.draft).toBe(true);

    if (state.stop === 'patch') {
      return fail();
    }

    target.draft = false;
    state.edits++;

    return state.stop === 'response' ? fail() : ok();
  });
  const api = releaseAssets(runner, dir, '0.23.1');
  const qualify = () => api.qualify('0'.repeat(64), '1'.repeat(64));

  return { state, staging, target, evidence, assets, deleted, releases, originals, qualify, publish: api.publish };
};

it.each(['upload', 'delete1', 'delete2', 'patch', 'response'])(
  'requalifies a retry after failure at %s without duplicate publication',
  stop => {
    const f = fixture();
    f.state.stop = stop;
    expect(() => f.publish(f.qualify())).toThrow('GitHub release operation failed');

    if (f.evidence.length < 2) {
      expect(f.qualify).toThrow();
    }

    for (const asset of f.originals) {
      if (!f.evidence.some(a => a.id === asset.id)) {
        f.evidence.push(asset);
      }
    }

    f.state.stop = '';
    f.publish(f.qualify());
    expect(f.target.draft).toBe(false);
    expect(f.staging.draft).toBe(true);
    expect(f.state.edits).toBe(1);
    expect(f.state.uploads).toBe(5);
    expect(f.evidence).toHaveLength(0);
    expect(f.assets.map(a => a.name).sort()).toEqual([
      'checksums.sha256',
      'exojs-full.zip',
      'exojs-v0.23.1-full.zip',
      'exojs-v0.23.1-full.zip.sha256',
      'release-manifest.json',
    ]);
  },
);

it.each(['extra', 'missing', 'starter', 'digest', 'duplicate', 'stale', 'identity', 'state', 'read', 'conflict'])(
  'blocks publication on %s',
  stop => {
    const f = fixture();
    f.state.stop = stop;
    expect(() => f.publish(f.qualify())).toThrow();
    expect(f.state.edits).toBe(0);
    expect(f.deleted).toEqual(stop === 'conflict' ? [] : [1, 2]);
  },
);

it('refuses substituted IDs, wrong private bytes, ambiguous or unsafe drafts before mutation', () => {
  const f = fixture();
  const receipt = f.qualify();
  f.evidence[0]!.id = 8;
  expect(() => f.publish(receipt)).toThrow();
  f.evidence[0]!.digest = 'wrong';
  expect(f.qualify).toThrow();
  f.evidence.splice(0, 2, ...f.originals);
  f.staging.draft = false;
  expect(f.qualify).toThrow();
  f.staging.draft = true;
  f.target.draft = false;
  expect(f.qualify).toThrow();
  f.target.draft = true;
  f.releases.push(f.target);
  expect(f.qualify).toThrow();
  expect(f.deleted).toEqual([]);
  expect(f.state.uploads).toBe(0);
});

it('rejects prerelease targets during qualification and before publication', () => {
  const f = fixture();
  const receipt = f.qualify();
  f.target.prerelease = true;
  expect(f.qualify).toThrow();
  expect(() => f.publish(receipt)).toThrow();
  expect(f.state.uploads).toBe(0);
  expect(f.deleted).toEqual([]);
});
