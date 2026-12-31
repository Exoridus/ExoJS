// @vitest-environment node
/** Spatial VFX must remain optional and usable through the installed native package. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildSync } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { runNodeCheck, typecheckConsumer } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, runsAgainstBuild } from '../support/hybrid-runtime-package';

const declarationConsumer = `
import { Color, Time } from '@codexo/exojs'; import { Container, Texture } from '@codexo/exojs/rendering';
import { Matrix4, Vector3 } from '@codexo/exojs/math'; import { Mesh3D, Node3D, SpatialRenderNode3D, UnlitMaterial3D, createBox3D } from '@codexo/exojs/rendering/3d';
import { DistortionSource3D, EffectTimeline3D, EnergyBeam3D, MorphToShape3D, ParticleColliders3D, ParticleEffectLayerType3D, ParticleShape3D, ParticleSystem3D, Ribbon3D, ShapeCorrespondence3D, SweptTrail3D, VisualEffect3D, VisualEffectInstance3D, VisualEffectSystem3D, type DistortionMode3D, type DistortionSourceOptions3D, type EffectAttachmentSource3D, type EnergyBeamOptions3D, type MorphLookup3D, type MorphToShapeOptions3D, type MorphWriteOptions3D, type ParticleCheckpoint3D, type ParticleCollisionOptions3D, type ParticleDiagnostics3D, type ParticleEffectLayer3D, type ParticleEmission3D, type ParticleGeometryOptions3D, type ParticleMeshOptions3D, type ParticlePrimitiveOptions3D, type ParticleShapeData3D, type ParticleSnapshot3D, type ParticleSubEmission3D, type ParticleSystemOptions3D, type RibbonOptions3D, type ShapeCorrespondenceData3D, type ShapeCorrespondenceOptions3D, type SweptTrailOptions3D, type VisualEffectDocument3D } from '@codexo/exojs/vfx/3d';
import { ParticleSystem, VisualEffect } from '@codexo/exojs/vfx';
import { spatialVisualEffectImport } from '@codexo/exojs/assets/formats';

const geometry = createBox3D();
const mesh = new Mesh3D(geometry, new UnlitMaterial3D());
const sampling: ParticleGeometryOptions3D = { count: 16, seed: 42, transform: new Matrix4() };
const meshSampling: ParticleMeshOptions3D = { ...sampling, space: 'world' };
const source = ParticleShape3D.fromGeometry(geometry, sampling);
const meshSource = ParticleShape3D.fromMesh(mesh, meshSampling);
const primitive: ParticlePrimitiveOptions3D = { count: 16, seed: 42, mode: 'surface' };
const target = ParticleShape3D.fromSphere(1, primitive);
export const shapeDocument: ParticleShapeData3D = source.toJSON();
const mappingOptions: ShapeCorrespondenceOptions3D = { count: 16, strategy: 'spatial', seed: 7 };
const correspondence = new ShapeCorrespondence3D(source, target, mappingOptions);
export const mappingDocument: ShapeCorrespondenceData3D = correspondence.toJSON();
const restoredMapping = ShapeCorrespondence3D.fromJSON(source, target, mappingDocument);
const morphOptions: MorphToShapeOptions3D = { duration: 2, progress: 0.5, dispersion: 0.2, blendColors: true };
const morph = new MorphToShape3D(restoredMapping, morphOptions);
export const lookup: MorphLookup3D = morph.copyLookup();
const writeOptions: MorphWriteOptions3D = { count: 16, offset: 1, stride: 4, progress: 0.5 };
morph.writePositions(new Float32Array(65), writeOptions);
export const point: Vector3 = morph.sample(42, 0.5, new Vector3());

const colliders = new ParticleColliders3D(4);
const contact: ParticleCollisionOptions3D = { response: 'bounce', restitution: 0.5, friction: 0.1 };
colliders.addPlane({ x: 0, y: 1, z: 0 }, 0, contact);
const subEmission: ParticleSubEmission3D = { trigger: 'collision', count: 2, maxDepth: 1, inheritColor: true };
const options: ParticleSystemOptions3D = {
  capacity: 16, execution: 'cpu', simulationSpace: 'local', shape: meshSource, morph, colliders,
  subEmission, acceleration: { x: 0, y: -1, z: 0 }, transparency: 'weighted', softDistance: 0.1,
};
const particles = new ParticleSystem3D(options);
export const renderNode: SpatialRenderNode3D = particles;
const root = new Node3D();
root.addChild(particles);
const emission: ParticleEmission3D = { position: { x: 1, y: 2, z: 3 }, velocity: { x: 0, y: 1, z: 0 }, emitterId: 5 };
particles.emit(4, emission);
particles.update(0);
const checkpoint: ParticleCheckpoint3D = particles.captureCheckpoint();
particles.restoreCheckpoint(checkpoint);
checkpoint.destroy();
export const snapshots: Promise<readonly ParticleSnapshot3D[]> = particles.readParticles();
export const diagnostics: Promise<ParticleDiagnostics3D> = particles.readDiagnostics();

const ribbonOptions: RibbonOptions3D = { capacity: 4, thickness: 0.1, color: new Color(0x80ffff) };
const ribbon = new Ribbon3D(ribbonOptions).setPath([{ x: 0, y: 0, z: 0 }, { x: 1, y: 2, z: 3 }]);
const trailOptions: SweptTrailOptions3D = { capacity: 4, duration: 1 };
const trail = new SweptTrail3D(trailOptions);
trail.update(Time.seconds(0.1));
trail.sample({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
const beamOptions: EnergyBeamOptions3D = { segments: 4, amplitude: 0.1, seed: 7 };
const beam = new EnergyBeam3D(beamOptions).connectAttachments(root, mesh);
export const nativeMeshes: readonly Mesh3D[] = [ribbon, trail, beam];
const mode: DistortionMode3D = 'shockwave';
const distortionOptions: DistortionSourceOptions3D = { radius: 1, strength: 0.02, mode, opacity: 0.5 };
const distortion = new DistortionSource3D(distortionOptions);
distortion.update(0.1);
root.addChild(distortion);

const layer: ParticleEffectLayer3D = {
  type: 'particles3d', capacity: 16, execution: 'cpu', burst: 4,
  velocity: { x: 0, y: 1, z: 0 }, events: { impact: 2 },
};
const timeline = new EffectTimeline3D<'intensity' | 'enabled'>().at(0, layer, {
  id: 'particles', duration: 1, position: { x: 1, y: 0, z: 0 },
  bindings: [{ parameter: 'intensity', property: 'rate' }],
});
const definition = new VisualEffect3D({
  id: 'spatial-package-fixture',
  parameters: { intensity: { type: 'number', default: 1 }, enabled: { type: 'boolean', default: true } },
  layerTypes: [new ParticleEffectLayerType3D()],
  timeline,
});
export const document: VisualEffectDocument3D = definition.toJSON();
export const dimension: '3d' = definition.dimension;
const effects = new VisualEffectSystem3D({ root, capacity: 4 });
const attachment: EffectAttachmentSource3D = { getNode: () => mesh };
const instance = effects.play(definition, {
  position: { x: 1, y: 2, z: 3 }, parameters: { intensity: 2, enabled: false }, attachment,
});
export const instanceNode: Node3D = instance;
export const intensity: number = instance.parameters.intensity;
export const enabled: boolean = instance.parameters.enabled;
instance.setParameters({ intensity: 0.5 });
instance.trigger('impact');
effects.update(Time.seconds(0.1));
instance.stop();
effects.destroy();
export const generatedRuntime: string = spatialVisualEffectImport.runtime.module;

// Dimensional and typed-parameter constraints must survive declaration rewriting.
// @ts-expect-error Spatial velocity always has three coordinates.
new ParticleSystem3D({ capacity: 4, velocity: { x: 0, y: 1 } });
// @ts-expect-error Spatial play positions always have three coordinates.
effects.play(definition, { position: { x: 0, y: 0 } });
// @ts-expect-error The shared timeline preserves explicit spatial positions.
timeline.at(0, layer, { id: 'invalid', duration: 1, position: { x: 0, y: 0 } });
// @ts-expect-error A 2D container cannot own native spatial playback.
new VisualEffectSystem3D({ root: new Container() });
// @ts-expect-error Native 2D particles cannot be inserted into the spatial hierarchy.
root.addChild(new ParticleSystem(Texture.empty, { capacity: 4 }));
// @ts-expect-error A 2D effect cannot be implicitly promoted to a spatial instance.
new VisualEffectInstance3D(new VisualEffect({ id: 'planar', timeline: [] }));
// @ts-expect-error Parameter values preserve their inferred number type.
instance.setParameters({ intensity: 'bright' });
// @ts-expect-error Authored parameter names are a closed set.
instance.setParameters({ unknown: 1 });

type PublicVfx = typeof import('@codexo/exojs/vfx/3d');
export const privateCpu: 'CpuParticlePopulation3D' extends keyof PublicVfx ? true : false = false;
export const privateGpu: 'GpuParticlePopulation3D' extends keyof PublicVfx ? true : false = false;
export const privateRenderer: 'ParticleRenderer3D' extends keyof PublicVfx ? true : false = false;
// @ts-expect-error Installed exports do not expose internal execution modules.
import { CpuParticlePopulation3D } from '@codexo/exojs/dist/esm/vfx/3d/CpuParticlePopulation3D.js';
void CpuParticlePopulation3D;
`;

const runtimeConsumer = `
import assert from 'node:assert/strict';
import { Texture } from '@codexo/exojs/rendering';
import { Mesh3D, Node3D, SpatialRenderNode3D } from '@codexo/exojs/rendering/3d';
const legacy = await import(new URL('./node_modules/@codexo/exojs/dist/esm/vfx/particles/index.js', import.meta.url));
import * as planarVfx from '@codexo/exojs/vfx';
import * as vfx from '@codexo/exojs/vfx/3d';
import { spatialVisualEffectImport } from '@codexo/exojs/assets/formats';

for (const [name, value] of Object.entries(legacy)) assert.equal(planarVfx[name], value, 'canonical 2D export: ' + name);
assert.equal(planarVfx.ParticleSystem.rendererBinding, legacy.ParticleSystem.rendererBinding);
const planar = new planarVfx.ParticleSystem(Texture.empty, { capacity: 2 });
assert.ok(planar instanceof legacy.ParticleSystem);
planar.destroy();

const source = vfx.ParticleShape3D.fromPoint({ x: 1, y: 2, z: 3 }, 4);
const target = vfx.ParticleShape3D.fromPoint({ x: -1, y: 2, z: 4 }, 4);
const correspondence = new vfx.ShapeCorrespondence3D(source, target, { strategy: 'index' });
assert.deepEqual(vfx.ParticleShape3D.fromJSON(source.toJSON()).toJSON(), source.toJSON());
assert.deepEqual(vfx.ShapeCorrespondence3D.fromJSON(source, target, correspondence.toJSON()).toJSON(), correspondence.toJSON());
const morph = new vfx.MorphToShape3D(correspondence, { progress: 0 });
const system = new vfx.ParticleSystem3D({ capacity: 8, execution: 'cpu', lifetime: 2, morph });
assert.ok(system instanceof SpatialRenderNode3D);
assert.ok(system instanceof Node3D);
let checkpoint;
try {
  system.emit(4, { seed: 7 });
  system.update(0);
  const initial = await system.readParticles();
  assert.equal(initial.length, 4);
  for (const particle of initial) assert.deepEqual(particle.position, [1, 2, 3]);
  morph.progress = 1;
  system.update(0);
  const assembled = await system.readParticles();
  for (const particle of assembled) assert.deepEqual(particle.position, [-1, 2, 4]);
  checkpoint = system.captureCheckpoint();
  assert.ok(checkpoint instanceof vfx.ParticleCheckpoint3D);
  system.update(0.25);
  system.restoreCheckpoint(checkpoint);
  assert.deepEqual(await system.readParticles(), assembled);
  assert.equal((await system.readDiagnostics()).counterOverflowed, false);
} finally {
  checkpoint?.destroy();
  system.destroy();
}

const ribbon = new vfx.Ribbon3D({ capacity: 4 });
const trail = new vfx.SweptTrail3D({ capacity: 4 });
const beam = new vfx.EnergyBeam3D({ segments: 4 });
const distortion = new vfx.DistortionSource3D({ mode: 'shockwave', radius: 1 });
const effect = new vfx.VisualEffect3D({ id: 'installed-spatial', timeline: [] });
const instance = new vfx.VisualEffectInstance3D(effect);
try {
  for (const mesh of [ribbon, trail, beam]) assert.ok(mesh instanceof Mesh3D);
  assert.ok(distortion instanceof SpatialRenderNode3D);
  assert.ok(instance instanceof Node3D);
  assert.equal(effect.toJSON().dimension, '3d');
  assert.equal(typeof vfx.VisualEffect3D.assetType, 'object');
  assert.equal(spatialVisualEffectImport.runtime.module, '@codexo/exojs/vfx/3d');
  assert.equal(spatialVisualEffectImport.runtime.name, 'VisualEffect3D');
} finally {
  for (const owned of [ribbon, trail, beam, distortion, instance]) owned.destroy();
}
console.log('installed-spatial-vfx: passed');
`;

describe.runIf(
  runsAgainstBuild([
    'dist/esm/rendering/3d/index.js',
    'dist/esm/vfx/index.js',
    'dist/esm/vfx/index.d.ts',
    'dist/esm/vfx/3d/ParticleSystem3D.js',
  ]),
)('installed spatial VFX package', () => {
  let consumer: InstalledConsumer;

  beforeAll(() => {
    consumer = installHybridConsumer();
  }, 180_000);
  afterAll(() => consumer?.dispose());

  const emittedModules = (name: string, source: string): string[] => {
    const entry = join(consumer.dir, `${name}.mjs`);
    writeFileSync(entry, source);
    const result = buildSync({
      absWorkingDir: consumer.dir,
      entryPoints: [entry],
      outfile: join(consumer.dir, `${name}.bundle.js`),
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'browser',
      write: false,
      metafile: true,
    });

    // Parsed modules can be fully removed; only emitted bytes demonstrate a retained dependency.
    return Object.values(result.metafile.outputs)
      .flatMap(output => Object.entries(output.inputs))
      .filter(([, value]) => value.bytesInOutput > 0)
      .map(([path]) => path.replaceAll('\\', '/'));
  };

  test.each(['bundler', 'nodenext'] as const)(
    'preserves explicit dimensions and advanced public APIs with %s resolution',
    resolution => {
      const check = typecheckConsumer(
        consumer.dir,
        'spatial VFX declarations',
        `spatial-vfx-${resolution}`,
        declarationConsumer,
        resolution,
      );
      expect(check.detail ?? 'ok').toBe('ok');
      expect(check.ok).toBe(true);
    },
    120_000,
  );

  test('preserves canonical 2D identity and executes native spatial classes in installed ESM', () => {
    const check = runNodeCheck(
      consumer.dir,
      'spatial VFX runtime',
      'spatial-vfx-runtime.mjs',
      runtimeConsumer,
      'installed-spatial-vfx: passed',
    );
    expect(check.detail ?? 'ok').toBe('ok');
    expect(check.ok).toBe(true);
  });

  test.each([
    ['particles', 'ParticleSystem, BurstSpawn, ApplyForce'],
    ['composition', 'VisualEffect, VisualEffectInstance, VisualEffectSystem'],
  ])('keeps Spatial and spatial GPU execution out of ordinary 2D %s', (name, exports) => {
    const modules = emittedModules(`planar-${name}`, `export { ${exports} } from '@codexo/exojs/vfx';`);
    expect(modules.length).toBeGreaterThan(0);
    expect(modules.filter(path => /\/dist\/esm\/(?:rendering\/3d\/|vfx\/3d\/)/.test(path))).toEqual([]);
    expect(modules.filter(path => /\/vfx\/composition\/[^/]*3D\.js$/.test(path))).toEqual([]);

    if (name === 'particles') {
      expect(modules.some(path => path.endsWith('/particles/ParticleSystem.js'))).toBe(true);
      expect(modules.filter(path => /\/particles\/gpu\/ParticleGpu(?:Population|Driver)\.js$/.test(path))).toEqual([]);
    }
  });

  test('keeps VFX out of ordinary Spatial consumers', () => {
    const modules = emittedModules(
      'spatial-without-vfx',
      "export { Node3D, Mesh3D, Camera3D, UnlitMaterial3D, createBox3D } from '@codexo/exojs/rendering/3d';",
    );
    expect(modules.some(path => path.endsWith('/rendering/3d/Node3D.js'))).toBe(true);
    expect(modules.filter(path => /\/dist\/esm\/(?:vfx|particles)\//.test(path))).toEqual([]);
  });

  test('keeps fluid, composition, optical effects and trails out of a minimal spatial population', () => {
    const modules = emittedModules('spatial-particles', "export { ParticleSystem3D } from '@codexo/exojs/vfx/3d';");
    expect(modules.some(path => path.endsWith('/vfx/3d/ParticleSystem3D.js'))).toBe(true);
    expect(modules.some(path => path.endsWith('/rendering/3d/Node3D.js'))).toBe(true);
    expect(modules.filter(path => /\/vfx\/(?:composition\/|3d\/(?:optical|trails)\/)/.test(path))).toEqual([]);
    expect(
      modules.filter(path =>
        /\/vfx\/(?:Fluid|GpuField|ComputePressure|MultigridPressure|MacCormack|Distortion|Refraction|Density)/.test(path),
      ),
    ).toEqual([]);
    expect(modules.filter(path => /\/dist\/esm\/(?:vfx\/particles|lighting)\//.test(path))).toEqual([]);
  });

  test('retains explicitly selected advanced capabilities through the public VFX entry', () => {
    const modules = emittedModules(
      'spatial-advanced',
      `export { ParticleSystem3D, ParticleShape3D, ShapeCorrespondence3D, MorphToShape3D, ParticleColliders3D, SweptTrail3D, Ribbon3D, EnergyBeam3D, DistortionSource3D, VisualEffect3D, VisualEffectInstance3D, VisualEffectSystem3D, ParticleEffectLayerType3D, EffectTimeline3D } from '@codexo/exojs/vfx/3d';`,
    );

    for (const name of [
      'ParticleSystem3D',
      'ParticleShape3D',
      'ShapeCorrespondence3D',
      'MorphToShape3D',
      'ParticleColliders3D',
      'SweptTrail3D',
      'Ribbon3D',
      'EnergyBeam3D',
      'DistortionSource3D',
      'VisualEffect3D',
      'VisualEffectInstance3D',
      'VisualEffectSystem3D',
      'ParticleEffectLayerType3D',
      'EffectTimeline3D',
    ]) {
      expect(modules).toContainEqual(expect.stringMatching(new RegExp(`/${name}\\.js$`)));
    }

    expect(modules.filter(path => /\/vfx\/(?:Fluid|GpuField|ComputePressure|MultigridPressure|MacCormack)/.test(path))).toEqual([]);
    expect(modules.filter(path => path.includes('/dist/esm/lighting/'))).toEqual([]);
  });

  test('keeps native rendering and population execution out of the spatial asset analyzer', () => {
    const modules = emittedModules('spatial-formats', "export { spatialVisualEffectImport } from '@codexo/exojs/assets/formats';");
    expect(modules.length).toBeGreaterThan(0);
    expect(modules.filter(path => /\/dist\/esm\/(?:rendering\/3d|vfx\/particles|lighting)\//.test(path))).toEqual([]);
    expect(
      modules.filter(path =>
        /\/vfx\/(?:3d\/|composition\/(?:VisualEffect3D|VisualEffectInstance3D|VisualEffectSystem3D)\.js$)/.test(path),
      ),
    ).toEqual([]);
  });
});
