import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  createLightingReferenceScenes,
  referenceBitmaskModel,
  referenceCapture,
  referenceDiffuse,
  type ReferenceEstimate,
  referencePixel,
  referenceProject,
  referenceProjectedRayModel,
  referenceQuad,
  type ReferenceQuality,
  referenceRayMarchModel,
  referenceRectangleFactor,
  type ReferenceVector,
} from './reference.ts';

const option = (name: string, fallback: string): string => {
  const index = process.argv.indexOf(name);

  return index < 0 ? fallback : (process.argv[index + 1] ?? fallback);
};

const width = Number(option('--width', '192'));
const height = Number(option('--height', '128'));
const samples = Number(option('--samples', '32768'));
const output = resolve(option('--output', '.workspace/qualification/lighting/reference.json'));
const gates = JSON.parse(await readFile(new URL('./selection-gates.json', import.meta.url), 'utf8')) as {
  captureResolution: readonly [number, number];
  referenceSamples: number;
  probe: string;
  quality: string;
  technique: string;
  relativeL1Limits: Record<string, number>;
  zeroRadianceScenes: readonly string[];
};
assert(Number.isInteger(width) && width >= 32 && width <= 4096, 'Reference width must be an integer in [32, 4096].');
assert(Number.isInteger(height) && height >= 32 && height <= 4096, 'Reference height must be an integer in [32, 4096].');
assert(Number.isInteger(samples) && samples >= 4096 && samples <= 1048576, 'Reference sample count must be an integer in [4096, 1048576].');
const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
const sourceFiles = [
  'scripts/qualification/lighting/reference.ts',
  'scripts/qualification/lighting/reference-runner.ts',
  'scripts/qualification/lighting/selection-gates.json',
  'packages/exojs-spatial/src/lighting/shaders/rayMarch.frag',
  'packages/exojs-spatial/src/lighting/shaders/rayMarch.wgsl',
  'packages/exojs-spatial/src/lighting/shaders/visibilityBitmask.frag',
  'packages/exojs-spatial/src/lighting/shaders/visibilityBitmask.wgsl',
];
const sourceHashes = Object.fromEntries(await Promise.all(sourceFiles.map(async path => [path, hash(await readFile(path))])));
const qualities: ReadonlyArray<{ name: string; settings: ReferenceQuality }> = [
  { name: 'low', settings: { radius: 6, thickness: 0.15, rays: 12, slices: 2, steps: 6 } },
  { name: 'balanced', settings: { radius: 6, thickness: 0.15, rays: 24, slices: 4, steps: 8 } },
  { name: 'high', settings: { radius: 6, thickness: 0.15, rays: 48, slices: 6, steps: 12 } },
];

const areaSurfaces = referenceQuad([0, 2, 0], [1, 0, 0], [0, 0, 1], [4, 1, 0.25]);
const areaFactor = referenceRectangleFactor(1, 1, 2);
const areaReference = referenceDiffuse(areaSurfaces, [0, 0, 0], [0, 1, 0], Math.max(samples, 65536));
const expectedArea: ReferenceVector = [4 * areaFactor, areaFactor, 0.25 * areaFactor];
assert(
  Math.abs(areaReference.incoming[0] - expectedArea[0]) < 0.004,
  'Independent hemisphere integration disagrees with rectangle form factor.',
);
const furnace = referenceDiffuse([], [0, 0, 0], [0, 1, 0], 4096, Infinity, [4, 0.25, 1]);
assert.deepEqual(furnace.incoming, [4, 0.25, 1], 'Constant radiance must preserve HDR energy.');
const closed = referenceDiffuse([...areaSurfaces, ...referenceQuad([0, 1, 0], [2, 0, 0], [0, 0, 2])], [0, 0, 0], [0, 1, 0], 4096);
assert.deepEqual(closed.incoming, [0, 0, 0], 'Opaque geometry must block the source independently of a screen capture.');

const scenes = createLightingReferenceScenes();
const results: Array<Record<string, unknown>> = [];
const started = performance.now();

for (const original of scenes) {
  const scene = { ...original, camera: { ...original.camera, aspect: width / height } };
  const snapshot = referenceCapture(scene, width, height);
  const snapshotHash = hash(
    Buffer.concat([Buffer.from(snapshot.depth.buffer), Buffer.from(snapshot.normals.buffer), Buffer.from(snapshot.radiance.buffer)]),
  );

  for (const probe of scene.probes) {
    const [u, v] = referenceProject(scene.camera, probe.position);
    const x = Math.floor(u * width);
    const y = Math.floor(v * height);
    const receiver = referencePixel(snapshot, x, y);
    assert(receiver !== null, `${scene.name}/${probe.name}: expected a captured receiver.`);
    const exact = referenceDiffuse(scene.surfaces, receiver.position, receiver.normal, samples, 6);
    const convergence = referenceDiffuse(scene.surfaces, receiver.position, receiver.normal, samples * 2, 6);

    for (const quality of qualities) {
      const projectedSettings = {
        ...quality.settings,
        rays: quality.name === 'high' ? 64 : quality.settings.rays,
        steps: quality.name === 'low' ? 32 : quality.name === 'balanced' ? 64 : 128,
      };
      const bitmaskSettings = {
        ...quality.settings,
        slices: quality.name === 'low' ? 4 : quality.name === 'balanced' ? 6 : 8,
        steps: quality.name === 'low' ? 64 : quality.name === 'balanced' ? 128 : 256,
      };
      const candidates = {
        'ray-march-initial-depth-window': {
          estimate: referenceRayMarchModel(snapshot, x, y, quality.settings, 'initial-depth-window'),
          settings: quality.settings,
        },
        'ray-march-depth-crossing': {
          estimate: referenceRayMarchModel(snapshot, x, y, quality.settings, 'depth-crossing'),
          settings: quality.settings,
        },
        'ray-march-local-plane': { estimate: referenceRayMarchModel(snapshot, x, y, quality.settings), settings: quality.settings },
        'ray-march': { estimate: referenceProjectedRayModel(snapshot, x, y, projectedSettings), settings: projectedSettings },
        'visibility-bitmask': { estimate: referenceBitmaskModel(snapshot, x, y, bitmaskSettings), settings: bitmaskSettings },
      };

      for (const [technique, { estimate, settings }] of Object.entries(candidates)) {
        assert(
          estimate.incoming.every(value => Number.isFinite(value) && value >= 0),
          'Candidate radiance must be finite and nonnegative.',
        );
        assert(estimate.visibility >= 0 && estimate.visibility <= 1, 'Candidate visibility must remain bounded.');
        const absoluteError = estimate.incoming.map((value, channel) => Math.abs(value - convergence.incoming[channel]));
        const referenceMagnitude = convergence.incoming.reduce((sum, value) => sum + value, 0);
        results.push({
          scene: scene.name,
          sceneHash: hash(JSON.stringify(scene)),
          snapshotHash,
          probe: probe.name,
          pixel: [x, y],
          position: receiver.position,
          normal: receiver.normal,
          technique,
          quality: quality.name,
          settings,
          reference: exact,
          convergence,
          estimate,
          absoluteError,
          relativeL1Error: referenceMagnitude === 0 ? null : absoluteError.reduce((sum, value) => sum + value, 0) / referenceMagnitude,
          limitation: scene.limitation,
        });
      }
    }
  }
}

const selectionGates =
  width === gates.captureResolution[0] && height === gates.captureResolution[1] && samples * 2 >= gates.referenceSamples
    ? [
        ...Object.entries(gates.relativeL1Limits).map(([scene, threshold]) => {
          const selected = results.find(
            result =>
              result.scene === scene &&
              result.probe === gates.probe &&
              result.technique === gates.technique &&
              result.quality === gates.quality,
          );
          assert(selected !== undefined);

          return {
            scene,
            metric: 'relative-L1-radiance',
            maximum: threshold,
            observed: selected.relativeL1Error,
            passed: (selected.relativeL1Error as number) <= threshold,
          };
        }),
        ...gates.zeroRadianceScenes.map(scene => {
          const selected = results.find(
            result =>
              result.scene === scene &&
              result.probe === gates.probe &&
              result.technique === gates.technique &&
              result.quality === gates.quality,
          );
          assert(selected !== undefined);
          const observed = (selected.estimate as ReferenceEstimate).incoming;

          return { scene, metric: 'blocked-emission', maximum: 0, observed, passed: observed.every(value => value === 0) };
        }),
      ]
    : null;

const document = {
  schemaVersion: 1,
  source: {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    tree: execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim(),
    dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0,
    sourceHashes,
  },
  measurement: {
    kind: 'independent-cpu-transport-reference-and-estimator-models',
    hardwareQualification: false,
    gpuMeasurements: false,
    snapshotResolution: [width, height],
    referenceSamples: samples,
    convergenceSamples: samples * 2,
    cpuElapsedMs: performance.now() - started,
    cpuTimingBoundary: 'One diagnostic execution including reference ray tracing and candidate models; not a runtime benchmark.',
    linearHdr: true,
    sourceRadiance: 'Controlled one-sided emitting triangles; no production direct-light attenuation is assumed.',
    sampler: 'Nearest observed surface texel, positive linear camera depth.',
  },
  analyticalChecks: { areaFactor, expectedArea, sampledArea: areaReference, whiteFurnace: furnace, opaqueBlocker: closed },
  selectionGates,
  results,
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(document, null, 2)}\n`);
assert(
  document.selectionGates === null || document.selectionGates.every(gate => gate.passed),
  'The fixed CPU estimator selection gates failed. The complete result has been preserved.',
);
process.stdout.write(
  `${JSON.stringify({ output, comparisons: results.length, analyticalChecks: 'passed', gpuPerformanceQualified: false })}\n`,
);
