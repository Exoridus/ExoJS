import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';

import {
  combineGalleryBatches,
  selectGalleryBatch,
  selectGalleryCaptures,
  verifyGalleryCaptures,
} from '../../scripts/qualification/animation-gallery.ts';
import { GALLERY_CAPTURE_RECIPES } from '../../site/scripts/gallery-capture-recipes.ts';
import type { GalleryMedia } from '../../site/src/lib/gallery-media.ts';

const directories: string[] = [];
const sourceSha = 'a'.repeat(40);
const runtimeFingerprint = 'b'.repeat(64);
const startedAt = Date.parse('2026-11-30T12:00:00.000Z');
const recipes = [{ path: 'tweens-animation/motion.js', settleMs: 1200, durationMs: 3000 }];

void test('the candidate workflow builds with its checked-out head instead of the pull request merge SHA', () => {
  const repoRoot = resolve(import.meta.dirname, '../..');
  const workflow = readFileSync(join(repoRoot, '.github/workflows/animation-qualification.yml'), 'utf8');
  const candidate = /^ {2}CANDIDATE_SHA: (.+)$/m.exec(workflow)?.[1];
  const revision = /^ {2}EXOJS_REVISION: (.+)$/m.exec(workflow)?.[1];
  assert.equal(candidate, '${{ github.event.pull_request.head.sha || github.sha }}');
  assert.equal(revision, candidate);

  const build = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import { resolveShortRevision } from './packages/exojs-config/build-defines/index.js'; console.log(resolveShortRevision());",
    ],
    { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, EXOJS_REVISION: sourceSha, GITHUB_SHA: 'c'.repeat(40) } },
  );
  assert.equal(build.status, 0, build.stderr);
  assert.equal(build.stdout.trim(), sourceSha.slice(0, 7));
});

const fixture = () => {
  const directory = mkdtempSync(join(tmpdir(), 'exojs-animation-media-'));
  directories.push(directory);
  const entry: GalleryMedia = {
    examplePath: 'tweens-animation/motion.js',
    version: 'current',
    packageVersion: '0.20.0',
    sourceSha,
    runtimeFingerprint,
    poster: 'playground-media/current/runtime/motion.png',
    video: 'playground-media/current/runtime/motion.webm',
    width: 800,
    height: 600,
    capturedAt: '2026-11-30T12:00:01.000Z',
    elapsedMs: 1200,
    durationMs: 3000,
    renderer: 'webgl2',
  };

  for (const file of [entry.poster, entry.video!]) {
    const path = join(directory, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'test fixture bytes');
  }

  return {
    directory,
    manifest: { schemaVersion: 1, entries: [entry] },
    expected: { sourceSha, runtimeFingerprint, packageVersion: '0.20.0', startedAt, recipes },
  };
};

after(() => {
  for (const directory of directories) {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test('the capture selection keeps featured interactions and adds each changed example once', () => {
  const featured = [{ path: 'tweens-animation/motion.js', settleMs: 500, durationMs: 3000, key: 'r' }];

  assert.deepEqual(selectGalleryCaptures(featured, ['tweens-animation/motion.js', 'tweens-animation/new.js', 'tweens-animation/new.js']), [
    { path: 'tweens-animation/motion.js', settleMs: 500, durationMs: 3000, key: 'r' },
    { path: 'tweens-animation/new.js', settleMs: 1200, durationMs: 3000 },
  ]);
});

void test('fresh matching captures produce hashes of the files that will be uploaded', () => {
  const { directory, manifest, expected } = fixture();
  const result = verifyGalleryCaptures(directory, manifest, expected);

  assert.equal(result.length, 1);
  assert.equal(result[0].examplePath, 'tweens-animation/motion.js');
  assert.equal(result[0].files.length, 2);
  assert.equal(result[0].files[0].bytes, 18);
  assert.equal(result[0].files[0].sha256, 'f6b931864b4103b04575240b043cf7e7f7b584d79703fde245fa5d8f41ff14e4');
});

void test('Gallery batches preserve every recipe and gesture exactly once', () => {
  const all = selectGalleryCaptures(GALLERY_CAPTURE_RECIPES, ['tweens-animation/mech-titan.js']);
  const examples = selectGalleryBatch(all, 'examples');
  const stills = selectGalleryBatch(all, 'stills');
  const spatial = selectGalleryBatch(all, 'spatial');
  const simulation = selectGalleryBatch(all, 'simulation');

  assert.deepEqual(simulation.map(recipe => recipe.path).sort(), ['spatial/ragdoll-lab.js', 'vfx/fluid-playground.js']);
  assert.ok(spatial.length > 0 && spatial.every(recipe => recipe.path.startsWith('spatial/') && recipe.durationMs > 0));
  assert.ok(examples.every(recipe => recipe.durationMs > 0 && !recipe.path.startsWith('spatial/')));
  assert.ok(stills.every(recipe => recipe.durationMs === 0));
  assert.equal(examples.length + stills.length + spatial.length + simulation.length, all.length);
  assert.deepEqual(new Set([...examples, ...stills, ...spatial, ...simulation]), new Set(all));
  assert.throws(() => selectGalleryBatch(all, 'unknown'));
});

void test('assembly verifies worker hashes and requires every batch at the candidate revision', () => {
  const { directory, manifest, expected } = fixture();
  const output = join(directory, 'product');
  const all = {
    ...expected,
    recipes: [
      ...recipes,
      { ...recipes[0]!, path: 'getting-started/still.js', durationMs: 0 },
      { ...recipes[0]!, path: 'spatial/scene.js' },
      { ...recipes[0]!, path: 'vfx/fluid-playground.js' },
    ],
  };
  const combine = () => combineGalleryBatches(directory, output, all);

  for (const batch of ['examples', 'stills', 'spatial', 'simulation']) {
    const root = join(directory, batch, 'site/public');
    const selected = selectGalleryBatch(all.recipes, batch);
    const entry = {
      ...manifest.entries[0]!,
      examplePath: selected[0]!.path,
      poster: `playground-media/${batch}.png`,
      video: `playground-media/${batch}.webm`,
    };
    const media = { schemaVersion: 1, entries: [entry] };
    mkdirSync(join(root, 'playground-media'), { recursive: true });
    writeFileSync(join(root, entry.poster), 'still');
    writeFileSync(join(root, entry.video), 'motion');
    writeFileSync(join(root, 'playground-media/manifest.json'), JSON.stringify(media));
    const captures = verifyGalleryCaptures(root, media, { ...expected, recipes: selected });
    writeFileSync(
      join(directory, batch, 'gallery-qualification.json'),
      JSON.stringify({
        sourceHead: sourceSha,
        startedAt: new Date(startedAt + (batch === 'examples' ? 500 : 0)).toISOString(),
        completed: true,
        captures,
      }),
    );

    if (batch !== 'simulation') {
      assert.throws(combine, /ENOENT/);
      assert.equal(existsSync(join(output, 'playground-media/manifest.json')), false);
    }
  }

  const report = combine();
  assert.equal(report.captures.length, 4);
  assert.equal(Date.parse(report.startedAt), startedAt);
  const combined = JSON.parse(readFileSync(join(output, 'playground-media/manifest.json'), 'utf8'));
  assert.deepEqual(verifyGalleryCaptures(output, combined, { ...all, startedAt: Date.parse(report.startedAt) }), report.captures);
  assert.throws(() => combineGalleryBatches(directory, output, { ...all, sourceSha: 'b'.repeat(40) }), /stale/);
  writeFileSync(join(directory, 'simulation/site/public/playground-media/simulation.webm'), 'different');
  assert.throws(combine, /changed after capture/);
});

for (const [name, change] of [
  ['another commit', { sourceSha: 'c'.repeat(40) }],
  ['another runtime', { runtimeFingerprint: 'c'.repeat(64) }],
  ['another package version', { packageVersion: '0.19.0' }],
  ['release media', { version: '0.20.0' }],
  ['an earlier capture', { capturedAt: '2026-11-30T11:59:59.999Z' }],
  ['an invalid capture date', { capturedAt: 'not-a-date' }],
  ['a renderer fallback', { renderer: 'webgpu' }],
  ['a missing motion clip', { video: undefined }],
  ['a truncated motion duration', { durationMs: 500 }],
] as const) {
  void test(`qualification rejects ${name}`, () => {
    const { directory, manifest, expected } = fixture();
    Object.assign(manifest.entries[0], change);

    assert.throws(() => verifyGalleryCaptures(directory, manifest, expected));
  });
}

void test('qualification rejects incomplete or duplicated selections', () => {
  const { directory, manifest, expected } = fixture();

  assert.throws(() => verifyGalleryCaptures(directory, { ...manifest, entries: [] }, expected));
  assert.throws(() => verifyGalleryCaptures(directory, { ...manifest, entries: [...manifest.entries, ...manifest.entries] }, expected));
});

void test('qualification rejects missing or empty artifact files', () => {
  const { directory, manifest, expected } = fixture();
  const poster = join(directory, manifest.entries[0].poster);

  writeFileSync(poster, '');
  assert.throws(() => verifyGalleryCaptures(directory, manifest, expected));

  rmSync(poster);
  assert.throws(() => verifyGalleryCaptures(directory, manifest, expected));
});

void test('the CLI records a mismatched checkout without starting a browser capture', () => {
  const { directory } = fixture();
  const result = spawnSync(process.execPath, ['scripts/qualification/animation-gallery.ts', '--sha', '0'.repeat(40), '--out', directory], {
    cwd: resolve(import.meta.dirname, '../..'),
    encoding: 'utf8',
  });
  const report = JSON.parse(readFileSync(join(directory, 'gallery-qualification.json'), 'utf8'));

  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(report.completed, false);
  assert.equal(report.expectedHead, '0'.repeat(40));
  assert.match(report.failures[0], /Checked out [a-f\d]{40}, expected 0{40}/);
  assert.equal(existsSync(join(directory, 'site/public/playground-media')), false);
});
