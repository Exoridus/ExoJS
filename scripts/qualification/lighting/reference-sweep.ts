import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import {
  createLightingReferenceScenes,
  referenceCapture,
  referenceDiffuse,
  referencePixel,
  referenceProject,
  referenceProjectedRayModel,
} from './reference.ts';

const option = (name: string, fallback: string): string => {
  const index = process.argv.indexOf(name);

  return index < 0 ? fallback : (process.argv[index + 1] ?? fallback);
};

const output = resolve(option('--output', '.workspace/qualification/lighting/reference-sweep.json'));
const resolutions = option('--resolutions', '192x128')
  .split(',')
  .map(value => value.split('x').map(Number));
const offsets = option('--camera-offsets', '0').split(',').map(Number);
const rayCounts = option('--rays', '48,64,96,128').split(',').map(Number);
const samples = Number(option('--samples', '65536'));
const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
assert(
  resolutions.every(
    value => value.length === 2 && value.every(dimension => Number.isInteger(dimension) && dimension >= 32 && dimension <= 4096),
  ),
);
assert(offsets.every(Number.isFinite));
assert(rayCounts.every(value => Number.isInteger(value) && value > 0 && value <= 1024));
assert(Number.isInteger(samples) && samples >= 4096 && samples <= 1048576);
const sourceFiles = [
  'scripts/qualification/lighting/reference.ts',
  'scripts/qualification/lighting/reference-sweep.ts',
  'packages/exojs-spatial/src/lighting/shaders/rayMarch.frag',
  'packages/exojs-spatial/src/lighting/shaders/rayMarch.wgsl',
];
const sourceHashes = Object.fromEntries(await Promise.all(sourceFiles.map(async path => [path, hash(await readFile(path))])));
const results: Array<Record<string, unknown>> = [];
const started = performance.now();

for (const [width, height] of resolutions) {
  for (const offset of offsets) {
    for (const original of createLightingReferenceScenes()) {
      const scene = {
        ...original,
        camera: {
          ...original.camera,
          aspect: width / height,
          eye: [original.camera.eye[0] + offset, original.camera.eye[1], original.camera.eye[2]] as const,
        },
      };
      const snapshot = referenceCapture(scene, width, height);
      const sceneHash = hash(JSON.stringify(scene));
      const snapshotHash = hash(
        Buffer.concat([Buffer.from(snapshot.depth.buffer), Buffer.from(snapshot.normals.buffer), Buffer.from(snapshot.radiance.buffer)]),
      );

      for (const probe of scene.probes) {
        const [u, v] = referenceProject(scene.camera, probe.position);
        const x = Math.floor(u * width);
        const y = Math.floor(v * height);
        const receiver = referencePixel(snapshot, x, y);
        assert(receiver !== null, `${scene.name}/${probe.name}: expected captured receiver.`);
        const reference = referenceDiffuse(scene.surfaces, receiver.position, receiver.normal, samples, 6);
        const magnitude = reference.incoming.reduce((sum, value) => sum + value, 0);

        for (const rays of rayCounts) {
          const settings = { radius: 6, thickness: 0.15, rays, steps: 128, slices: 6 };
          const estimate = referenceProjectedRayModel(snapshot, x, y, settings);
          const absoluteError = estimate.incoming.map((value, channel) => Math.abs(value - reference.incoming[channel]));
          assert(estimate.incoming.every(value => Number.isFinite(value) && value >= 0));
          assert(estimate.visibility >= 0 && estimate.visibility <= 1);
          results.push({
            scene: scene.name,
            sceneHash,
            snapshotHash,
            captureResolution: [width, height],
            cameraOffset: offset,
            probe: probe.name,
            pixel: [x, y],
            position: receiver.position,
            settings,
            reference,
            estimate,
            absoluteError,
            relativeL1Error: magnitude === 0 ? null : absoluteError.reduce((sum, value) => sum + value, 0) / magnitude,
            limitation: scene.limitation,
          });
        }
      }
    }
  }
}

const document = {
  schemaVersion: 1,
  source: {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0,
    sourceHashes,
  },
  measurement: {
    kind: 'independent-cpu-transport-reference-and-projected-ray-model-sweep',
    gpuMeasurements: false,
    hardwareQualification: false,
    referenceSamples: samples,
    cpuElapsedMs: performance.now() - started,
    cpuTimingBoundary: 'One diagnostic execution including capture and reference tracing; not a runtime benchmark.',
    cameraMotion: 'Discrete camera offsets; this is not a native motion recording or temporal visual acceptance.',
    coordinateSystem: 'Top-left capture UV; world-space normals; positive linear camera depth.',
  },
  results,
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(document, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ output, comparisons: results.length, gpuPerformanceQualified: false })}\n`);
