import { Color } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { type WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import {
  Container,
  DataTexture,
  Graphics,
  RenderingContext,
  RenderTexture,
  ShaderFilter,
  TextureFormat,
  View,
} from '@codexo/exojs/rendering';
import {
  DistortionEffectLayerType,
  DistortionField,
  DistortionPass,
  DistortionSource,
  FeedbackField,
  FluidField,
  FluidObstacle,
  FluidRenderer,
  GpuField,
  MacCormackAdvection,
  MultigridPressure,
  RefractionFilter,
  VisualEffect,
  VisualEffectInstance,
} from '@codexo/exojs/vfx';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';

import {
  referenceDivergence,
  referenceGradientMode,
  referenceNorm,
  referenceProject,
} from '../../../packages/exojs-vfx/test/fluidReference';
import seedFragment from '../fixtures/vfx-seed.frag';
import seedWgsl from '../fixtures/vfx-seed.wgsl';

type Backend = WebGl2Backend | WebGpuBackend;

/** Real renderer qualification shared unchanged by the two backend projects. */
export const registerVfxFieldTests = (name: string, create: () => Promise<Backend>): void => {
  describe(`Native VFX fields (${name})`, () => {
    let backend: Backend;
    const resources: Array<{ destroy(): void }> = [];
    const errors: string[] = [];

    const own = <T extends { destroy(): void }>(resource: T): T => {
      resources.push(resource);

      return resource;
    };

    beforeAll(async () => {
      backend = await create();
      backend.onRenderError.add(error => errors.push(error.message));
    });

    afterEach(() => {
      backend.setRenderTarget(null);

      for (const resource of resources.splice(0).reverse()) {
        resource.destroy();
      }

      expect(errors.splice(0)).toEqual([]);
    });

    afterAll(() => backend.destroy());

    const read = async (target: RenderTexture): Promise<Float32Array> => {
      backend.flush();

      // The public backend readback contract already normalizes rows to top-left.
      return backend.readPixels(target, 0, 0, target.width, target.height, 'float32');
    };

    const seedTarget = (target: RenderTexture, data: ArrayLike<number>): void => {
      const source = own(
        new DataTexture({ width: target.width, height: target.height, format: TextureFormat.Rgba32F, data: Float32Array.from(data) }),
      );
      const dummy = own(new RenderTexture(1, 1, { format: TextureFormat.Rgba16F }));
      const seed = own(new ShaderFilter({ glsl: { fragment: seedFragment }, wgsl: seedWgsl, uniforms: { uData: source } }));
      seed.apply(backend, dummy, target);
    };

    const seedField = (field: GpuField, data: ArrayLike<number>): void => {
      field.prepare(backend);
      seedTarget(field.writeTexture, data);
      field.swap();
    };

    const filled = (width: number, height: number, value: readonly number[]): Float32Array => {
      const data = new Float32Array(width * height * 4);

      for (let index = 0; index < width * height; index++) {
        data.set(value, index * 4);
      }

      return data;
    };

    const fluid = (overrides: ConstructorParameters<typeof FluidField>[0] = {}): FluidField =>
      own(
        new FluidField({
          width: 16,
          height: 16,
          bounds: { x: 0, y: 0, width: 16, height: 16 },
          pressureIterations: 128,
          velocityDissipation: 0,
          densityDissipation: 0,
          temperatureDissipation: 0,
          buoyancy: 0,
          smokeWeight: 0,
          vorticity: 0,
          ...overrides,
        }),
      );

    test('publishes signed half-float data and clears both rotating histories after resize/reset', async () => {
      const field = own(new GpuField({ width: 16, height: 16 }));
      seedField(field, filled(16, 16, [-3.25, 2.5, 6, 0.25]));
      const data = await read(field.texture);
      expect(Array.from(data.subarray(0, 4))).toEqual([-3.25, 2.5, 6, 0.25]);
      const generation = field.generation;
      field.resize(19, 13);
      field.prepare(backend);
      expect(field.generation).toBeGreaterThan(generation);
      expect((await read(field.texture)).every(value => value === 0)).toBe(true);
      field.swap();
      expect((await read(field.texture)).every(value => value === 0)).toBe(true);
      field.reset(backend);
      expect(field.ready).toBe(true);
    });

    test('sums overlapping signed distortion contributions in one pass and reuses an unchanged field', async () => {
      const field = own(new DistortionField({ width: 32, height: 32, bounds: { x: 0, y: 0, width: 64, height: 64 } }));
      const values = { kind: 'directional' as const, x: 32, y: 32, radius: 40, strength: 8, directionX: -1, directionY: 0 };
      field.add(new DistortionSource(values));
      field.render(backend);
      const one = await read(field.field.texture);
      field.add(new DistortionSource(values));
      const before = backend.stats.drawCalls;
      field.render(backend);
      expect(backend.stats.drawCalls - before).toBe(1);
      const two = await read(field.field.texture);

      for (let index = 0; index < one.length; index += 4) {
        expect(two[index]).toBeCloseTo(one[index]! * 2, 2);
        expect(two[index + 1]).toBe(0);
      }

      const revision = field.field.revision;
      const stableDraws = backend.stats.drawCalls;
      field.render(backend);
      expect(field.field.revision).toBe(revision);
      expect(backend.stats.drawCalls).toBe(stableDraws);
      expect(two[(16 * 32 + 16) * 4]).toBeLessThan(-10);
    });

    test('renders a distortion effect layer like the equivalent source and clears it when the layer completes', async () => {
      const bounds = { x: 0, y: 0, width: 64, height: 64 };
      const values = { kind: 'directional' as const, radius: 40, strength: 8, directionX: -1, directionY: 0 };
      const field = own(new DistortionField({ width: 32, height: 32, bounds }));
      const effect = new VisualEffect({
        id: 'push',
        layerTypes: [new DistortionEffectLayerType({ field })],
        timeline: [{ id: 'push', at: 0, duration: 0.1, layer: { type: 'distortion', ...values } }],
      });
      const instance = own(new VisualEffectInstance(effect, { position: { x: 32, y: 32 } }));
      instance.update(1 / 60);
      field.render(backend);
      const played = await read(field.field.texture);
      const reference = own(new DistortionField({ width: 32, height: 32, bounds }));
      reference.add(new DistortionSource({ ...values, x: 32, y: 32 }));
      reference.render(backend);

      expect(Array.from(played)).toEqual(Array.from(await read(reference.field.texture)));
      expect(played[(16 * 32 + 16) * 4]).toBeLessThan(-1);

      instance.update(0.2);
      expect(instance.state).toBe('completed');
      field.render(backend);
      const empty = own(new DistortionField({ width: 32, height: 32, bounds }));
      empty.render(backend);
      const cleared = await read(field.field.texture);
      expect(cleared[(16 * 32 + 16) * 4]).toBe(0);
      expect(Array.from(cleared)).toEqual(Array.from(await read(empty.field.texture)));
    });

    test('samples the live scalar-field gradient in domain units without a CPU copy', async () => {
      const scalar = own(new GpuField({ width: 16, height: 16, bounds: { x: 10, y: 20, width: 32, height: 48 } }));
      const values = new Float32Array(16 * 16 * 4);

      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          values[(y * 16 + x) * 4 + 1] = (x + 0.5) * 2 + (y + 0.5) * 3 * 2;
        }
      }

      seedField(scalar, values);
      const distortion = own(new DistortionField({ width: 16, height: 16, bounds: scalar.bounds }));
      distortion.setMap(scalar, { mode: 'gradient', channel: 1, strength: 3 });
      distortion.render(backend);
      const pixels = await read(distortion.field.texture);
      const index = (8 * 16 + 8) * 4;
      expect(pixels[index]).toBeCloseTo(3, 3);
      expect(pixels[index + 1]).toBeCloseTo(6, 3);
      seedField(scalar, filled(16, 16, [0, 4, 0, 0]));
      distortion.render(backend);
      expect((await read(distortion.field.texture))[index]).toBe(0);
    });

    test('preserves local distortion and camera sampling after a billion-unit world translation', async () => {
      const input = own(new RenderTexture(32, 32, { format: TextureFormat.Rgba16F }));
      const colors = new Float32Array(32 * 32 * 4);

      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          colors.set([x / 32, y / 32, 0, 1], (y * 32 + x) * 4);
        }
      }

      seedTarget(input, colors);
      const fields: Float32Array[] = [];
      const captures: Float32Array[] = [];

      for (const origin of [0, 1e9]) {
        const distortion = own(new DistortionField({ width: 32, height: 32, bounds: { x: origin, y: -origin, width: 32, height: 32 } }));
        distortion.add(new DistortionSource({ kind: 'swirl', x: origin + 11.25, y: -origin + 18.5, radius: 14, strength: 5 }));
        distortion.render(backend);
        fields.push(await read(distortion.field.texture));
        const view = own(new View(origin + 16, -origin + 16, 32, 32));
        const output = own(new RenderTexture(32, 32, { format: TextureFormat.Rgba16F }));
        own(new RefractionFilter(distortion.field, { view })).apply(backend, input, output);
        captures.push(await read(output));
      }

      expect(Array.from(fields[1]!)).toEqual(Array.from(fields[0]!));
      expect(Array.from(captures[1]!)).toEqual(Array.from(captures[0]!));
    });

    test.each([32, 64])('refraction preserves HDR/PMA and world-unit offsets at %i capture texels', async size => {
      const field = own(new GpuField({ width: 16, height: 16, bounds: { x: -128, y: -128, width: 256, height: 256 }, units: 'domain' }));
      seedField(field, filled(16, 16, [4, -2, 0, 1]));
      const input = own(new RenderTexture(size, size, { format: TextureFormat.Rgba16F }));
      const output = own(new RenderTexture(size, size, { format: TextureFormat.Rgba16F }));
      const data = new Float32Array(size * size * 4);

      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          data.set([x / size, y / size, 2, 0.5], (y * size + x) * 4);
        }
      }

      seedTarget(input, data);
      const view = own(new View(16, 16, 32, 32));
      const filter = own(new RefractionFilter(field, { view }));
      filter.apply(backend, input, output);
      const actual = await read(output);
      const index = ((size / 2) * size + size / 2) * 4;
      expect(actual[index]).toBeCloseTo(0.625, 3);
      expect(actual[index + 1]).toBeCloseTo(0.4375, 3);
      expect(actual[index + 2]).toBe(2);
      expect(actual[index + 3]).toBe(0.5);
      expect(actual[3]).toBe(0);
    });

    test('rotates displacement with the camera and rounds fractional viewports to captured texels', async () => {
      const field = own(new GpuField({ width: 16, height: 16, bounds: { x: -128, y: -128, width: 256, height: 256 }, units: 'domain' }));
      seedField(field, filled(16, 16, [4, 0, 0, 1]));
      const size = 33;
      const input = own(new RenderTexture(size, size, { format: TextureFormat.Rgba16F }));
      const output = own(new RenderTexture(size, size, { format: TextureFormat.Rgba16F }));
      const data = new Float32Array(size * size * 4);

      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          data.set([x / size, y / size, 0, 1], (y * size + x) * 4);
        }
      }

      seedTarget(input, data);
      const view = own(new View(16, 16, 32, 32));
      view.setRotation(90);
      view.viewport = new Rectangle(0.13, 0.07, 0.63, 0.79);
      const filter = own(new RefractionFilter(field, { view }));
      filter.apply(backend, input, output);
      const actual = await read(output);
      const index = (16 * size + 16) * 4;
      expect(actual[index]).toBeCloseTo(16 / 33, 3);
      expect(actual[index + 1]).toBeCloseTo((16 - (4 * 26) / 32) / 33, 3);
    });

    test('preserves straight chromatic color under varying premultiplied coverage', async () => {
      const field = own(new GpuField({ width: 16, height: 16, bounds: { x: 0, y: 0, width: 32, height: 32 }, units: 'domain' }));
      seedField(field, filled(16, 16, [4, 0, 0.25, 1]));
      const input = own(new RenderTexture(32, 32, { format: TextureFormat.Rgba16F }));
      const output = own(new RenderTexture(32, 32, { format: TextureFormat.Rgba16F }));
      const colors = new Float32Array(32 * 32 * 4);

      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          const alpha = x / 64;
          colors.set([alpha / 4, alpha * 1.5, alpha * 2, alpha], (y * 32 + x) * 4);
        }
      }

      seedTarget(input, colors);
      own(new RefractionFilter(field, { chromatic: 0.25 })).apply(backend, input, output);
      const result = await read(output);
      const index = (16 * 32 + 16) * 4;
      const coverage = 20 / 64;
      expect(result[index + 3]).toBe(coverage);
      expect(result[index]).toBeCloseTo(coverage / 4, 3);
      expect(result[index + 1]).toBeCloseTo(coverage * 1.5, 3);
      expect(result[index + 2]).toBeCloseTo(coverage * 2, 3);
      expect(Array.from(result.subarray((16 * 32 + 31) * 4, (16 * 32 + 32) * 4))).toEqual([0, 0, 0, 0]);
    });

    test('keeps foreground outside the explicit distortion capture and reuses its targets', async () => {
      const target = own(new RenderTexture(64, 64, { format: TextureFormat.Rgba16F }));
      backend.setRenderTarget(target).setView(target.view).clear(Color.black);
      const context = own(new RenderingContext(backend));
      const field = own(new GpuField({ width: 16, height: 16, bounds: { x: 0, y: 0, width: 64, height: 64 }, units: 'domain' }));
      seedField(field, filled(16, 16, [8, 0, 0, 1]));
      const background = own(new Container());
      const red = new Graphics();
      red.fillColor = Color.red;
      red.drawRectangle(32, 0, 4, 64);
      background.addChild(red);
      const pass = own(new DistortionPass(background, field));
      const foreground = own(new Graphics());
      foreground.fillColor = Color.green;
      foreground.drawRectangle(32, 24, 4, 8);
      pass.execute(context);
      const output = pass.texture;
      pass.execute(context);
      expect(pass.texture).toBe(output);
      context.render(foreground);
      const data = await read(target);
      expect(data[(12 * 64 + 25) * 4]).toBeGreaterThan(0.9);
      expect(data[(12 * 64 + 33) * 4]).toBeLessThan(0.01);
      expect(data[(27 * 64 + 33) * 4 + 1]).toBeGreaterThan(0.2);
      expect(pass.memoryBytes).toBe(64 * 64 * 16);
      pass.destroy();
      expect(field.destroyed).toBe(false);
      expect(background.destroyed).toBe(false);
    });

    test('refracts native capture masks and refreshes the presentation frame after target resize', async () => {
      const target = own(new RenderTexture(32, 32, { format: TextureFormat.Rgba16F }));
      backend.setRenderTarget(target).setView(target.view).clear(Color.transparentBlack);
      const context = own(new RenderingContext(backend));
      const field = own(new GpuField({ width: 16, height: 16, bounds: { x: 0, y: 0, width: 64, height: 64 }, units: 'domain' }));
      seedField(field, filled(16, 16, [4, 0, 0, 1]));
      const background = own(new Container());
      background.mask = new Rectangle(8, 8, 48, 48);
      const red = new Graphics();
      red.fillColor = Color.red;
      red.drawRectangle(0, 0, 64, 64);
      background.addChild(red);
      const pass = own(new DistortionPass(background, field, { view: target.view }));
      pass.execute(context);
      // Finish the old frame before mutating a target referenced by queued draws.
      backend.flush();
      const output = pass.texture;
      target.setSize(64, 64);
      backend.setRenderTarget(target).setView(target.view).clear(Color.transparentBlack);
      pass.execute(context);
      expect(pass.texture).toBe(output);
      const data = await read(target);
      // The captured mask moves with its captured color; the enlarged output's
      // lower half must not retain the old 32-texel sprite frame.
      expect(data[(48 * 64 + 48) * 4]).toBeGreaterThan(0.9);
      expect(data[(16 * 64 + 5) * 4]).toBeGreaterThan(0.9);
      expect(data[(16 * 64 + 1) * 4 + 3]).toBe(0);
      expect(data[(60 * 64 + 48) * 4 + 3]).toBe(0);
    });

    test('keeps the native density diagnostic independent of presentation detail and time', async () => {
      const simulation = fluid();
      seedField(simulation.scalars, filled(16, 16, [1, 0, 0, 1]));
      const renderer = own(new FluidRenderer(simulation, { mode: 'density', detail: 1, resolution: 1 }));
      const target = own(new RenderTexture(16, 16, { format: TextureFormat.Rgba16F }));
      const context = own(new RenderingContext(backend));

      context.view = target.view;
      const expected = 1 - Math.exp(-1);
      const outputs: Float32Array[] = [];

      for (const time of [0, 13.7]) {
        backend.setRenderTarget(target).setView(target.view).clear(Color.transparentBlack);
        renderer.time = time;
        renderer.render(context);
        const values = await read(target);

        for (let index = 0; index < values.length; index += 4) {
          // One RGBA16F presentation store and native sprite composition.
          expect(Math.abs(values[index]! - expected)).toBeLessThan(0.001);
          expect(values[index + 1]).toBe(values[index]);
          expect(values[index + 2]).toBe(values[index]);
          expect(values[index + 3]).toBe(1);
        }

        outputs.push(values);
      }

      expect(Array.from(outputs[1]!)).toEqual(Array.from(outputs[0]!));
    });

    test('does not manufacture wall curl from a curl-free MAC gradient', async () => {
      const simulation = fluid({ pressureIterations: 4, maxVelocity: 4 });
      const initial = referenceGradientMode({ width: 16, height: 16 }, 1, 0);
      seedField(simulation.velocity, initial);
      simulation.project(backend);
      const diagnostics = await read(simulation.diagnosticsField.texture);
      let maximum = 0;

      for (let index = 1; index < diagnostics.length; index += 4) {
        maximum = Math.max(maximum, Math.abs(diagnostics[index]!));
      }

      // Discrete gradients have zero curl even before pressure convergence.
      // Half-float velocity stores permit a small derivative roundoff residue.
      expect(maximum).toBeLessThan(0.002);
    });

    test.each(['outer', 'obstacle'] as const)('preserves constant tangential flow next to a free-slip %s wall', async boundary => {
      const simulation = fluid({ pressureIterations: 4, fixedStep: 1 / 20 });
      const obstacle = boundary === 'obstacle';

      if (obstacle) {
        simulation.addObstacle(new FluidObstacle({ kind: 'box', x: 8, y: 8, width: 16, height: 4 }));
      }

      seedField(simulation.velocity, filled(16, 16, [2, obstacle ? -0.25 : 0.25, 0, 1]));
      simulation.simulate(backend, 1 / 20);
      const velocity = await read(simulation.velocity.texture);
      const y = obstacle ? 5 : 0;

      // The short backtrace enters a tangential ghost donor. The pressure
      // stencil cannot reach either vertical wall from these interior columns.
      for (let x = 6; x <= 9; x++) {
        expect(Math.abs(velocity[(y * 16 + x) * 4]! - 2)).toBeLessThan(0.003);
      }
    });

    test('projects a manufactured MAC gradient against an independent dense finite-volume solution', async () => {
      const domain = { width: 16, height: 16, extentX: 16, extentY: 24 };
      const simulation = fluid({ bounds: { x: 0, y: 0, width: 16, height: 24 } });
      const initial = referenceGradientMode(domain, 4, 3);
      const expected = referenceProject(domain, initial);
      seedField(simulation.velocity, initial);
      simulation.project(backend);
      const actual = await read(simulation.velocity.texture);
      const originalNorm = referenceNorm(referenceDivergence(domain, initial));
      const residual = referenceNorm(referenceDivergence(domain, actual));
      expect(residual / originalNorm).toBeLessThan(0.025);
      let error = 0;

      for (let index = 0; index < actual.length; index += 4) {
        error = Math.max(error, Math.abs(actual[index]! - expected[index]!), Math.abs(actual[index + 1]! - expected[index + 1]!));
      }

      expect(error).toBeLessThan(0.015);
      expect(simulation.stats.simulationTime).toBe(0);
    });

    test('reports a finite residual for a slow pressure mode instead of pretending bounded Jacobi is exact', async () => {
      const domain = { width: 16, height: 16 };
      const simulation = fluid({ pressureIterations: 16 });
      const initial = referenceGradientMode(domain, 1, 1);
      seedField(simulation.velocity, initial);
      simulation.project(backend);
      const actual = await read(simulation.velocity.texture);
      const ratio = referenceNorm(referenceDivergence(domain, actual)) / referenceNorm(referenceDivergence(domain, initial));
      expect(ratio).toBeGreaterThan(0.3);
      expect(ratio).toBeLessThan(1);
    });

    const divergenceNorm = async (simulation: FluidField): Promise<number> => {
      const diagnostics = await read(simulation.diagnosticsField.texture);
      let sum = 0;

      for (let index = 0; index < diagnostics.length; index += 4) {
        sum += diagnostics[index]! ** 2;
      }

      return Math.sqrt(sum);
    };

    test('reaches a lower multigrid divergence residual than Jacobi at no more passes', async () => {
      // A slow global pressure mode plus detail, around a raster obstacle; slow modes dominate Jacobi's error.
      const size = 32;
      const domain = { width: size, height: size };
      const slow = referenceGradientMode(domain, 1, 1);
      const detail = referenceGradientMode(domain, 5, 3);
      const initial = slow.map((value, index) => value + 0.3 * detail[index]!);

      const project = async (pressureSolver: MultigridPressure | null, pressureIterations = 4) => {
        const simulation = fluid({
          width: size,
          height: size,
          bounds: { x: 0, y: 0, width: size, height: size },
          pressureIterations,
          pressureSolver,
        });
        simulation.addObstacle(new FluidObstacle({ kind: 'box', x: 20, y: 12, width: 4, height: 10 }));
        seedField(simulation.velocity, initial);
        simulation.project(backend);

        return { residual: await divergenceNorm(simulation), passes: simulation.stats.lastPasses };
      };

      const unprojected = await project(null);

      // Measured ratios are about 0.6, 0.18 and 0.043 of the equal-pass Jacobi residual on both backends.
      for (const [cycles, ratio] of [
        [1, 0.75],
        [2, 0.25],
        [4, 0.1],
      ] as const) {
        const multigrid = await project(new MultigridPressure({ cycles }));
        // Same initialization and fixed passes: the unprojected run has four Jacobi sweeps.
        const jacobi = await project(null, multigrid.passes - unprojected.passes + 4);

        expect(multigrid.passes).toBe(jacobi.passes);
        expect(multigrid.residual).toBeLessThan(jacobi.residual * ratio);

        if (cycles === 4) {
          expect(multigrid.residual).toBeLessThan(unprojected.residual * 0.02);
        }
      }
    });

    test('agrees with the dense reference and converged Jacobi around an obstacle on anisotropic cells', async () => {
      const domain = { width: 16, height: 16, extentX: 16, extentY: 24 };
      const obstacle = new FluidObstacle({ kind: 'box', x: 9, y: 12, width: 4, height: 6 });
      const initial = referenceGradientMode(domain, 4, 3);

      const run = async (pressureSolver: MultigridPressure | null) => {
        const simulation = fluid({ bounds: { x: 0, y: 0, width: 16, height: 24 }, pressureSolver });
        simulation.addObstacle(obstacle);
        seedField(simulation.velocity, initial);
        simulation.project(backend);
        const obstacles = await read(simulation.obstacleField.texture);

        return {
          velocity: await read(simulation.velocity.texture),
          solids: Array.from({ length: 256 }, (_, cell) => obstacles[cell * 4]!),
        };
      };

      const jacobi = await run(null);
      const multigrid = await run(new MultigridPressure({ cycles: 4 }));
      const expected = referenceProject({ ...domain, solids: multigrid.solids }, initial);
      let reference = 0;
      let converged = 0;
      let jacobiReference = 0;

      for (let index = 0; index < expected.length; index += 4) {
        for (const channel of [index, index + 1]) {
          reference = Math.max(reference, Math.abs(multigrid.velocity[channel]! - expected[channel]!));
          converged = Math.max(converged, Math.abs(multigrid.velocity[channel]! - jacobi.velocity[channel]!));
          jacobiReference = Math.max(jacobiReference, Math.abs(jacobi.velocity[channel]! - expected[channel]!));
        }
      }

      // Jacobi converges on this short mode (about 0.003 from the reference); multigrid matches both.
      expect(multigrid.solids.some(Boolean)).toBe(true);
      expect(jacobiReference).toBeLessThan(0.006);
      expect(reference).toBeLessThan(0.005);
      expect(converged).toBeLessThan(0.008);
    });

    test('agrees with the dense reference on an odd, non-square grid whose coarse levels round up', async () => {
      const domain = { width: 33, height: 17, extentX: 33, extentY: 17 };
      const obstacle = new FluidObstacle({ kind: 'box', x: 20, y: 8, width: 5, height: 5 });
      const initial = referenceGradientMode(domain, 4, 3);

      const run = async (pressureSolver: MultigridPressure | null) => {
        const simulation = fluid({ width: 33, height: 17, bounds: { x: 0, y: 0, width: 33, height: 17 }, pressureSolver });
        simulation.addObstacle(obstacle);
        seedField(simulation.velocity, initial);
        simulation.project(backend);
        const obstacles = await read(simulation.obstacleField.texture);

        return {
          velocity: await read(simulation.velocity.texture),
          solids: Array.from({ length: 561 }, (_, cell) => obstacles[cell * 4]!),
        };
      };

      const jacobi = await run(null);
      const multigrid = await run(new MultigridPressure({ cycles: 8 }));
      const expected = referenceProject({ ...domain, solids: multigrid.solids }, initial);
      let reference = 0;
      let converged = 0;
      let jacobiReference = 0;

      for (let index = 0; index < expected.length; index += 4) {
        for (const channel of [index, index + 1]) {
          reference = Math.max(reference, Math.abs(multigrid.velocity[channel]! - expected[channel]!));
          converged = Math.max(converged, Math.abs(multigrid.velocity[channel]! - jacobi.velocity[channel]!));
          jacobiReference = Math.max(jacobiReference, Math.abs(jacobi.velocity[channel]! - expected[channel]!));
        }
      }

      // Eight cycles: at this size four leave about 0.006 of half-float and smoothing error, so the
      // tolerance would not separate an edge-indexing mistake from slow convergence.
      expect(multigrid.solids.some(Boolean)).toBe(true);
      expect(jacobiReference).toBeLessThan(0.006);
      expect(reference).toBeLessThan(0.005);
      expect(converged).toBeLessThan(0.008);
    });

    test('decays density, heat and dye exponentially and consumes identical fixed steps at 30 and 60 Hz', async () => {
      const first = fluid({ densityDissipation: 2, temperatureDissipation: 4, pressureIterations: 4 });
      const second = fluid({ densityDissipation: 2, temperatureDissipation: 4, pressureIterations: 4 });

      for (const simulation of [first, second]) {
        seedField(simulation.scalars, filled(16, 16, [2, 3, 0, 1]));
        seedField(simulation.dye, filled(16, 16, [0.4, 0.8, 1.2, 1]));
      }

      for (let index = 0; index < 4; index++) {
        first.simulate(backend, 1 / 60);
      }

      second.simulate(backend, 1 / 30);
      second.simulate(backend, 1 / 30);
      const a = await read(first.scalars.texture);
      const b = await read(second.scalars.texture);
      expect(Array.from(a)).toEqual(Array.from(b));
      expect(a[0]).toBeCloseTo(2 * Math.exp(-2 / 15), 2);
      expect(a[1]).toBeCloseTo(3 * Math.exp(-4 / 15), 2);
      const dye = await read(first.dye.texture);
      expect(dye[2]).toBeCloseTo(1.2 * Math.exp(-2 / 15), 2);
      expect(first.stats.steps).toBe(4);
      expect(second.stats.steps).toBe(4);
    });

    test('advects an affine scalar profile along independently evaluated MAC characteristics', async () => {
      const simulation = fluid({ pressureIterations: 16, fixedStep: 1 / 20 });
      const initialVelocity = new Float32Array(16 * 16 * 4);
      const initialScalars = new Float32Array(16 * 16 * 4);

      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const index = (y * 16 + x) * 4;
          initialVelocity[index] = 8 * Math.sin((Math.PI * (x + 1)) / 16) * Math.cos((Math.PI * (y + 0.5)) / 16);
          initialVelocity[index + 1] = -8 * Math.cos((Math.PI * (x + 0.5)) / 16) * Math.sin((Math.PI * (y + 1)) / 16);
          initialScalars[index] = (x + 0.5) / 8 + (y + 0.5) / 16;
          initialScalars[index + 1] = (y + 0.5) / 8;
        }
      }

      seedField(simulation.velocity, initialVelocity);
      seedField(simulation.scalars, initialScalars);
      simulation.simulate(backend, 1 / 20);
      const velocity = await read(simulation.velocity.texture);
      const scalars = await read(simulation.scalars.texture);
      let largestTransport = 0;

      for (let y = 2; y < 14; y++) {
        for (let x = 2; x < 14; x++) {
          const index = (y * 16 + x) * 4;
          const u = (velocity[index]! + velocity[index - 4]!) / 2;
          const v = (velocity[index + 1]! + velocity[index - 16 * 4 + 1]!) / 2;
          const previousX = x + 0.5 - u / 20;
          const previousY = y + 0.5 - v / 20;
          // Linear interpolation reproduces an affine profile exactly. Only the
          // half-float stores introduce error; no production stencil is reused.
          expect(Math.abs(scalars[index]! - (previousX / 8 + previousY / 16))).toBeLessThan(0.004);
          expect(Math.abs(scalars[index + 1]! - previousY / 8)).toBeLessThan(0.003);
          largestTransport = Math.max(largestTransport, Math.abs(scalars[index]! - initialScalars[index]!));
        }
      }

      expect(largestTransport).toBeGreaterThan(0.025);
    });

    test('reduces MacCormack transport error against an RK4 characteristic reference without new extrema', async () => {
      // A steady Euler cellular flow, psi = A sin(pi x / L) sin(pi y / L), has no normal wall velocity,
      // so projection leaves it intact. The oracle traces each cell center back along the analytic
      // velocity with RK4 and samples the initial Gaussian there; no production stencil is reused.
      const size = 32;
      const amplitude = 6;
      const omega = Math.PI / size;
      const center = [10, 16];
      const sigma = 2;
      const steps = 20;
      const dt = 1 / 20;
      const bump = (x: number, y: number): number => Math.exp(-((x - center[0]!) ** 2 + (y - center[1]!) ** 2) / (2 * sigma * sigma));
      const flow = (x: number, y: number): [number, number] => [
        amplitude * Math.sin(omega * x) * Math.cos(omega * y),
        -amplitude * Math.cos(omega * x) * Math.sin(omega * y),
      ];
      const velocity = new Float32Array(size * size * 4);
      const scalars = new Float32Array(size * size * 4);

      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const index = (y * size + x) * 4;
          velocity[index] = flow(x + 1, y + 0.5)[0];
          velocity[index + 1] = flow(x + 0.5, y + 1)[1];
          scalars[index] = bump(x + 0.5, y + 0.5);
        }
      }

      const exact = new Float64Array(size * size);

      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          let px = x + 0.5;
          let py = y + 0.5;
          const h = -(steps * dt) / 200;

          for (let k = 0; k < 200; k++) {
            const [ax, ay] = flow(px, py);
            const [bx, by] = flow(px + (h / 2) * ax, py + (h / 2) * ay);
            const [cx, cy] = flow(px + (h / 2) * bx, py + (h / 2) * by);
            const [dx, dy] = flow(px + h * cx, py + h * cy);
            px += (h / 6) * (ax + 2 * bx + 2 * cx + dx);
            py += (h / 6) * (ay + 2 * by + 2 * cy + dy);
          }

          exact[y * size + x] = bump(px, py);
        }
      }

      const run = async (scheme: 'semi-lagrangian' | 'maccormack') => {
        const simulation = fluid({
          width: size,
          height: size,
          bounds: { x: 0, y: 0, width: size, height: size },
          fixedStep: dt,
          // Both schemes start from a discretely divergence-free velocity. The separate projection tests cover pressure convergence.
          pressureIterations: 32,
          advection: scheme === 'maccormack' ? new MacCormackAdvection() : null,
        });
        seedField(simulation.velocity, velocity);
        seedField(simulation.scalars, scalars);

        for (let step = 0; step < steps; step++) {
          simulation.simulate(backend, dt);
        }

        const density = await read(simulation.scalars.texture);
        let error = 0;
        let minimum = Infinity;
        let maximum = -Infinity;

        for (let y = 1; y < size - 1; y++) {
          for (let x = 1; x < size - 1; x++) {
            const value = density[(y * size + x) * 4]!;
            error += Math.abs(value - exact[y * size + x]!);
            minimum = Math.min(minimum, value);
            maximum = Math.max(maximum, value);
          }
        }

        return { error, minimum, maximum, passes: simulation.stats.lastPasses };
      };

      const semiLagrangian = await run('semi-lagrangian');
      const macCormack = await run('maccormack');

      expect(macCormack.error).toBeLessThan(semiLagrangian.error * 0.75);
      expect(macCormack.maximum).toBeLessThanOrEqual(1.001);
      expect(macCormack.minimum).toBeGreaterThanOrEqual(-0.001);
      expect(macCormack.maximum).toBeGreaterThan(semiLagrangian.maximum);
      expect(macCormack.passes).toBe(semiLagrangian.passes + 2);
    });

    test('injects one-shot amounts once across substeps and maps a translated domain correctly', async () => {
      const simulation = fluid({ bounds: { x: 100, y: -40, width: 16, height: 16 }, pressureIterations: 4 });
      simulation.impulse({ x: 108.5, y: -31.5, radius: 2, density: 2, temperature: 3, color: [0.25, 0.5, 1] });
      simulation.simulate(backend, 4 / 60);
      const density = await read(simulation.scalars.texture);
      const index = (8 * 16 + 8) * 4;
      expect(density[index]).toBe(2);
      expect(density[index + 1]).toBe(3);
      expect(density[0]).toBe(0);
      simulation.execute(backend);
      expect(simulation.stats.lastSteps).toBe(0);
      expect(simulation.stats.lastPasses).toBe(0);
      expect((await read(simulation.scalars.texture))[index]).toBe(2);
    });

    test('enforces stationary solid faces and clears scalar material inside obstacles', async () => {
      const simulation = fluid({ pressureIterations: 32 });
      const obstacle = new FluidObstacle({ kind: 'box', x: 8, y: 8, width: 2, height: 10 });
      simulation.addObstacle(obstacle);
      seedField(simulation.velocity, filled(16, 16, [1, 0.5, 0, 0]));
      seedField(simulation.scalars, filled(16, 16, [2, 1, 0, 0]));
      simulation.simulate(backend, 1 / 60);
      const velocity = await read(simulation.velocity.texture);
      const scalars = await read(simulation.scalars.texture);

      for (let y = 4; y < 12; y++) {
        expect(velocity[(y * 16 + 6) * 4]).toBe(0);
        expect(velocity[(y * 16 + 7) * 4]).toBe(0);
        expect(scalars[(y * 16 + 7) * 4]).toBe(0);
      }

      obstacle.velocityX = 2;
      obstacle.velocityY = -1;
      simulation.project(backend);
      const moving = await read(simulation.velocity.texture);
      expect(moving[(8 * 16 + 6) * 4]).toBe(2);
      expect(moving[(8 * 16 + 7) * 4]).toBe(2);
      expect(moving[(2 * 16 + 7) * 4 + 1]).toBe(-1);
    });

    test('bounds catch-up work, preserves pause, and resets device-side history on resize', async () => {
      const simulation = fluid({ pressureIterations: 4, maxSubsteps: 2 });
      simulation.impulse({ x: 8.5, y: 8.5, radius: 4, density: 1 });
      simulation.simulate(backend, 1);
      expect(simulation.stats.lastSteps).toBe(2);
      expect(simulation.stats.droppedTime).toBeCloseTo(1 - 2 / 60, 10);
      simulation.paused = true;
      const revision = simulation.scalars.revision;
      simulation.simulate(backend, 1);
      expect(simulation.scalars.revision).toBe(revision);
      simulation.resize(24, 16);
      simulation.execute(backend);
      expect((await read(simulation.scalars.texture)).every(value => value === 0)).toBe(true);
      expect(simulation.stats.memoryBytes).toBeGreaterThan(24 * 16 * 96);
    });

    test('integrates a constant feedback source against the analytic decay solution without frame-rate drift', async () => {
      const source = own(new GpuField({ width: 16, height: 16 }));
      seedField(source, filled(16, 16, [2, -1, 0.5, 0]));
      const first = own(new FeedbackField({ width: 16, height: 16, decay: 3 }));
      const second = own(new FeedbackField({ width: 16, height: 16, decay: 3 }));

      for (const history of [first, second]) {
        history.setSource(source, 2);
        seedField(history.field, filled(16, 16, [1, 1, 1, 0]));
      }

      for (let index = 0; index < 4; index++) {
        first.simulate(backend, 1 / 60);
      }

      second.simulate(backend, 1 / 30);
      second.simulate(backend, 1 / 30);
      const a = await read(first.field.texture);
      expect(Array.from(a)).toEqual(Array.from(await read(second.field.texture)));
      const decay = Math.exp((-3 * 4) / 60);
      const index = (8 * 16 + 8) * 4;
      expect(Math.abs(a[index]! - (decay + (4 * (1 - decay)) / 3))).toBeLessThan(0.004);
      expect(Math.abs(a[index + 1]! - (decay - (2 * (1 - decay)) / 3))).toBeLessThan(0.004);
      expect(first.stats.lastPasses).toBe(1);
    });

    test('advects a persistent field using live staggered velocity with separate spatial bounds', async () => {
      const velocity = own(
        new GpuField({
          width: 16,
          height: 16,
          bounds: { x: 1e9 - 8, y: -8, width: 32, height: 32 },
          layout: 'staggered',
          units: 'domain-per-second',
        }),
      );
      const velocities = new Float32Array(16 * 16 * 4);

      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          // An affine velocity profile distinguishes independent MAC face positions.
          velocities[(y * 16 + x) * 4] = -8 + (x + 1) * 2;
          velocities[(y * 16 + x) * 4 + 1] = -(-8 + (y + 1) * 2) / 2;
        }
      }

      seedField(velocity, velocities);
      const history = own(
        new FeedbackField({ width: 16, height: 16, bounds: { x: 1e9, y: 0, width: 16, height: 16 }, velocity, decay: 0 }),
      );
      const initial = new Float32Array(16 * 16 * 4);

      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          initial[(y * 16 + x) * 4] = (x + 0.5) / 4 + (y + 0.5) / 8;
        }
      }

      seedField(history.field, initial);
      history.simulate(backend, 1 / 60);
      const pixels = await read(history.field.texture);

      for (let y = 2; y < 14; y++) {
        for (let x = 2; x < 14; x++) {
          const expected = ((x + 0.5) * (1 - 1 / 60)) / 4 + ((y + 0.5) * (1 + 1 / 120)) / 8;
          expect(Math.abs(pixels[(y * 16 + x) * 4]! - expected)).toBeLessThan(0.004);
        }
      }

      seedField(velocity, filled(16, 16, [0, 0, 0, 0]));
      history.simulate(backend, 1 / 60);
      expect(Array.from(await read(history.field.texture))).toEqual(Array.from(pixels));
      expect(history.stats.memoryBytes).toBe(16 * 16 * 16);
    });
  });
};
