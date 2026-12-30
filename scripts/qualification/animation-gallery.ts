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
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { GALLERY_CAPTURE_RECIPES, type GalleryCaptureRecipe } from '../../site/scripts/gallery-capture-recipes.ts';
import { getGalleryRuntimeFingerprint } from '../../site/scripts/gallery-runtime-fingerprint.ts';
import { type GalleryMediaManifest, parseGalleryMediaManifest } from '../../site/src/lib/gallery-media.ts';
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
      entry.renderer !== (recipe.renderer ?? 'webgl2') ||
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

// One runner cannot record everything in time: the stills, the 3D scenes and the two most expensive simulations have their own.
const batches = ['examples', 'stills', 'spatial', 'simulation'] as const;
const simulations = new Set(['vfx/fluid-playground.js', 'spatial/ragdoll-lab.js']);

export const selectGalleryBatch = (recipes: readonly GalleryCaptureRecipe[], batch: string): GalleryCaptureRecipe[] => {
  if (!batches.some(name => name === batch)) {
    throw new Error(`Unknown Gallery batch: ${batch}`);
  }

  return recipes.filter(recipe => {
    if (simulations.has(recipe.path)) {
      return batch === 'simulation';
    }

    if (recipe.durationMs === 0) {
      return batch === 'stills';
    }

    return batch === (recipe.path.startsWith('spatial/') ? 'spatial' : 'examples');
  });
};

/** Recheck the downloaded media against the worker's file hashes and this checkout's complete recipe list. */
export const combineGalleryBatches = (input: string, output: string, expected: Omit<ExpectedCapture, 'startedAt'>) => {
  const combined: GalleryMediaManifest = { schemaVersion: 1, entries: [] };
  let earliest = Infinity;

  for (const batch of batches) {
    const directory = join(input, batch);
    const root = join(directory, 'site/public');
    const report = JSON.parse(readFileSync(join(directory, 'gallery-qualification.json'), 'utf8'));
    const startedAt = Date.parse(report.startedAt);
    const manifest = parseGalleryMediaManifest(JSON.parse(readFileSync(join(root, 'playground-media/manifest.json'), 'utf8')));

    if (!manifest || !Number.isFinite(startedAt) || report.completed !== true || report.sourceHead !== expected.sourceSha) {
      throw new Error(`Incomplete or stale Gallery batch: ${batch}`);
    }

    const recipes = selectGalleryBatch(expected.recipes, batch);
    const captures = verifyGalleryCaptures(root, manifest, { ...expected, recipes, startedAt });

    if (!isDeepStrictEqual(captures, report.captures)) {
      throw new Error(`Gallery files changed after capture: ${batch}`);
    }

    for (const capture of captures) {
      for (const { path } of capture.files) {
        const destination = join(output, path);
        mkdirSync(dirname(destination), { recursive: true });
        copyFileSync(join(root, path), destination);
      }
    }

    earliest = Math.min(earliest, startedAt);
    combined.entries.push(...manifest.entries);
  }

  combined.entries.sort((a, b) => a.examplePath.localeCompare(b.examplePath));
  const result = verifyGalleryCaptures(output, combined, { ...expected, startedAt: earliest });
  writeFileSync(join(output, 'playground-media/manifest.json'), `${JSON.stringify(combined, null, 2)}\n`);

  return { captures: result, startedAt: new Date(earliest).toISOString() };
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      sha: { type: 'string' },
      batch: { type: 'string' },
      combine: { type: 'string' },
      'animation-only': { type: 'boolean' },
      out: { type: 'string', default: '.workspace/visual-review/current/animation-qualification' },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(
      'Capture fresh Gallery media: --sha FULL_HEAD [--out DIRECTORY] [--animation-only | --batch examples|stills|spatial|simulation | --combine DIRECTORY]. Requires a built and synced checkout, Chromium and FFmpeg.',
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

  if ([values.batch, values.combine, values['animation-only']].filter(value => value !== undefined).length > 1) {
    throw new Error('Choose animation examples, a capture batch or existing batches.');
  }

  const all = selectGalleryCaptures(GALLERY_CAPTURE_RECIPES, ANIMATION_EXAMPLES);
  const recipes = values['animation-only']
    ? all.filter(recipe => ANIMATION_EXAMPLES.some(path => path === recipe.path))
    : values.batch === undefined
      ? all
      : selectGalleryBatch(all, values.batch);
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

    const expected = { sourceSha, runtimeFingerprint, packageVersion, recipes };

    if (values.combine !== undefined) {
      const combined = combineGalleryBatches(values.combine, productRoot, expected);
      report.captures = combined.captures;
      report.startedAt = combined.startedAt;
    } else {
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
        timeoutMs: 35 * 60_000,
      });

      if (result.status !== 0) {
        throw new Error(`Gallery capture failed with exit ${result.status}; see ${result.logPath ?? 'the command output'}.`);
      }

      report.captures = verifyGalleryCaptures(productRoot, JSON.parse(readFileSync(join(media, 'manifest.json'), 'utf8')), {
        ...expected,
        startedAt,
      });
    }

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
