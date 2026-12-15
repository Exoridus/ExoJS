/// <reference lib="dom" />

import type { Color, Seconds } from '@codexo/exojs';

export type ParticleFeature =
  | 'sample-pixels'
  | 'sample-path'
  | 'sample-triangles'
  | 'correspondence-index'
  | 'correspondence-spatial'
  | 'correspondence-shuffle'
  | 'cpu-integrate'
  | 'morph-update'
  | 'periodic-events'
  | 'distance-events'
  | 'particle-trail'
  | 'swept-trail';

export interface ParticleFeatureCellOptions {
  feature: ParticleFeature;
  count: number;
  repetitions: number;
}

interface Shape {
  readonly count: number;
  getX(index: number): number;
  getY(index: number): number;
  getColor(index: number): number;
}

interface Correspondence {
  readonly count: number;
  readonly source: Shape;
  readonly target: Shape;
}

interface FeatureSystem {
  readonly aliveCount: number;
  readonly simulationBackend: string;
  readonly deliveredEvents: number;
  readonly droppedEvents: number;
  readonly _storage: { readonly posX: Float32Array; readonly posY: Float32Array; readonly color: Uint32Array };
  emit(): {
    position: { set(x: number, y: number): void };
    velocity: { set(x: number, y: number): void };
    lifetime: number;
    seed: number;
  } | null;
  addUpdateModule(module: object): void;
  addEventModule(module: object): void;
  update(dt: Seconds): void;
  clearParticles(): void;
  destroy(): void;
}

interface FeatureTrail {
  readonly count: number;
  readonly data: ArrayBuffer;
  build(system: FeatureSystem, storage: FeatureSystem['_storage']): void;
}

interface FeatureSweep {
  readonly sampleCount: number;
  readonly vertexCount: number;
  readonly vertices: Float32Array;
  readonly uvs: Float32Array;
  readonly colors: Uint32Array;
  update(dt: Seconds): void;
  sample(base: { x: number; y: number }, tip: { x: number; y: number }): void;
  destroy(): void;
}

/** Structural public contracts keep tooling independent of package-private source aliases. */
interface FeatureApi {
  ParticleShape: {
    fromPixels(source: { width: number; height: number; data: Uint8Array }): Shape;
    fromPath(points: number[], options: { count: number; closed: boolean; color: number }): Shape;
    fromTriangles(vertices: number[], options: { count: number; seed: number; color: number }): Shape;
  };
  ShapeCorrespondence: new (
    source: Shape,
    target: Shape,
    options: { strategy: 'index' | 'spatial' | 'shuffle'; seed: number },
  ) => Correspondence;
  MorphToShape: new (mapping: Correspondence, options: { progress: number; dispersion: number; seed: number }) => object;
  ParticleSystem: new (options: { capacity: number; simulation: 'cpu'; render?: FeatureTrail; eventCapacity?: number }) => FeatureSystem;
  SpawnOnEvent: new (
    target: FeatureSystem,
    spawner: object,
    options: {
      trigger: { type: 'periodic'; interval: number } | { type: 'distance'; spacing: number };
      maxParticles: number;
      inherit: { velocity: number; rotation: boolean; scale: boolean; color: 'replace'; seed: boolean };
    },
  ) => object;
  BurstSpawn: new (config: { schedule: Array<{ time: number; count: number }>; lifetime: object }) => object;
  Constant: new (value: number) => object;
  Curve: new (keys: Array<{ t: number; v: number }>) => object;
  ColorGradient: new (keys: Array<{ t: number; color: Color }>) => object;
  TrailParticles: new (options: {
    points: number;
    distance: number;
    duration: number;
    width: number;
    widthCurve: object;
    colorGradient: object;
    textureLength: number;
  }) => FeatureTrail;
  SweptTrail: new (options: {
    capacity: number;
    distance: number;
    duration: number;
    widthCurve: object;
    colorGradient: object;
    textureLength: number;
  }) => FeatureSweep;
}

/** Executes only native production CPU features; no renderer or device is created. */
export const runParticleFeatureCell = async ({ feature, count, repetitions }: ParticleFeatureCellOptions) => {
  const moduleRoot = '/esm';
  const core = (await import(`${moduleRoot}/index.js`)) as typeof import('@codexo/exojs');
  const particles = (await import(`${moduleRoot}/particles/index.js`)) as FeatureApi;
  const seed = 0x71a1b00b;
  const dt = core.Time.seconds(1 / 64);
  const square = [-128, -128, 128, -128, 128, 128, -128, -128, 128, 128, -128, 128];
  const path = [0, -150, 45, -45, 150, 0, 45, 45, 0, 150, -45, 45, -150, 0, -45, -45];

  const measure = (step: () => void, inspect: () => Record<string, number>, iterations = 1, prepare?: () => void) => {
    for (let i = 0; i < Math.max(3, iterations); i++) {
      prepare?.();
      step();
    }

    const samples = [];

    for (let repeat = 0; repeat < repetitions; repeat++) {
      let elapsedMs = 0;

      if (prepare) {
        for (let i = 0; i < iterations; i++) {
          prepare();
          const start = performance.now();
          step();
          elapsedMs += performance.now() - start;
        }
      } else {
        const start = performance.now();

        for (let i = 0; i < iterations; i++) {
          step();
        }

        elapsedMs = performance.now() - start;
      }

      samples.push({ elapsedMs, iterations, perOperationMs: elapsedMs / iterations, structural: inspect() });
    }

    const sorted = samples.map(sample => sample.perOperationMs).sort((a, b) => a - b);

    return { samples, medianMs: sorted[Math.ceil(sorted.length * 0.5) - 1], p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] };
  };

  const makeShapes = () => ({
    source: particles.ParticleShape.fromTriangles(square, { count, seed, color: 0xff6040ff }),
    target: particles.ParticleShape.fromPath(path, { count, closed: true, color: 0x80ffc040 }),
  });

  const inspectShape = (shape: Shape) => {
    if (shape.count !== count || !Number.isFinite(shape.getX(count - 1))) {
      throw new Error('Invalid sampled shape.');
    }

    return {
      points: shape.count,
      firstX: shape.getX(0),
      lastX: shape.getX(count - 1),
      lastY: shape.getY(count - 1),
      lastColor: shape.getColor(count - 1),
    };
  };

  const populate = (system: FeatureSystem) => {
    for (let i = 0; i < count; i++) {
      const writer = system.emit();

      if (!writer) {
        throw new Error('Unexpected capacity rejection.');
      }

      writer.position.set(i % 128, Math.floor(i / 128));
      writer.velocity.set(128, 0);
      writer.seed = (seed + i) >>> 0;
      writer.lifetime = 1000;
    }
  };

  const style = () => ({
    widthCurve: new particles.Curve([
      { t: 0, v: 1 },
      { t: 1, v: 0.1 },
    ]),
    colorGradient: new particles.ColorGradient([
      { t: 0, color: new core.Color(255, 160, 80) },
      { t: 1, color: new core.Color(60, 80, 255, 0.2) },
    ]),
    textureLength: 16,
  });

  const sampling = () => {
    const width = Math.min(512, count);
    const height = Math.ceil(count / width);
    const pixels = new Uint8Array(width * height * 4);

    for (let i = 0; i < count; i++) {
      pixels[i * 4] = i & 255;
      pixels[i * 4 + 1] = (i >>> 8) & 255;
      pixels[i * 4 + 2] = 128;
      pixels[i * 4 + 3] = 255;
    }

    let last: Shape;
    const operation =
      feature === 'sample-pixels'
        ? () => particles.ParticleShape.fromPixels({ width, height, data: pixels })
        : feature === 'sample-path'
          ? () => particles.ParticleShape.fromPath(path, { count, closed: true, color: 0xff6040ff })
          : () => particles.ParticleShape.fromTriangles(square, { count, seed, color: 0xff6040ff });
    const result = measure(
      () => {
        last = operation();
      },
      () => inspectShape(last),
    );

    return {
      ...result,
      memory: { retainedShapeBytes: 12 * count, inputPixelBytes: feature === 'sample-pixels' ? pixels.byteLength : 0 },
      memoryFormula:
        'Shape owns Float32 xy and Uint32 color: 12*N bytes. Construction temporaries, JS objects and input geometry excluded; pixel input stated separately.',
    };
  };

  const correspondence = () => {
    const { source, target } = makeShapes();
    const strategy = feature.slice('correspondence-'.length) as 'index' | 'spatial' | 'shuffle';
    let last: Correspondence;
    const result = measure(
      () => {
        last = new particles.ShapeCorrespondence(source, target, { strategy, seed });
      },
      () => ({ ...inspectShape(last.source), targetLastX: last.target.getX(count - 1) }),
    );

    return {
      ...result,
      memory: { inputShapeBytes: 24 * count, ownedCorrespondenceBytes: 24 * count },
      memoryFormula:
        'Each correspondence owns two 12*N-byte resampled shapes. Input shapes, ordering arrays, sort scratch and constructor temporaries are separate.',
    };
  };

  const simulation = () => {
    const system = new particles.ParticleSystem({ capacity: count, simulation: 'cpu' });
    const mapping = feature === 'morph-update' ? makeShapes() : null;

    if (mapping) {
      system.addUpdateModule(
        new particles.MorphToShape(new particles.ShapeCorrespondence(mapping.source, mapping.target, { strategy: 'spatial', seed }), {
          progress: 0.375,
          dispersion: 40,
          seed,
        }),
      );
    }

    populate(system);

    try {
      const result = measure(
        () => system.update(dt),
        () => {
          if (system.aliveCount !== count || system.simulationBackend !== 'cpu') {
            throw new Error('Unexpected simulation state.');
          }

          return { alive: system.aliveCount, firstX: system._storage.posX[0]!, lastX: system._storage.posX[count - 1]! };
        },
        16,
      );
      const width = Math.min(1024, count);

      return {
        ...result,
        memory: {
          particleStorageBytes: 61 * count,
          morphTableBytes: mapping ? 24 * width * Math.ceil(count / width) : 0,
          correspondenceBytes: mapping ? 24 * count : 0,
          inputShapeBytes: mapping ? 24 * count : 0,
        },
        memoryFormula:
          'ParticleStorage numeric channels total 61*N bytes; system bookkeeping/JS objects excluded. Morph tables use 24*paddedTexels bytes; correspondence owns 24*N additional bytes, with input shapes separate.',
      };
    } finally {
      system.destroy();
    }
  };

  const events = () => {
    const eventCapacity = 256;
    const children = new particles.ParticleSystem({ capacity: eventCapacity * 2, simulation: 'cpu' });
    const parents = new particles.ParticleSystem({ capacity: count, simulation: 'cpu', eventCapacity });
    const trigger =
      feature === 'periodic-events' ? { type: 'periodic' as const, interval: 1 / 256 } : { type: 'distance' as const, spacing: 0.5 };
    parents.addEventModule(
      new particles.SpawnOnEvent(
        children,
        new particles.BurstSpawn({ schedule: [{ time: 0, count: 2 }], lifetime: new particles.Constant(4) }),
        { trigger, maxParticles: 2, inherit: { velocity: 0.5, rotation: true, scale: true, color: 'replace', seed: true } },
      ),
    );
    populate(parents);
    let dropped = 0;

    try {
      const result = measure(
        () => {
          children.clearParticles();
          const before = parents.droppedEvents;
          parents.update(dt);
          dropped = parents.droppedEvents - before;
        },
        () => {
          if (
            parents.deliveredEvents !== eventCapacity ||
            dropped !== count * 4 - eventCapacity ||
            children.aliveCount !== eventCapacity * 2
          ) {
            throw new Error('Event bounds did not match the fixture.');
          }

          return { parents: parents.aliveCount, delivered: parents.deliveredEvents, dropped, children: children.aliveCount, eventCapacity };
        },
        8,
      );

      return {
        ...result,
        memory: { observerBytes: 33 * count, particleStorageBytes: 61 * (count + eventCapacity * 2) },
        memoryFormula:
          'One event observer owns 33*N typed-array bytes. Queue is bounded to 256 snapshots; JS snapshot/wrapper allocation bytes are not estimated. Particle storage counts parent plus 512 child slots.',
      };
    } finally {
      parents.destroy();
      children.destroy();
    }
  };

  const particleTrail = () => {
    const points = 32;
    const trail = new particles.TrailParticles({ points, distance: 2, duration: 2, width: 4, ...style() });
    const system = new particles.ParticleSystem({ capacity: count, simulation: 'cpu', render: trail });
    populate(system);

    const step = () => {
      system.update(dt);
      trail.build(system, system._storage);
    };

    for (let i = 0; i < points + 4; i++) {
      step();
    }

    try {
      const result = measure(
        () => trail.build(system, system._storage),
        () => {
          if (trail.count <= 0 || trail.count > count * (2 * (points + 1) + 2)) {
            throw new Error('Invalid trail output count.');
          }

          return {
            trails: system.aliveCount,
            historyPoints: points,
            vertices: trail.count,
            activeVertexBytes: trail.count * 20,
            allocatedVertexBytes: trail.data.byteLength,
          };
        },
        16,
        () => system.update(dt),
      );

      return {
        ...result,
        memory: {
          historyAndBookkeepingBytes: 12 * count * points + 48 * count,
          pathScratchBytes: 20 * (points + 1),
          allocatedVertexBytes: trail.data.byteLength,
          particleStorageBytes: 61 * count,
        },
        memoryFormula:
          'History:12*C*P; row bookkeeping:48*C; path scratch:20*(P+1); output uses actual grow-only ArrayBuffer.byteLength. Particle storage separate. Timed builds include history recording and styled geometry; simulation advances outside each timed interval. No upload/draw.',
      };
    } finally {
      system.destroy();
    }
  };

  const sweptTrail = () => {
    const trail = new particles.SweptTrail({ capacity: count, distance: 1, duration: 8, ...style() });
    const base = { x: 0, y: 0 };
    const tip = { x: 30, y: 0 };
    let frame = 0;

    const step = () => {
      frame++;
      const angle = frame * 0.02;
      base.x = frame * 2;
      base.y = 5 * Math.sin(angle);
      tip.x = base.x + 30 * Math.cos(angle);
      tip.y = base.y + 30 * Math.sin(angle);
      trail.update(dt);
      trail.sample(base, tip);
    };

    for (let i = 0; i < count; i++) {
      step();
    }

    try {
      const result = measure(
        step,
        () => {
          if (trail.sampleCount > count || trail.vertexCount > count * 6 || trail.vertexCount === 0) {
            throw new Error('Invalid swept history bound.');
          }

          return { samples: trail.sampleCount, vertices: trail.vertexCount, activeVertexBytes: trail.vertexCount * 20 };
        },
        64,
      );

      return {
        ...result,
        memory: {
          historyAndPathBytes: (2 * count + 1) * 48,
          geometryBytes: trail.vertices.byteLength + trail.uvs.byteLength + trail.colors.byteLength,
        },
        memoryFormula:
          'History/path:48*(2*C+1); Float32 xy/uv plus Uint32 colors:120*C bytes. Mesh bookkeeping/JS objects excluded. One operation calls update+sample, including both native geometry rebuilds.',
      };
    } finally {
      trail.destroy();
    }
  };

  const result = feature.startsWith('sample-')
    ? sampling()
    : feature.startsWith('correspondence-')
      ? correspondence()
      : feature === 'cpu-integrate' || feature === 'morph-update'
        ? simulation()
        : feature.endsWith('-events')
          ? events()
          : feature === 'particle-trail'
            ? particleTrail()
            : sweptTrail();

  return { feature, count, seed, repetitions, backend: 'cpu', crossOriginIsolated: globalThis.crossOriginIsolated, ...result };
};
