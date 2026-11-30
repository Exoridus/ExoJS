/**
 * Capture current Gallery product media and selected skeletal examples from a committed checkout.
 * Requires a fresh build:all, site vendor/examples sync, Chromium and FFmpeg.
 *
 * node --import tsx scripts/qualification/animation-gallery.ts --sha <full-head>
 * The product artifact's contents copy directly into site/public/playground-media.
 * Videos record wall-clock observations, never deterministic simulation frames.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { GALLERY_CAPTURE_RECIPES, type GalleryCaptureRecipe } from '../../site/scripts/gallery-capture-recipes.ts';
import { getGalleryRuntimeFingerprint } from '../../site/scripts/gallery-runtime-fingerprint.ts';
import { parseGalleryMediaManifest } from '../../site/src/lib/gallery-media.ts';
import { runCommand } from '../lib/run-command.ts';

const ANIMATION_EXAMPLES = [
  'tweens-animation/action-character.js',
  'tweens-animation/mech-serpent.js',
  'tweens-animation/mech-titan.js',
  'tweens-animation/weighted-deformation.js',
] as const;

interface ExpectedCapture {
  readonly sourceSha: string;
  readonly runtimeFingerprint: string;
  readonly packageVersion: string;
  readonly startedAt: number;
  readonly recipes: readonly GalleryCaptureRecipe[];
}

interface CapturedFiles {
  readonly examplePath: string;
  readonly files: Array<{ path: string; bytes: number; sha256: string }>;
}

/** Preserve the featured interactions while including every explicitly selected animation example. */
export const selectGalleryCaptures = (featured: readonly GalleryCaptureRecipe[], changed: readonly string[]): GalleryCaptureRecipe[] => {
  const selected = new Map(featured.map(recipe => [recipe.path, recipe]));

  for (const path of changed) {
    if (!selected.has(path)) {
      selected.set(path, { path, settleMs: 1200, durationMs: 3000 });
    }
  }

  return [...selected.values()];
};

/** Reject stale, partial or missing product media before calling a capture qualified. */
export const verifyGalleryCaptures = (directory: string, value: unknown, expected: ExpectedCapture): CapturedFiles[] => {
  const manifest = parseGalleryMediaManifest(value);

  if (!manifest || manifest.entries.length !== expected.recipes.length) {
    throw new Error('The Gallery manifest does not contain the complete selected inventory.');
  }

  const entries = new Map(manifest.entries.map(entry => [entry.examplePath, entry]));

  if (entries.size !== manifest.entries.length) {
    throw new Error('The Gallery manifest contains duplicate examples.');
  }

  return expected.recipes.map(recipe => {
    const entry = entries.get(recipe.path);

    if (
      !entry ||
      entry.version !== 'current' ||
      entry.sourceSha !== expected.sourceSha ||
      entry.runtimeFingerprint !== expected.runtimeFingerprint ||
      entry.packageVersion !== expected.packageVersion ||
      entry.renderer !== 'webgl2' ||
      Date.parse(entry.capturedAt) < expected.startedAt
    ) {
      throw new Error(`The capture for ${recipe.path} is missing, stale or from a different runtime.`);
    }

    if (recipe.durationMs > 0 && (!entry.video || entry.durationMs !== recipe.durationMs)) {
      throw new Error(`The motion capture for ${recipe.path} is missing or incomplete.`);
    }

    const files = [entry.poster, ...(entry.video ? [entry.video] : [])].map(path => {
      const bytes = readFileSync(join(directory, path));

      if (bytes.length === 0) {
        throw new Error(`The captured file ${path} is empty.`);
      }

      return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    });

    return { examplePath: recipe.path, files };
  });
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      sha: { type: 'string' },
      out: { type: 'string', default: '.workspace/visual-review/current/animation-qualification' },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(
      'Capture fresh Gallery media: --sha FULL_HEAD [--out DIRECTORY]. Requires a built and synced checkout, Chromium and FFmpeg.',
    );

    return;
  }

  if (!values.sha || !/^[a-f\d]{40}$/.test(values.sha)) {
    throw new Error('--sha must name the full commit being qualified.');
  }

  const repoRoot = resolve(import.meta.dirname, '../..');
  const output = resolve(repoRoot, values.out);
  const productRoot = join(output, 'site/public');
  const media = join(productRoot, 'playground-media');
  const evidence = join(output, 'gallery-diagnostics');
  const startedAt = Date.now();
  const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const runtimeFingerprint = getGalleryRuntimeFingerprint(repoRoot);
  const { version: packageVersion } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as { version: string };
  const recipes = selectGalleryCaptures(GALLERY_CAPTURE_RECIPES, ANIMATION_EXAMPLES);
  const report = {
    sourceHead: sourceSha,
    expectedHead: values.sha,
    runtimeFingerprint,
    packageVersion,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: '',
    timing: 'Observed wall-clock capture; no simulation-frame claim.',
    selected: recipes,
    captures: [] as CapturedFiles[],
    failures: [] as string[],
    completed: false,
  };

  mkdirSync(output, { recursive: true });

  try {
    if (sourceSha !== values.sha) {
      throw new Error(`Checked out ${sourceSha}, expected ${values.sha}.`);
    }

    execFileSync('git', ['diff', '--quiet', 'HEAD'], { cwd: repoRoot });

    const result = await runCommand({
      label: 'animation-gallery-capture',
      command: process.execPath,
      args: [
        '--import',
        'tsx',
        'site/scripts/capture-gallery.ts',
        '--base-url',
        'http://127.0.0.1:4321/ExoJS/next/',
        '--version',
        'current',
        '--only',
        recipes.map(recipe => recipe.path).join(','),
        '--out',
        media,
        '--evidence-dir',
        evidence,
        '--renderer',
        'webgl2',
        '--serve',
        '--run-before-capture',
      ],
      cwd: repoRoot,
      output: 'normal',
      timeoutMs: 20 * 60_000,
    });

    if (result.status !== 0) {
      throw new Error(`Gallery capture failed with exit ${result.status}; see ${result.logPath ?? 'the command output'}.`);
    }

    report.captures = verifyGalleryCaptures(productRoot, JSON.parse(readFileSync(join(media, 'manifest.json'), 'utf8')), {
      sourceSha,
      runtimeFingerprint,
      packageVersion,
      startedAt,
      recipes,
    });

    execFileSync('git', ['diff', '--quiet', 'HEAD'], { cwd: repoRoot });

    if (getGalleryRuntimeFingerprint(repoRoot) !== runtimeFingerprint) {
      throw new Error('Runtime sources changed during Gallery capture.');
    }

    report.completed = true;
    console.log(`Qualified ${report.captures.length} fresh Gallery previews from ${sourceSha}. Product media: ${media}`);
  } catch (error) {
    report.failures.push(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    console.error(report.failures[0]);
  } finally {
    report.finishedAt = new Date().toISOString();
    writeFileSync(join(output, 'gallery-qualification.json'), `${JSON.stringify(report, null, 2)}\n`);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
