import { Color } from '@codexo/exojs';
import { Matrix4 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { RenderingContext, RenderTexture, ScaleModes, Sprite, Texture, TextureRegion, WrapModes } from '@codexo/exojs/rendering';
import { TextureFormat } from '@codexo/exojs/rendering';
import { DataTexture } from '@codexo/exojs/rendering';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, test, vi } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { Geometry3D } from '#rendering/3d/Geometry3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { Node3D } from '#rendering/3d/Node3D';
import { createSpatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { SpatialShader } from '#rendering/3d/SpatialShader';
import type { SpatialRenderView } from '#rendering/3d/spatialTypes';
import { InstanceFlag } from '#rendering/3d/spatialTypes';
import { SpatialView } from '#rendering/3d/SpatialView';
import { Sprite3D } from '#rendering/3d/Sprite3D';
import { TextureArray3D } from '#rendering/3d/TextureArray3D';

type NativeBackend = WebGl2Backend | WebGpuBackend;
const size = 64;
const camera = (x = 0): Camera3D =>
  new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x, y: 0, z: 5 }, target: { x, y: 0, z: 0 }, near: 0.1, far: 20 });
const view = (value: Camera3D, x = 0, width = 1): SpatialRenderView => ({
  camera: value,
  viewport: { x, y: 0, width, height: 1 },
  clear: Color.black,
});

const environment = (): SpatialEnvironment => {
  const env = new SpatialEnvironment();
  env.shadowEnabled = false;

  return env;
};

const material = (color = 0xffffff, transparency: 'opaque' | 'sorted' | 'wboit' = 'opaque'): Material3D =>
  new Material3D({ color, unlit: true, transparency, cullMode: 'none' });

const population = (geometry: Geometry3D, surface: Material3D, z = 0, x = 0, capacity = 1): InstancedMesh3D => {
  const result = new InstancedMesh3D(geometry, surface, { initialCapacity: capacity });
  result.add({ position: { x, y: 0, z } });

  return result;
};

const pixel = async (backend: NativeBackend, target: RenderTexture, x = size / 2, y = size / 2): Promise<number[]> =>
  Array.from(await backend.readPixels(target, x, y, 1, 1));

const close = (...values: Array<{ destroy(): void }>): void => {
  for (const value of values) {
    value.destroy();
  }
};

export const rendererContracts = (name: string, create: (size: number) => Promise<NativeBackend>, available = true): void => {
  describe.skipIf(!available)(`${name} production spatial renderer`, () => {
    const run = async (body: (backend: NativeBackend) => Promise<void>): Promise<void> => {
      const backend = await create(size);

      if (backend instanceof WebGpuBackend) {
        backend.device.pushErrorScope('validation');
      }

      try {
        await body(backend);

        if (backend instanceof WebGl2Backend) {
          expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
        } else {
          expect(await backend.device.popErrorScope()).toBeNull();
        }
      } finally {
        backend.destroy();
      }
    };

    test('indexed depth, empty clear and native 2D composition share one backend safely', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
        const nearMaterial = material(0xff0000);
        const farMaterial = material(0x0000ff);
        const near = population(geometry, nearMaterial, 1);
        const far = population(geometry, farMaterial);
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const env = environment();
        const v = view(eye);
        const ui = new Sprite(Texture.white);
        ui.tint = Color.green;
        ui.width = 8;
        ui.height = 8;

        try {
          renderer.renderView(v, target, [near, far], env);
          expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
          renderer.renderView(v, target, [], env, undefined, { clear: Color.green });
          expect(await pixel(backend, target)).toEqual([0, 255, 0, 255]);
          renderer.renderView(v, target, [far], env, undefined, { clear: null });
          expect(await pixel(backend, target)).toEqual([0, 0, 255, 255]);
          backend.setRenderTarget(target);
          ui.render(backend);
          backend.flushPending();
          expect(await pixel(backend, target, 4, backend instanceof WebGl2Backend ? size - 4 : 4)).toEqual([0, 255, 0, 255]);
        } finally {
          close(ui, renderer, near, far, geometry, nearMaterial, farMaterial, target, eye);
        }
      }));

    if (name === 'WebGL2') {
      test('rebuilds persistent geometry, instance data and depth targets after context restoration', async () =>
        run(async backend => {
          if (!(backend instanceof WebGl2Backend)) {
            throw new Error('Expected the native WebGL2 backend.');
          }

          const canvas = backend.context.canvas as HTMLCanvasElement;
          const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
          const red = material(0xff0000);
          const blue = material(0x0000ff);
          const front = population(geometry, red, 1);
          const back = population(geometry, blue);
          const renderer = new SpatialRenderer(backend);
          const target = new RenderTexture(size, size, { depth: true });
          const eye = camera();
          const v = view(eye);
          const env = environment();
          const populations = [front, back];

          document.body.append(canvas);

          try {
            renderer.renderView(v, target, populations, env);
            expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);

            const extension = backend.context.getExtension('WEBGL_lose_context');
            expect(extension).not.toBeNull();
            const restored = new Promise<void>(resolve => backend.onContextRestored.once(resolve));
            extension!.loseContext();
            await restored;

            renderer.resetFrameMetrics();
            renderer.renderView(v, target, populations, env);
            expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
            expect(renderer.metrics.instanceUploadedBytes).toBeGreaterThan(0);

            renderer.resetFrameMetrics();
            renderer.renderView(v, target, populations, env);
            expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
            expect(renderer.metrics.instanceUploadedBytes).toBe(0);
          } finally {
            close(renderer, front, back, geometry, red, blue, target, eye);
            canvas.remove();
          }
        }));
    }

    test('split views keep camera uniforms and selections alive and upload no unchanged world records', async () =>
      run(async backend => {
        const geometry = createQuad3D(0.7, 1.4, { centeredY: true });
        const red = material(0xff0000);
        const blue = material(0x0000ff);
        const first = population(geometry, red, 0, -1);
        const second = population(geometry, blue, 0, 1);
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const left = camera(-1);
        const right = camera(1);
        const env = environment();

        try {
          renderer.renderView(view(left, 0, 0.5), target, [first, second], env);
          renderer.renderView(view(right, 0.5, 0.5), target, [first, second], env);
          expect(await pixel(backend, target, 16)).toEqual([255, 0, 0, 255]);
          expect(await pixel(backend, target, 48)).toEqual([0, 0, 255, 255]);
          renderer.resetFrameMetrics();
          left.position.y = 0.02;
          renderer.renderView(view(left, 0, 0.5), target, [first, second], env);
          renderer.renderView(view(right, 0.5, 0.5), target, [first, second], env);
          expect(renderer.metrics.instanceUploadedBytes).toBe(0);
          expect(await pixel(backend, target, 16)).toEqual([255, 0, 0, 255]);
          expect(await pixel(backend, target, 48)).toEqual([0, 0, 255, 255]);
        } finally {
          close(renderer, first, second, geometry, red, blue, target, left, right);
        }
      }));

    test('more than 64 groups retain distinct opaque/transparent draw controls', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const opaque = material(0xff0000);
        opaque.opacity = 0.25;
        const transparent = material(0x0000ff, 'sorted');
        transparent.opacity = 0.5;
        const layers = [population(geometry, opaque)];

        for (let index = 0; index < 130; index++) {
          const layer = population(geometry, transparent, 0, 10 + index);
          layer.frustumCulling = false;
          layers.push(layer);
        }

        const renderer = new SpatialRenderer(backend);
        const target = new RenderTexture(size, size, { depth: true });
        const eye = camera();

        try {
          renderer.renderView(view(eye), target, layers, environment());
          expect(renderer.metrics.drawCalls - renderer.metrics.clearDrawCalls).toBe(131);
          expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
        } finally {
          close(renderer, ...layers, geometry, opaque, transparent, target, eye);
        }
      }));

    test('transparency is sorted across populations and weighted fallback respects opaque depth', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const red = material(0xff0000, 'sorted');
        const blue = material(0x0000ff, 'sorted');
        red.opacity = blue.opacity = 0.5;
        const first = population(geometry, red, 0.5);
        const second = population(geometry, blue, 0);
        const green = material(0x00ff00);
        const occluder = population(geometry, green, 1);
        const renderer = new SpatialRenderer(backend);
        const fallback = new SpatialRenderer(backend, { webglWboit: 'two-pass' });
        const target = new RenderTexture(size, size, { depth: true });
        const eye = camera();
        const env = environment();

        try {
          renderer.renderView(view(eye), target, [first, second], env);
          const sorted = await pixel(backend, target);
          expect(sorted[0]).toBeGreaterThan(sorted[2]!);
          expect(sorted[0]).toBeCloseTo(128, -1);
          expect(sorted[2]).toBeCloseTo(64, -1);
          red.transparency = blue.transparency = 'wboit';
          renderer.renderView(view(eye), target, [first, second], env);
          const weighted = await pixel(backend, target);
          expect(weighted[0]).toBeGreaterThan(40);
          expect(weighted[2]).toBeGreaterThan(40);
          fallback.renderView(view(eye), target, [second, first], env);
          const reversed = await pixel(backend, target);

          for (let channel = 0; channel < 4; channel++) {
            expect(Math.abs(weighted[channel]! - reversed[channel]!)).toBeLessThanOrEqual(2);
          }

          fallback.renderView(view(eye), target, [occluder, first, second], env);
          expect(await pixel(backend, target)).toEqual([0, 255, 0, 255]);
          expect(fallback.metrics.transparencyFallback).toBe('none');
        } finally {
          close(renderer, fallback, first, second, occluder, geometry, red, blue, green, target, eye);
        }
      }));

    test(
      'small capacities, two renderer owners, sparse mutation and geometry refresh remain correct',
      async () =>
        run(async backend => {
          const geometry = createQuad3D(1.6, 1.6, { centeredY: true });
          const red = material(0xff0000);
          const first = new SpatialRenderer(backend);
          const second = new SpatialRenderer(backend);
          const eye = camera();
          const target = new RenderTexture(size, size, { depth: true });
          const env = environment();
          const matrix = new Matrix4();

          try {
            for (const capacity of [0, 1, 16, 63, 64, 65, 129]) {
              const layer = population(geometry, red, 0, 0, capacity);
              first.renderView(view(eye), target, [layer], env);
              second.renderView(view(eye), target, [layer], env);
              expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
              matrix.elements[12] = 10;
              layer.setMatrix(0, matrix);
              first.renderView(view(eye), target, [layer], env);
              matrix.elements[12] = 0;
              layer.setMatrix(0, matrix);
              second.renderView(view(eye), target, [layer], env);
              expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
              layer.destroy();
            }

            const layer = population(geometry, red);
            first.renderView(view(eye), target, [layer], env);

            for (let offset = 0; offset < geometry.vertices.length; offset += geometry.stride / 4) {
              geometry.vertices[offset]! += 10;
            }

            geometry.update();
            first.renderView(view(eye), target, [layer], env);
            expect(await pixel(backend, target)).toEqual([0, 0, 0, 255]);
            layer.destroy();
          } finally {
            close(first, second, geometry, red, target, eye);
          }
        }),
      45_000,
    );

    test('sparse storage uploads exact records and ranges crossing texture rows preserve pixels', async () =>
      run(async backend => {
        const geometry = createQuad3D(0.6, 1.4, { centeredY: true });
        const surface = material(0xff0000);
        const layer = new InstancedMesh3D(geometry, surface, { initialCapacity: 256 });

        for (let slot = 0; slot < 256; slot++) {
          layer.add({ position: { x: 10 + slot, y: 0, z: 0 } });
        }

        layer.setPositionFast(70, -0.5, 0, 0);
        layer.setPositionFast(200, 0.5, 0, 0);
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const env = environment();

        try {
          renderer.renderView(view(eye), target, [layer], env);
          renderer.resetFrameMetrics();
          layer.setColor(70, 0, 0, 1, 1);
          layer.setColor(200, 0, 1, 0, 1);
          renderer.renderView(view(eye), target, [layer], env);
          expect(await pixel(backend, target, 16)).toEqual([0, 0, 255, 255]);
          expect(await pixel(backend, target, 48)).toEqual([0, 255, 0, 255]);
          expect(renderer.metrics.instanceUploadedBytes).toBe(192);
          expect(renderer.metrics.dirtyUploadRanges).toBe(2);
          renderer.resetFrameMetrics();

          for (let slot = 62; slot < 194; slot++) {
            layer.setColor(slot, 1, 1, 1, 1);
          }

          renderer.renderView(view(eye), target, [layer], env);
          expect(await pixel(backend, target, 16)).toEqual([255, 255, 255, 255]);
          expect(await pixel(backend, target, 48)).toEqual([0, 255, 0, 255]);
          expect(renderer.metrics.instanceUploadedBytes).toBe(132 * 96);
          expect(renderer.metrics.dirtyUploadRanges).toBe(backend instanceof WebGl2Backend ? 3 : 1);
          layer.reserve(10_000);

          for (let slot = 256; slot < 10_000; slot++) {
            layer.add({ position: { x: 10 + slot, y: 0, z: 0 } });
          }

          renderer.renderView(view(eye), target, [layer], env);
          renderer.resetFrameMetrics();

          for (let slot = 0; slot < 10_000; slot += 100) {
            layer.setColor(slot, 0, 1, 1, 1);
          }

          renderer.renderView(view(eye), target, [layer], env);
          expect(await pixel(backend, target, 16)).toEqual([255, 255, 255, 255]);
          expect(await pixel(backend, target, 48)).toEqual([0, 255, 255, 255]);
          expect(renderer.metrics.instanceUploadedBytes).toBe(100 * 96);
          expect(renderer.metrics.dirtyUploadRanges).toBe(100);
        } finally {
          close(renderer, layer, geometry, surface, target, eye);
        }
      }));

    test('positive subpixel viewports stay inside target pixels for rendering and public coordinate conversion', async () =>
      run(async backend => {
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const env = environment();
        const root = new Node3D();
        const viewport = { x: 0.999, y: 0.999, width: 0.001, height: 0.001 };
        const spatial = new SpatialView(root, eye, { target, environment: env, viewport, clear: Color.blue, onDemand: true });
        const context = new RenderingContext(backend);
        const projected = new Vector3();
        // Native readPixels already presents top-left coordinates on both backends.
        const bottom = size - 1;

        try {
          renderer.renderView(view(eye), target, [], env, undefined, { clear: Color.red });
          renderer.renderView({ camera: eye, viewport, clear: Color.green }, target, [], env);
          expect(await pixel(backend, target, size - 1, bottom)).toEqual([0, 255, 0, 255]);
          expect(await pixel(backend, target, size - 2, bottom)).toEqual([255, 0, 0, 255]);
          expect(spatial.render(context)).toBe(true);
          expect(spatial.render(context)).toBe(false);
          expect(await pixel(backend, target, size - 1, bottom)).toEqual([0, 0, 255, 255]);
          expect(spatial.worldToScreen({ x: 0, y: 0, z: 0 }, projected)).toBe(true);
          expect(projected.x).toBe(size - 0.5);
          expect(projected.y).toBe(size - 0.5);
          const ray = spatial.screenToRay(size - 0.5, size - 0.5);
          expect(ray.direction.x).toBe(0);
          expect(ray.direction.y).toBe(0);
          expect(ray.direction.z).toBe(-1);
          spatial.viewport.x = spatial.viewport.y = 0;
          spatial.viewport.width = spatial.viewport.height = Number.MIN_VALUE;
          expect(spatial.render(context)).toBe(true);
          expect(await pixel(backend, target, 0, size - 1 - bottom)).toEqual([0, 0, 255, 255]);
          target.resize(1, 1);
          expect(spatial.render(context)).toBe(true);
          expect(await pixel(backend, target, 0, 0)).toEqual([0, 0, 255, 255]);
        } finally {
          close(spatial, renderer, root, target, eye);
        }
      }));

    test('custom vertex attributes and shader entries support native shadow variants', async () =>
      run(async backend => {
        const base = createQuad3D(1.8, 1.8, { centeredY: true });
        const vertices = new Float32Array(base.vertexCount * 15);

        for (let index = 0; index < base.vertexCount; index++) {
          vertices.set(base.vertices.subarray(index * 12, index * 12 + 12), index * 15);
          vertices[index * 15 + 13] = 1;
        }

        const geometry = new Geometry3D(vertices, base.indices.slice(), 'custom-green', {
          stride: 60,
          attributes: [{ location: 5, components: 3, offset: 48 }],
        });
        const sources = createSpatialShaderSources();
        sources.vertex = sources.vertex
          .replace('layout(location = 4)', 'layout(location = 5) in vec3 a_extra;\nlayout(location = 4)')
          .replace('v_color = a_color * instColor;', 'v_color = vec4(a_extra, 1.0) * instColor;');
        sources.gpu = sources.gpu
          .replace('@location(3) color: vec4<f32>,', '@location(3) color: vec4<f32>,\n  @location(5) extra: vec3<f32>,')
          .replace('out.color = in.color * inst.color;', 'out.color = vec4<f32>(in.extra, 1.0) * inst.color;');
        const surface = material();
        const shader = new SpatialShader({ ...sources, castShadow: true, weighted: true });
        surface.shader = shader;
        const layer = population(geometry, surface);
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend, { shadowMapSize: 64 });
        const eye = camera();
        const env = environment();
        env.shadowEnabled = true;
        const gl = backend instanceof WebGl2Backend ? backend.context : null;
        const parameterSpy = gl === null ? null : vi.spyOn(gl, 'getParameter');

        try {
          renderer.renderView(view(eye), target, [layer], env);
          expect(await pixel(backend, target)).toEqual([0, 255, 0, 255]);
          expect(renderer.metrics.shadowDrawCalls).toBe(1);

          if (gl !== null) {
            expect(parameterSpy?.mock.calls.filter(([parameter]) => parameter === gl.MAX_VERTEX_ATTRIBS)).toHaveLength(1);
          }

          for (let color = 0; color < 3; color++) {
            for (let index = 0; index < geometry.vertexCount; index++) {
              vertices.fill(0, index * 15 + 12, index * 15 + 15);
              vertices[index * 15 + 12 + color] = 1;
            }

            geometry.update();
            renderer.renderView(view(eye), target, [layer], env);
            const expected = [0, 0, 0, 255];
            expected[color] = 255;
            expect(await pixel(backend, target)).toEqual(expected);
          }

          if (gl !== null) {
            expect(parameterSpy?.mock.calls.filter(([parameter]) => parameter === gl.MAX_VERTEX_ATTRIBS)).toHaveLength(1);
          }
        } finally {
          parameterSpy?.mockRestore();
          close(renderer, layer, geometry, base, surface, shader, target, eye);
        }
      }));

    test('linear alpha, native numeric textures and texture-array changes use the correct sample interpretation', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const pixels = new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba32F, data: new Float32Array([1, 0, 0, 0.5]) });
        const surface = material(0xffffff, 'sorted');
        surface.texture = pixels;
        const layer = population(geometry, surface);
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const env = environment();
        const array = new TextureArray3D(1, 1, [new Uint8Array([0, 255, 0, 128])], { colorSpace: 'linear', alphaMode: 'straight' });

        try {
          renderer.renderView(view(eye), target, [layer], env);
          const numeric = await pixel(backend, target);
          expect(numeric[0]).toBeCloseTo(128, -1);
          expect(numeric[1]).toBe(0);
          layer.textureBindings = { textures: [], textureArray: array };
          renderer.renderView(view(eye), target, [layer], env);
          const green = await pixel(backend, target);
          expect(green[1]).toBeCloseTo(128, -1);
          expect(green[0]).toBe(0);
          array.updateLayer(0, new Uint8Array([0, 0, 255, 128]), { colorSpace: 'linear', alphaMode: 'straight' });
          renderer.renderView(view(eye), target, [layer], env);
          const blue = await pixel(backend, target);
          expect(blue[2]).toBeCloseTo(128, -1);
          expect(blue[1]).toBe(0);
        } finally {
          close(renderer, layer, geometry, surface, pixels, array, target, eye);
        }
      }));

    test('cutout shadows track per-slot sampling changes even when the texture and UVs are unchanged', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const receiver = new Material3D({ cullMode: 'none', specular: 0, castShadow: false });
        const cutout = new Material3D({ transparency: 'cutout', cullMode: 'none' });
        const ground = population(geometry, receiver);
        const caster = population(geometry, cutout, 1, 3);
        caster.setUvRect(0, 1.25, 0.5, 0, 0);
        const texture = new DataTexture({
          width: 2,
          height: 1,
          format: TextureFormat.Rgba8,
          data: new Uint8Array([255, 255, 255, 255, 0, 0, 0, 0]),
        });
        const sampler = {
          minFilter: ScaleModes.Nearest,
          magFilter: ScaleModes.Nearest,
          wrapS: WrapModes.Repeat,
          wrapT: WrapModes.ClampToEdge,
        } as const;
        caster.textureBindings = { textures: [texture], samplers: [sampler] };
        const eye = camera();
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend, { shadowMapSize: 128 });
        const env = environment();
        env.shadowEnabled = true;
        env.sunDirection.set(3, 0, 1);
        env.ambientIntensity = 0;
        env.sun.shadowExtent = 6;

        try {
          renderer.renderView(view(eye), target, [ground], env);
          const lit = await pixel(backend, target);
          renderer.renderView(view(eye), target, [ground, caster], env);
          const shadowed = await pixel(backend, target);
          expect(shadowed[0]).toBeLessThan(lit[0]! * 0.75);

          caster.textureBindings = { textures: [texture], samplers: [{ ...sampler, wrapS: WrapModes.ClampToEdge }] };
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [ground, caster], env);
          expect(await pixel(backend, target)).toEqual(lit);
          expect(renderer.metrics.shadowDrawCalls).toBe(1);

          caster.textureBindings = { textures: [texture], samplers: [{ ...sampler, wrapS: WrapModes.ClampToEdge }] };
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [ground, caster], env);
          expect(renderer.metrics.shadowCacheHits).toBe(1);
        } finally {
          close(renderer, ground, caster, geometry, receiver, cutout, texture, target, eye);
        }
      }));

    test('growing main visibility with shadows disabled preserves the next caster order upload', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const receiver = new Material3D({ cullMode: 'none', specular: 0, castShadow: false });
        const surface = material();
        const ground = population(geometry, receiver);
        const small = createQuad3D(0.7, 0.7, { centeredY: true });
        const casters = population(small, surface, 1, 100);
        casters.add({ position: { x: 3, y: 0, z: 1 } });

        for (let i = 0; i < 64; i++) {
          casters.add({ position: { x: 100, y: 0, z: 1 } });
        }

        const eye = camera();
        const other = camera(100);
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend, { shadowMapSize: 128 });
        const env = environment();
        env.shadowEnabled = true;
        env.sunDirection.set(3, 0, 1);
        env.ambientIntensity = 0;
        env.sun.shadowExtent = 6;

        try {
          renderer.renderView(view(eye), target, [ground, casters], env);
          const shadowed = await pixel(backend, target);
          expect(renderer.metrics.orderUploadedBytes).toBe(8);
          renderer.renderView(view(other), target, [casters], env, undefined, { shadowPass: false });
          // Force a new depth pass while retaining the same single caster in slot 1.
          env.sun.shadowTarget.y = 0.01;
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [ground, casters], env);
          expect(await pixel(backend, target)).toEqual(shadowed);
          expect(renderer.metrics.shadowDrawCalls).toBe(1);
          expect(renderer.metrics.orderUploadedBytes).toBe(4);
        } finally {
          close(renderer, ground, casters, geometry, small, receiver, surface, target, eye, other);
        }
      }));

    test('off-camera shadow casters remain in the light pass', async () =>
      run(async backend => {
        const groundGeometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const casterGeometry = createQuad3D(0.7, 0.7, { centeredY: true });
        const groundMaterial = new Material3D({ color: 0xffffff, cullMode: 'none', specular: 0, castShadow: false });
        const casterMaterial = material(0xff0000);
        const ground = population(groundGeometry, groundMaterial);
        const caster = population(casterGeometry, casterMaterial, 1, 3);
        const eye = camera();
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend, { shadowMapSize: 128 });
        const env = environment();
        env.shadowEnabled = true;
        env.sunDirection.set(3, 0, 1);
        env.sunColor = [1, 1, 1];
        env.ambientIntensity = 0;
        env.sun.shadowExtent = 6;

        try {
          renderer.renderView(view(eye), target, [ground], env);
          const lit = await pixel(backend, target);
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [ground, caster], env);
          const shadowed = await pixel(backend, target);
          expect(renderer.metrics.visibleInstances).toBe(1);
          expect(renderer.metrics.shadowDrawCalls).toBe(1);
          expect(shadowed[0]).toBeLessThan(lit[0]! * 0.75);
          expect(shadowed[0]).toBeGreaterThan(0);

          renderer.renderView(view(eye), target, [ground, caster], env, undefined, { shadowPass: false });
          env.sun.shadowTarget.y = 20;
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [ground, caster], env);
          expect(renderer.metrics.shadowDrawCalls).toBe(0);
          expect(await pixel(backend, target)).toEqual(lit);

          env.sun.shadowTarget.y = 0;
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [ground, caster], env);
          expect(renderer.metrics.shadowDrawCalls).toBe(0);
          expect(renderer.metrics.shadowCacheHits).toBe(1);
          expect(await pixel(backend, target)).toEqual(shadowed);
        } finally {
          close(renderer, ground, caster, groundGeometry, casterGeometry, groundMaterial, casterMaterial, target, eye);
        }
      }));

    test('MSAA attachment depth, mixed reflections, front culling and target resize agree', async () =>
      run(async backend => {
        const geometry = createQuad3D(0.7, 1.4, { centeredY: true });
        const surface = material(0xff0000);
        surface.cullMode = 'back';
        const layer = new InstancedMesh3D(geometry, surface);
        layer.add({ position: { x: -0.5, y: 0, z: 0 } });
        layer.add({ position: { x: 0.5, y: 0, z: 0 }, scale: { x: -1, y: 1, z: 1 } });
        const target = new RenderTexture(size, size, { depth: 'attachment' });
        target.sampleCount = 4;
        const renderer = new SpatialRenderer(backend);
        const eye = camera();

        try {
          renderer.renderView(view(eye), target, [layer], environment());
          expect(await pixel(backend, target, 16)).toEqual([255, 0, 0, 255]);
          expect(await pixel(backend, target, 48)).toEqual([255, 0, 0, 255]);
          surface.cullMode = 'front';
          renderer.renderView(view(eye), target, [layer], environment());
          expect(await pixel(backend, target, 16)).toEqual([0, 0, 0, 255]);
          expect(await pixel(backend, target, 48)).toEqual([0, 0, 0, 255]);
          target.resize(32, 48);
          target.sampleCount = 1;
          surface.cullMode = 'back';
          renderer.renderView(view(eye), target, [layer], environment());
          expect(await pixel(backend, target, 4, 24)).toEqual([255, 0, 0, 255]);
          surface.transparency = 'wboit';
          renderer.renderView(view(eye), target, [layer], environment());
          expect(renderer.metrics.transparencyFallback).toBe('no-sampled-depth');
        } finally {
          close(renderer, layer, geometry, surface, target, eye);
        }
      }));

    test('production-minified shaders compile and execute their shadow and weighted entries', async () =>
      run(async backend => {
        const sources = createSpatialShaderSources();
        const surface = material(0xff0000);
        const shader = new SpatialShader({
          vertex: stripShaderSource(sources.vertex),
          fragment: stripShaderSource(sources.fragment),
          gpu: stripShaderSource(sources.gpu),
          castShadow: true,
          weighted: true,
        });
        surface.shader = shader;
        const geometry = createQuad3D(1.8, 1.8, { centeredY: true });
        const layer = population(geometry, surface);
        const target = new RenderTexture(size, size, { depth: true });
        const eye = camera();
        const renderer = new SpatialRenderer(backend, { shadowMapSize: 64 });
        const env = environment();
        env.shadowEnabled = true;

        try {
          renderer.renderView(view(eye), target, [layer], env);
          expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
          surface.transparency = 'wboit';
          surface.opacity = 0.5;
          renderer.renderView(view(eye), target, [layer], env);
          const result = await pixel(backend, target);
          expect(result[0]).toBeCloseTo(128, -1);
          expect(result[1]).toBe(0);
        } finally {
          close(renderer, layer, geometry, surface, shader, target, eye);
        }
      }));

    test('billboard roll, texture regions and explicit shared texture tables update without geometry repacking', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.6, 0.4, { centeredY: true });
        const texture = new DataTexture({
          width: 2,
          height: 1,
          format: TextureFormat.Rgba8,
          data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]),
        });
        const surface = material();
        surface.texture = new TextureRegion(texture, { x: 0, y: 0, width: 1, height: 1 });
        const layer = new InstancedMesh3D(geometry, surface);
        layer.add({ position: { x: 0, y: 0, z: 0 }, flags: InstanceFlag.Unlit | InstanceFlag.BillboardSpherical });
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();

        try {
          renderer.renderView(view(eye), target, [layer], environment());
          expect(await pixel(backend, target, 16)).toEqual([255, 0, 0, 255]);
          surface.texture = new TextureRegion(texture, { x: 1, y: 0, width: 1, height: 1 });
          layer.setBillboardRoll(0, Math.PI / 2);
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [layer], environment());
          expect(await pixel(backend, target, 16)).toEqual([0, 0, 0, 255]);
          expect(await pixel(backend, target)).toEqual([0, 0, 255, 255]);
          expect(renderer.metrics.geometryUploadedBytes).toBe(0);
          surface.texture = null;
          renderer.renderView(view(eye), target, [layer], environment(), { textures: [texture] });
          expect(await pixel(backend, target, 32, 16)).toEqual([0, 0, 255, 255]);
        } finally {
          close(renderer, layer, geometry, surface, texture, target, eye);
        }
      }));

    test('native texture flip changes preserve region bounds and update controls without world uploads', async () =>
      run(async backend => {
        const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
        const texture = new DataTexture({
          width: 1,
          height: 4,
          format: TextureFormat.Rgba8,
          data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 0, 255]),
        });
        const surface = material();
        surface.texture = new TextureRegion(texture, { x: 0, y: 1, width: 1, height: 2 });
        const layer = population(geometry, surface);
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();

        try {
          renderer.renderView(view(eye), target, [layer], environment());
          expect(await pixel(backend, target, 32, 16)).toEqual([0, 0, 255, 255]);
          expect(await pixel(backend, target, 32, 48)).toEqual([0, 255, 0, 255]);
          texture.flipY = true;
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [layer], environment());
          expect(await pixel(backend, target, 32, 16)).toEqual([0, 255, 0, 255]);
          expect(await pixel(backend, target, 32, 48)).toEqual([0, 0, 255, 255]);
          expect(renderer.metrics.instanceUploadedBytes).toBe(0);
        } finally {
          close(renderer, layer, geometry, surface, texture, target, eye);
        }
      }));

    test('mixed reflected double-sided instances preserve independent front-face lighting', async () =>
      run(async backend => {
        const geometry = createQuad3D(0.8, 1.5, { centeredY: true });
        const surface = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none', receiveShadow: false, castShadow: false });
        const layer = new InstancedMesh3D(geometry, surface);
        layer.add({ position: { x: -0.5, y: 0, z: 0 } });
        layer.add({ position: { x: 0.5, y: 0, z: 0 }, scale: { x: -1, y: 1, z: 1 } });
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const env = environment();
        env.sunDirection.set(0, 0, 1);
        env.sunColor = [1, 1, 1];
        env.ambientIntensity = 0;

        try {
          renderer.renderView(view(eye), target, [layer], env);
          expect(await pixel(backend, target, 16)).toEqual([255, 255, 255, 255]);
          expect(await pixel(backend, target, 48)).toEqual([255, 255, 255, 255]);
          surface.transparency = 'sorted';
          renderer.renderView(view(eye), target, [layer], env);
          expect(await pixel(backend, target, 16)).toEqual([255, 255, 255, 255]);
          expect(await pixel(backend, target, 48)).toEqual([255, 255, 255, 255]);
        } finally {
          close(renderer, layer, geometry, surface, target, eye);
        }
      }));

    test('inverse-transpose normals remain correct for small non-uniform transforms', async () =>
      run(async backend => {
        const geometry = createQuad3D(16000, 8000, { centeredY: true });

        for (let offset = 0; offset < geometry.vertices.length; offset += 12) {
          geometry.vertices[offset + 3] = geometry.vertices[offset + 4] = geometry.vertices[offset + 5] = 1 / Math.sqrt(3);
        }

        geometry.update();
        const surface = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none', receiveShadow: false, castShadow: false });
        const layer = new InstancedMesh3D(geometry, surface);
        layer.add({ position: { x: 0, y: 0, z: 0 }, scale: { x: 0.0001, y: 0.0002, z: 0.0001 } });
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const env = environment();
        env.sunDirection.set(1, 0, 0);
        env.sunColor = [1, 1, 1];
        env.ambientIntensity = 0;

        try {
          renderer.renderView(view(eye), target, [layer], env);
          const result = await pixel(backend, target);
          expect(result[0]).toBeCloseTo(170, -1);
        } finally {
          close(renderer, layer, geometry, surface, target, eye);
        }
      }));

    test('all renderer-owned allocations release and resource destruction invalidates cached copies', async () =>
      run(async backend => {
        if (backend instanceof WebGl2Backend) {
          backend.bindTexture(Texture.white, 0);
        } else {
          backend.getTextureBinding(Texture.white);
        }

        const baseline = backend.resourceAccounting.liveBytes;
        const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
        const surface = material(0xff0000);
        const layer = population(geometry, surface);
        const target = new RenderTexture(size, size, { depth: true });
        const renderer = new SpatialRenderer(backend, { shadowMapSize: 64 });
        const eye = camera();
        const env = environment();
        env.shadowEnabled = true;

        try {
          renderer.renderView(view(eye), target, [layer], env);
          await pixel(backend, target);
          const allocated = renderer.metrics.gpuMemoryBytes;
          expect(allocated).toBeGreaterThan(0);
          layer.destroy();
          expect(renderer.metrics.gpuMemoryBytes).toBeLessThan(allocated);
          geometry.destroy();
          renderer.destroy();
          target.destroy();
          expect(renderer.metrics.gpuMemoryBytes).toBe(0);
          expect(backend.resourceAccounting.liveBytes).toBe(baseline);
        } finally {
          close(renderer, layer, geometry, surface, target, eye);
        }
      }));

    test(
      'custom shader destruction releases caches across renderers while shared materials remain independent',
      async () =>
        run(async backend => {
          const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
          const surface = material(0xff0000);
          const layer = population(geometry, surface);
          const target = new RenderTexture(size, size, { depth: true });
          const renderers = [new SpatialRenderer(backend, { shadowMapSize: 64 }), new SpatialRenderer(backend, { shadowMapSize: 64 })];
          const eye = camera();
          const v = view(eye);
          const env = environment();
          env.shadowEnabled = true;
          const sources = createSpatialShaderSources();
          sources.vertex = sources.vertex.replace('v_color = a_color * instColor;', 'v_color = vec4(0.0, 1.0, 0.0, 1.0);');
          sources.gpu = sources.gpu.replace('out.color = in.color * inst.color;', 'out.color = vec4<f32>(0.0, 1.0, 0.0, 1.0);');

          try {
            for (const renderer of renderers) {
              renderer.renderView(v, target, [layer], env);
            }

            expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
            const baselines = renderers.map(renderer => ({ ...renderer.metrics }));

            for (let index = 0; index < 6; index++) {
              const shader = new SpatialShader({ ...sources, castShadow: true, label: `shader-churn-${index}` });
              const borrower = new Material3D({ shader });

              try {
                surface.shader = shader;

                for (let owner = 0; owner < renderers.length; owner++) {
                  const renderer = renderers[owner]!;
                  renderer.renderView(v, target, [layer], env);
                  expect(renderer.metrics.cachedShaders).toBe(baselines[owner]!.cachedShaders + 1);
                  expect(renderer.metrics.cachedPipelines).toBe(
                    baselines[owner]!.cachedPipelines + (backend instanceof WebGpuBackend ? 2 : 0),
                  );
                  renderer.resetFrameMetrics();
                  expect(renderer.metrics.cachedShaders).toBe(baselines[owner]!.cachedShaders + 1);
                }

                expect(await pixel(backend, target)).toEqual([0, 255, 0, 255]);
                borrower.destroy();
                expect(shader.destroyed).toBe(false);
                renderers[0]!.renderView(v, target, [layer], env);
                expect(await pixel(backend, target)).toEqual([0, 255, 0, 255]);
                const materialVersion = surface.version;
                shader.destroy();
                expect(surface.version).toBe(materialVersion + 1);
                expect(shader.onDestroy.count).toBe(0);

                for (let owner = 0; owner < renderers.length; owner++) {
                  const renderer = renderers[owner]!;
                  expect(renderer.metrics.cachedShaders).toBe(baselines[owner]!.cachedShaders);
                  expect(renderer.metrics.cachedPipelines).toBe(baselines[owner]!.cachedPipelines);
                  expect(renderer.metrics.gpuMemoryBytes).toBe(baselines[owner]!.gpuMemoryBytes);
                  expect(() => renderer.renderView(v, target, [layer], env)).toThrow('destroyed SpatialShader');
                }

                surface.shader = null;
                renderers[0]!.renderView(v, target, [layer], env);
                expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
              } finally {
                borrower.destroy();
                shader.destroy();
              }
            }

            for (const renderer of renderers) {
              renderer.destroy();
              expect(renderer.metrics.cachedShaders).toBe(0);
              expect(renderer.metrics.cachedPipelines).toBe(0);
              expect(renderer.metrics.gpuMemoryBytes).toBe(0);
            }
          } finally {
            close(...renderers, layer, geometry, surface, target, eye);
          }
        }),
      60_000,
    );

    test('public spatial views share preparation and invalidate on-demand snapshots for surface changes', async () =>
      run(async backend => {
        const context = new RenderingContext(backend);
        const root = new Node3D();
        const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
        const surface = material(0xff0000);
        const mesh = new Mesh3D(geometry, surface);
        root.addChild(mesh);
        const target = new RenderTexture(size, size, { depth: 'attachment' });
        const firstCamera = camera();
        const secondCamera = camera();
        const first = new SpatialView(root, firstCamera, { target, environment: environment(), onDemand: true, clear: Color.black });
        const second = new SpatialView(root, secondCamera, {
          width: size,
          height: size,
          format: TextureFormat.Rgba8,
          environment: environment(),
          onDemand: true,
          clear: Color.black,
        });

        try {
          expect(first.render(context)).toBe(true);
          expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
          expect(first.render(context)).toBe(false);
          expect(second.render(context)).toBe(true);
          expect(await pixel(backend, second.texture)).toEqual([255, 0, 0, 255]);
          expect(first.preparationCount).toBe(1);
          expect(second.preparationCount).toBe(1);
          expect(second.render(context)).toBe(false);
          firstCamera.position.x = 0.02;
          expect(first.render(context)).toBe(true);
          expect(first.metrics?.instanceUploadedBytes).toBe(0);
          expect(first.preparationCount).toBe(1);
          mesh.position.x = 0.02;
          expect(first.render(context)).toBe(true);
          expect(first.preparationCount).toBe(2);
          expect(second.render(context)).toBe(true);
          expect(second.preparationCount).toBe(2);
          first.viewport.width = 0.5;
          expect(first.render(context)).toBe(true);
          expect(first.render(context)).toBe(false);
          first.clear = new Color(0x0000ff);
          expect(first.render(context)).toBe(true);
          first.clear.a = 0.5;
          expect(first.render(context)).toBe(true);
          expect(first.render(context)).toBe(false);
          target.resize(32, 48);
          expect(first.render(context)).toBe(true);
          target.sampleCount = 4;
          expect(first.render(context)).toBe(true);
          expect(first.render(context)).toBe(false);
          first.clear = null;
          expect(first.render(context)).toBe(true);
          first.requestRender();
          expect(first.render(context)).toBe(true);
          expect(first.render(context)).toBe(false);
        } finally {
          close(first, second, root, geometry, surface, target, firstCamera, secondCamera, context);
        }
      }));

    test('native 2D textures round-trip through Sprite3D with UI-first picking and a native UI overlay', async () =>
      run(async backend => {
        const context = new RenderingContext(backend);
        const source = new RenderTexture(16, 16);
        const output = new RenderTexture(size, size);
        const content = new Sprite(Texture.white);
        content.width = content.height = 16;
        content.tint = Color.red;
        const sourceTop = new Sprite(Texture.white);
        sourceTop.width = 16;
        sourceTop.height = 8;
        sourceTop.tint = Color.blue;
        const overlay = new Sprite(Texture.white);
        overlay.width = overlay.height = 8;
        overlay.tint = Color.green;
        const root = new Node3D();
        const surface = material();
        const sprite = new Sprite3D(source, { width: 1.5, height: 1.5, anchorY: 0.5, material: surface });
        root.addChild(sprite);
        const eye = camera();
        const spatial = new SpatialView(root, eye, {
          width: size,
          height: size,
          format: TextureFormat.Rgba8,
          environment: environment(),
          onDemand: true,
          clear: Color.black,
        });

        try {
          context.renderTo(content, { target: source, clear: Color.black });
          context.renderTo(sourceTop, { target: source });
          expect(spatial.render(context)).toBe(true);
          expect(await pixel(backend, spatial.texture, 32, 16)).toEqual([0, 0, 255, 255]);
          expect(await pixel(backend, spatial.texture, 32, 48)).toEqual([255, 0, 0, 255]);
          expect(spatial.pickFromDisplay(32, 32, true)).toBeNull();
          expect(spatial.pickFromDisplay(32, 32, false)?.node).toBe(sprite);
          context.renderTo(spatial.display, { target: output, clear: Color.black });
          context.renderTo(overlay, { target: output });
          backend.flushPending();
          expect(await pixel(backend, output, 32, 16)).toEqual([0, 0, 255, 255]);
          expect(await pixel(backend, output, 32, 48)).toEqual([255, 0, 0, 255]);
          expect(await pixel(backend, output, 4, 4)).toEqual([0, 255, 0, 255]);
          content.tint = Color.blue;
          context.renderTo(content, { target: source, clear: Color.black });
          spatial.requestRender();
          expect(spatial.render(context)).toBe(true);
          expect(await pixel(backend, spatial.texture)).toEqual([0, 0, 255, 255]);
        } finally {
          close(spatial, root, surface, eye, source, output, content, sourceTop, overlay, context);
        }
      }));

    test('real context/device loss releases private resources and GL restoration rebuilds them', async () => {
      const backend = await create(size);
      const geometry = createQuad3D(1.5, 1.5, { centeredY: true });
      const surface = material(0xff0000);
      const shader = new SpatialShader(createSpatialShaderSources());
      surface.shader = shader;
      const layer = population(geometry, surface);
      const target = new RenderTexture(size, size, { depth: true });
      const renderer = new SpatialRenderer(backend);
      const eye = camera();

      try {
        renderer.renderView(view(eye), target, [layer], environment());
        expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
        expect(renderer.metrics.cachedShaders).toBe(1);
        expect(shader.onDestroy.count).toBe(2);

        if (backend instanceof WebGl2Backend) {
          const restored = new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Spatial GL restoration did not complete')), 5000);
            backend.onContextRestored.once(() => {
              clearTimeout(timeout);
              resolve();
            });
          });
          const extension = backend.context.getExtension('WEBGL_lose_context');
          expect(extension).not.toBeNull();
          extension!.loseContext();
          await restored;
          expect(renderer.metrics.cachedShaders).toBe(0);
          expect(renderer.metrics.cachedPipelines).toBe(0);
          expect(shader.onDestroy.count).toBe(1);
          renderer.renderView(view(eye), target, [layer], environment());
          expect(await pixel(backend, target)).toEqual([255, 0, 0, 255]);
          expect(renderer.metrics.cachedShaders).toBe(1);
          expect(shader.onDestroy.count).toBe(2);
        } else {
          const lost = new Promise<void>(resolve => {
            backend.onDeviceLost.once(() => resolve());
          });
          backend.device.destroy();
          await lost;
          expect(renderer.metrics.gpuMemoryBytes).toBe(0);
          expect(renderer.metrics.cachedShaders).toBe(0);
          expect(renderer.metrics.cachedPipelines).toBe(0);
          expect(shader.onDestroy.count).toBe(1);
          renderer.resetFrameMetrics();
          renderer.renderView(view(eye), target, [layer], environment());
          expect(renderer.metrics.drawCalls).toBe(0);
        }
      } finally {
        close(renderer, layer, geometry, surface, shader, target, eye, backend);
      }
    }, 30_000);
  });
};
