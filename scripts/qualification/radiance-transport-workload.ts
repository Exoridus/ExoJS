/** Matched CPU preparation diagnostic. No GPU device or application frame is measured. */
import assert from 'node:assert/strict';

import { Color } from '@codexo/exojs';
import { type Light, PointLight } from '@codexo/exojs/lighting/2d';
import { Rectangle } from '@codexo/exojs/math';
import { type DataTexture, type TextureFormat } from '@codexo/exojs/rendering';

import { summarizeVfxSamples } from './vfx-performance-report.ts';

interface TransportOwner {
  readonly segments: DataTexture<TextureFormat.Rgba32F>;
  readonly emitters: DataTexture<TextureFormat.Rgba32F>;
  readonly cells: DataTexture<TextureFormat.Rgba32F>;
  readonly indices: DataTexture<TextureFormat.Rgba32F>;
  readonly indexRebuilt?: boolean;
  readonly grid: {
    readonly originX: number;
    readonly originY: number;
    readonly cellSize: number;
    readonly width: number;
    readonly height: number;
  };
  build(segments: Float32Array, count: number, lights: readonly Light[], bounds: Rectangle, cellSize: number): void;
  destroy(): void;
}

export interface RadianceTransportSettings {
  readonly frames: number;
  readonly warmup: number;
  readonly repeats: number;
}

type Motion = 'stationary' | 'light-color' | 'moving-lights' | 'moving-occluder' | 'moving-camera';

const textures = (owner: TransportOwner) => [owner.segments, owner.emitters, owner.cells, owner.indices] as const;

const dirtyBytes = (owner: TransportOwner): number => {
  let bytes = 0;

  for (const texture of textures(owner)) {
    const region = texture._consumeDirtyRegion();

    if (region !== null) {
      bytes += region.width * region.height * 16;
    }
  }

  return bytes;
};

const equal = (first: TransportOwner, second: TransportOwner): void => {
  assert.deepEqual(first.grid, second.grid);

  const firstTextures = textures(first);
  const secondTextures = textures(second);

  for (let table = 0; table < 4; table++) {
    const left = firstTextures[table]!;
    const right = secondTextures[table]!;

    assert.equal(left.width, right.width);
    assert.equal(left.height, right.height);

    for (let index = 0; index < left.buffer.length; index++) {
      if (!Object.is(left.buffer[index], right.buffer[index])) {
        throw new Error(`Table ${table}, float ${index} differs.`);
      }
    }
  }
};

const fixture = (boxes: number, lightCount: number) => {
  const segments = new Float32Array(boxes * 16);
  const columns = 12;

  for (let index = 0; index < boxes; index++) {
    const x = 70 + (index % columns) * 145;
    const y = 55 + Math.floor(index / columns) * (900 / Math.ceil(boxes / columns));

    segments.set([x, y, x + 36, y, x + 36, y, x + 36, y + 42, x + 36, y + 42, x, y + 42, x, y + 42, x, y], index * 16);
  }

  const original = segments.slice(0, 16);
  const lights = Array.from({ length: lightCount }, (_, index) =>
    new PointLight({ radius: 380, softness: 0.3, color: new Color(120 + (index % 4) * 30, 180, 230) }).setPosition(
      120 + ((index * 173) % 1680),
      100 + ((index * 157) % 880),
    ),
  );
  const bounds = new Rectangle(0, 0, 1920, 1080);

  return {
    segments,
    lights,
    bounds,
    cellSize: boxes * 4 > 256 ? 32 : 64,
    update(frame: number, motion: Motion): void {
      const time = frame / 60;

      if (motion === 'light-color') {
        lights[0]!.intensity = 1.5 + Math.sin(time) * 0.4;
      } else if (motion === 'moving-lights') {
        for (let index = 0; index < lights.length; index++) {
          lights[index]!.position.set(960 + Math.cos(time + index) * 600, 540 + Math.sin(time * 0.7 + index) * 350);
        }
      } else if (motion === 'moving-occluder') {
        for (let index = 0; index < 16; index++) {
          segments[index] = original[index]! + (index % 2 === 0 ? Math.sin(time) * 30 : 0);
        }
      } else if (motion === 'moving-camera') {
        bounds.x = Math.sin(time) * 40;
        bounds.y = Math.cos(time) * 20;
      }
    },
    destroy(): void {
      for (const light of lights) {
        light.destroy();
      }
    },
  };
};

/** Times only build, compares all table bytes outside its timing bracket, and records raw repeated samples. */
export const runRadianceTransportWorkload = (
  Baseline: new () => TransportOwner,
  Candidate: new () => TransportOwner,
  settings: RadianceTransportSettings,
) => {
  const results = [];

  for (const boxes of [24, 144]) {
    for (const lightCount of [1, 8, 32]) {
      for (const motion of ['stationary', 'light-color', 'moving-lights', 'moving-occluder', 'moving-camera'] as const) {
        for (let repeat = 0; repeat < settings.repeats; repeat++) {
          const owners = [new Baseline(), new Candidate()] as const;
          const fixtures = [fixture(boxes, lightCount), fixture(boxes, lightCount)] as const;
          const raw = owners.map(() => ({ cpuPrepareMs: [] as number[], bytesCommitted: [] as number[], indexRebuilds: 0 }));

          try {
            for (let frame = 0; frame < settings.warmup + settings.frames; frame++) {
              // Reverse each pair's order and the first order of successive repeats.
              const order = (frame + repeat) % 2 === 0 ? [0, 1] : [1, 0];

              for (const index of order) {
                const owner = owners[index]!;
                const scene = fixtures[index]!;

                scene.update(frame, motion);

                const start = performance.now();

                owner.build(scene.segments, boxes * 4, scene.lights, scene.bounds, scene.cellSize);

                const elapsed = performance.now() - start;
                const bytes = dirtyBytes(owner);

                if (frame >= settings.warmup) {
                  raw[index]!.cpuPrepareMs.push(elapsed);
                  raw[index]!.bytesCommitted.push(bytes);
                  raw[index]!.indexRebuilds += owner.indexRebuilt === false ? 0 : 1;
                }
              }

              equal(owners[0], owners[1]);
            }

            results.push({
              boxes,
              segments: boxes * 4,
              lights: lightCount,
              motion,
              repeat,
              worldBounds: { width: 1920, height: 1080 },
              cellSize: fixtures[0].cellSize,
              allTablesIdentical: true,
              arms: raw.map((samples, index) => ({
                name: index === 0 ? 'baseline' : 'candidate',
                cpuPrepareMs: summarizeVfxSamples(samples.cpuPrepareMs),
                bytesCommitted: summarizeVfxSamples(samples.bytesCommitted),
                persistentTableBytes: textures(owners[index]!).reduce((sum, texture) => sum + texture.buffer.byteLength, 0),
                raw: samples,
              })),
            });
          } finally {
            for (const owner of owners) {
              owner.destroy();
            }

            for (const scene of fixtures) {
              scene.destroy();
            }
          }
        }
      }
    }
  }

  return results;
};
