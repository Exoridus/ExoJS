import { Color, logger } from '@codexo/exojs';
import { Loader } from '@codexo/exojs/assets';
import { Ray3 } from '@codexo/exojs/math';
import { RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { describe, expect, test, vi } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { PointLight3D } from '#lighting/3d/PointLight3D';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { ScreenSpaceLighting } from '#rendering/3d/lighting/ScreenSpaceLighting';
import { Material3D } from '#rendering/3d/Material3D';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { createSpatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { SpatialShader } from '#rendering/3d/SpatialShader';

import { createFixedListShaderSources } from '../../../../scripts/qualification/lighting/fixedListShader';

type NativeBackend = WebGl2Backend | WebGpuBackend;
const size = 64;

const camera = (): Camera3D =>
  new Camera3D({ fovY: 1, position: { x: 0.4, y: -0.3, z: 5 }, target: { x: 0, y: 0, z: 0 }, near: 0.1, far: 30 }).sync('webgl2', 1);

const environment = (lights: PointLight3D[], mode: SpatialEnvironment['lightingMode'] = 'auto'): SpatialEnvironment => {
  const env = new SpatialEnvironment();
  env.shadowEnabled = false;
  env.sunIntensity = 0;
  env.ambientIntensity = 0;
  env.fogDensity = 0;

  env.lightingMode = mode;

  env.pointLights.push(...lights);

  return env;
};

/** The pre-clustering forward loop over the scene block's first eight lights. */
const legacyShader = (): SpatialShader => {
  const sources = createSpatialShaderSources();
  const fragment = sources.fragment.replace(
    /uvec2 lightCluster = [^\n]*\n(\s*)vec3 pointContrib = vec3\(0\.0\);\n[\s\S]*?\n\1\} else \{[\s\S]*?\n\1\}\n/,
    (_match, indent: string) =>
      `int lightCount = int(u_screenParams.z + 0.5);
${indent}vec3 pointContrib = vec3(0.0);
${indent}for (int i = 0; i < 8; i++) {
${indent}  if (i >= lightCount) {
${indent}    break;
${indent}  }
${indent}  vec4 lp = u_pointLightPos[i];
${indent}  vec4 lc = u_pointLightCol[i];
${indent}  vec3 toL = lp.xyz - v_worldPos;
${indent}  float dist = length(toL);
${indent}  float atten = clamp(1.0 - dist / max(lp.w, 0.001), 0.0, 1.0);
${indent}  atten *= atten;
${indent}  float pNdl = max(dot(N, toL / max(dist, 1e-4)), 0.18);
${indent}  pointContrib += lc.rgb * (lc.w * atten * pNdl);
${indent}}
`,
  );
  const gpu = sources.gpu.replace(
    /let lightCluster = [^\n]*\n(\s*)var pointContrib = vec3<f32>\(0\.0\);\n[\s\S]*?\n\1\} else \{[\s\S]*?\n\1\}\n/,
    (_match, indent: string) =>
      `let lightCount = i32(scene.screenParams.z + 0.5);
${indent}var pointContrib = vec3<f32>(0.0);
${indent}for (var i = 0; i < 8; i = i + 1) {
${indent}  if (i >= lightCount) {
${indent}    break;
${indent}  }
${indent}  let lp = scene.pointLightPos[i];
${indent}  let lc = scene.pointLightCol[i];
${indent}  let toL = lp.xyz - in.worldPos;
${indent}  let dist = length(toL);
${indent}  var atten = clamp(1.0 - dist / max(lp.w, 0.001), 0.0, 1.0);
${indent}  atten = atten * atten;
${indent}  let pNdl = max(dot(N, toL / max(dist, 1e-4)), 0.18);
${indent}  pointContrib = pointContrib + lc.rgb * (lc.w * atten * pNdl);
${indent}}
`,
  );
  expect(fragment).not.toBe(sources.fragment);
  expect(gpu).not.toBe(sources.gpu);

  return new SpatialShader({ vertex: sources.vertex, fragment, gpu, label: 'legacy-point-lights' });
};

/** CPU evaluation of the built-in diffuse point-light term on the plane z = 0 with a white albedo. */
const expectedRadiance = (eye: Camera3D, lights: readonly PointLight3D[], x: number, y: number): number[] => {
  const ray = eye.screenToRay(x + 0.5, y + 0.5, size, size, new Ray3());
  const t = -ray.origin.z / ray.direction.z;
  const point = [ray.origin.x + ray.direction.x * t, ray.origin.y + ray.direction.y * t, 0];
  const sum = [0, 0, 0];

  for (const light of lights) {
    const toLight = [light.position.x - point[0]!, light.position.y - point[1]!, light.position.z - point[2]!];
    const distance = Math.hypot(toLight[0]!, toLight[1]!, toLight[2]!);
    const falloff = Math.min(1, Math.max(0, 1 - distance / Math.max(light.radius, 0.001)));
    const cosine = Math.max(toLight[2]! / Math.max(distance, 1e-4), 0.18);

    for (let channel = 0; channel < 3; channel++) {
      sum[channel]! += light.color[channel]! * (light.intensity * falloff * falloff * cosine);
    }
  }

  return sum;
};

const grid = (count: number, spacing: number, z: number, radius: number, intensity: number): PointLight3D[] => {
  const side = Math.ceil(Math.sqrt(count));

  return Array.from(
    { length: count },
    (_, index) =>
      new PointLight3D({
        position: { x: ((index % side) - (side - 1) / 2) * spacing, y: (Math.floor(index / side) - (side - 1) / 2) * spacing, z },
        color: [0.4 + (index % 3) * 0.3, 0.3 + (index % 5) * 0.15, 1 - (index % 4) * 0.2],
        radius,
        intensity,
      }),
  );
};

export const lightAssignmentContracts = (name: string, create: (size: number) => Promise<NativeBackend>, available = true): void => {
  describe.skipIf(!available)(`${name} clustered spatial point lights`, () => {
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

    const render = async (
      backend: NativeBackend,
      renderer: SpatialRenderer,
      layer: InstancedMesh3D,
      target: RenderTexture,
      env: SpatialEnvironment,
      eye: Camera3D,
      illumination: ScreenSpaceLighting | null = null,
    ): Promise<Float32Array> => {
      renderer.resetFrameMetrics();
      renderer.renderView(
        { camera: eye, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black, illumination },
        target,
        [layer],
        env,
      );

      return backend.readPixels(target, 0, 0, size, size, 'float32');
    };

    test('eight lights match the pre-clustering scene-block loop', async () =>
      run(async backend => {
        const geometry = createQuad3D(6, 6, { centeredY: true });
        const shader = legacyShader();
        const builtIn = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none' });
        const legacy = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none', shader });
        const clustered = new InstancedMesh3D(geometry, builtIn);
        const reference = new InstancedMesh3D(geometry, legacy);
        clustered.add({ position: { x: 0, y: 0, z: 0 } });
        reference.add({ position: { x: 0, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const env = environment(grid(8, 1.1, 0.6, 1.8, 0.9), 'clustered');

        try {
          const expected = await render(backend, renderer, reference, target, env, eye);
          // A small automatic view uses only records, even after a forced clustered view.
          const listOnly = await render(backend, renderer, clustered, target, environment(grid(8, 1.1, 0.6, 1.8, 0.9)), eye);
          expect(renderer.metrics.lightAssignmentListViews).toBe(1);
          expect(renderer.metrics.clusterLightPairs).toBe(0);
          const observed = await render(backend, renderer, clustered, target, env, eye);
          let difference = 0;
          let energy = 0;

          for (let index = 0; index < observed.length; index++) {
            difference = Math.max(difference, Math.abs(observed[index]! - expected[index]!), Math.abs(listOnly[index]! - expected[index]!));
            energy += expected[index]!;
          }

          expect(energy).toBeGreaterThan(size * size * 0.5);
          expect(difference).toBeLessThanOrEqual(1 / 255);
          expect(renderer.metrics.assignedLights).toBe(8);
          expect(renderer.metrics.lightAssignmentOverflow).toBe(0);
          env.pointLights.push(...grid(16, 0.3, 0.5, 1, 2));
          env.lightingMode = 'auto';
          expect(await render(backend, renderer, reference, target, env, eye)).toEqual(expected);
          // Swapping to a list-only environment without lights must upload, not reuse the clustered image.
          const dark = await render(backend, renderer, clustered, target, environment([], 'fixed'), eye);
          expect(Math.max(...dark.filter((_, index) => index % 4 !== 3))).toBeLessThan(1 / 255);
        } finally {
          for (const value of [renderer, clustered, reference, builtIn, legacy, shader, geometry, target, eye]) {
            value.destroy();
          }
        }
      }));

    test('glTF punctual lights agree with the inverse-square, cone and cutoff formulas in both assignment modes', async () =>
      run(async backend => {
        const loader = new Loader();
        const geometry = createQuad3D(12, 12, { centeredY: true });
        const material = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none' });
        const layer = new InstancedMesh3D(geometry, material);
        layer.add({ position: { x: 0, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const env = environment([], 'fixed');
        const lights = [
          { type: 'directional', color: [0.25, 0, 0] },
          { type: 'point', color: [0, 1, 0], intensity: 3 },
          { type: 'spot', color: [0, 0, 1], intensity: 4, range: 3, spot: { innerConeAngle: 0.2, outerConeAngle: 0.9 } },
        ];

        try {
          const model = await loader.load({
            type: GltfAssetType,
            source: {
              json: {
                asset: { version: '2.0' },
                extensionsUsed: ['KHR_lights_punctual'],
                extensions: { KHR_lights_punctual: { lights } },
                nodes: lights.map((_, light) => ({ translation: [0, 0, 2], extensions: { KHR_lights_punctual: { light } } })),
                scenes: [{ nodes: [0, 1, 2] }],
              },
            },
          });
          const instance = model.instantiate({ environment: env });
          const listed = await render(backend, renderer, layer, target, env, eye);
          env.lightingMode = 'clustered';
          const clustered = await render(backend, renderer, layer, target, env, eye);
          expect(renderer.metrics.assignedLights).toBe(3);

          for (let x = 3; x < size; x += 4) {
            const ray = eye.screenToRay(x + 0.5, 32.5, size, size, new Ray3());
            const t = -ray.origin.z / ray.direction.z;
            const distance = Math.hypot(ray.origin.x + t * ray.direction.x, ray.origin.y + t * ray.direction.y, 2);
            const cosine = 2 / distance;
            const angular = Math.min(1, Math.max(0, (cosine - Math.cos(0.9)) / (Math.cos(0.2) - Math.cos(0.9))));
            const window = Math.max(0, 1 - (distance / 3) ** 4);
            const offset = (32 * size + x) * 4;

            for (const pixels of [listed, clustered]) {
              expect(pixels[offset]).toBeCloseTo(0.25, 2);
              expect(pixels[offset + 1]).toBeCloseTo((3 * cosine) / distance ** 2, 2);
              expect(pixels[offset + 2]).toBeCloseTo((4 * angular ** 2 * window * cosine) / distance ** 2, 2);
            }
          }

          // Align a pixel center exactly with -Z. The smaller angle rounds to cosine 1 in f32.
          eye.projection = 'orthographic';
          eye.orthoHeight = 4;
          eye.setPosition(-2 / size, 2 / size, 5);
          eye.rotation.set(0, 0, 0, 1);
          const spot = instance.lights[2]!.light;
          spot.innerConeAngle = 0;

          for (const outer of [0.01, 0.0001]) {
            spot.outerConeAngle = outer;
            const pixels = await render(backend, renderer, layer, target, env, eye);
            const blue = pixels.filter((value, index) => index % 4 === 2 && value > 0);
            expect(blue).toHaveLength(1);
            expect(blue[0]).toBeCloseTo(1 - (2 / 3) ** 4, 2);
          }

          instance.destroy();
          expect(env.punctualLights).toHaveLength(0);
        } finally {
          for (const value of [renderer, layer, material, geometry, target, eye, loader]) {
            value.destroy();
          }
        }
      }));

    test('sixty-four lights over a surface match a CPU evaluation of the forward formula', async () =>
      run(async backend => {
        const geometry = createQuad3D(12, 12, { centeredY: true });
        const material = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none' });
        const layer = new InstancedMesh3D(geometry, material);
        layer.add({ position: { x: 0, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const lights = grid(64, 0.7, 0.4, 1.3, 0.35);
        const env = environment(lights);

        try {
          const observed = await render(backend, renderer, layer, target, env, eye);
          let compared = 0;

          for (let y = 2; y < size; y += 6) {
            for (let x = 2; x < size; x += 6) {
              const expected = expectedRadiance(eye, lights, x, y);
              const offset = (y * size + x) * 4;

              for (let channel = 0; channel < 3; channel++) {
                const tolerance = 2 / 255 + expected[channel]! * 0.01;
                expect(
                  Math.abs(observed[offset + channel]! - expected[channel]!),
                  `pixel ${x},${y} channel ${channel}`,
                ).toBeLessThanOrEqual(tolerance);
              }

              compared++;
            }
          }

          expect(compared).toBeGreaterThan(100);
          expect(renderer.metrics.assignedLights).toBe(64);
          expect(renderer.metrics.maxLightsPerCluster).toBeGreaterThan(8);
          expect(renderer.metrics.occupiedClusters).toBeGreaterThan(0);
          expect(renderer.metrics.clusterLightPairs).toBeGreaterThan(64);
          expect(renderer.metrics.lightAssignmentOverflow).toBe(0);
          expect(renderer.metrics.lightAssignmentCpuMs).toBeGreaterThanOrEqual(0);
        } finally {
          for (const value of [renderer, layer, material, geometry, target, eye]) {
            value.destroy();
          }
        }
      }));

    test('the fixed-list benchmark reference matches clustered shading', async () =>
      run(async backend => {
        const geometry = createQuad3D(12, 12, { centeredY: true });
        const shader = new SpatialShader({
          ...createFixedListShaderSources(createSpatialShaderSources()),
          castShadow: true,
          weighted: true,
        });
        const clusteredMaterial = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none' });
        const fixedMaterial = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none', shader });
        const clustered = new InstancedMesh3D(geometry, clusteredMaterial);
        const fixed = new InstancedMesh3D(geometry, fixedMaterial);
        clustered.add({ position: { x: 0, y: 0, z: 0 } });
        fixed.add({ position: { x: 0, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const lights = grid(64, 0.7, 0.4, 1.3, 0.35);
        const recordsOnly = environment(lights);
        recordsOnly.lightingMode = 'fixed';

        try {
          const expected = await render(backend, renderer, fixed, target, recordsOnly, eye);
          const fixedMetrics = { ...renderer.metrics };
          // Built-in shading in list mode skips the cluster lists and must match both.
          const listed = environment(lights);
          listed.lightingMode = 'fixed';
          const builtInList = await render(backend, renderer, clustered, target, listed, eye);
          expect(renderer.metrics.lightAssignmentListViews).toBe(1);
          expect(renderer.metrics.clusterLightPairs).toBe(0);
          const clusters = environment(lights);
          clusters.lightingMode = 'clustered';
          const observed = await render(backend, renderer, clustered, target, clusters, eye);
          expect(renderer.metrics.lightAssignmentListViews).toBe(0);
          let difference = 0;

          for (let index = 0; index < observed.length; index++) {
            difference = Math.max(
              difference,
              Math.abs(observed[index]! - expected[index]!),
              Math.abs(builtInList[index]! - expected[index]!),
            );
          }

          expect(difference).toBeLessThanOrEqual(1 / 255);
          // The fixed list packs no clusters and uploads only parameters and records; the clustered build adds both.
          expect(fixedMetrics.clusterLightPairs).toBe(0);
          expect(fixedMetrics.lightAssignmentUploadedBytes).toBe(32 + lights.length * 32);
          expect(renderer.metrics.clusterLightPairs).toBeGreaterThan(64);
          expect(renderer.metrics.lightAssignmentUploadedBytes).toBeGreaterThan(fixedMetrics.lightAssignmentUploadedBytes);
        } finally {
          for (const value of [renderer, clustered, fixed, clusteredMaterial, fixedMaterial, shader, geometry, target, eye]) {
            value.destroy();
          }
        }
      }));

    test('shared offsets match independent lists pixel for pixel across edits and owner switches', async () =>
      run(async backend => {
        const geometry = createQuad3D(10, 10, { centeredY: true });
        const material = new PbrMaterial3D({ metallicFactor: 0.3, roughnessFactor: 0.6 });
        const layer = new InstancedMesh3D(geometry, material);
        layer.add({ position: { x: 0, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const lights = grid(128, 0.55, 0.7, 0.9, 0.09);

        const env = environment(lights);
        const cameraForReference = camera();
        const draw = (): Promise<Float32Array> => render(backend, renderer, layer, target, env, eye);

        try {
          // Compare a live automatic transition in both directions with full-list PBR.
          const fixed = environment(lights, 'fixed');

          for (const radius of [0.9, 100, 0.9]) {
            for (const light of lights) {
              light.radius = radius;
            }

            const pixels = await draw();
            expect(renderer.metrics.lightAssignmentListViews).toBe(radius === 100 ? 1 : 0);
            expect(pixels).toEqual(await render(backend, renderer, layer, target, fixed, cameraForReference));
          }

          for (let i = 0; i < 12; i++) {
            lights[i * 10]!.radius = 100;
          }

          for (let frame = 0; frame < 3; frame++) {
            eye.position.x += 0.2;
            eye.sync('webgl2', 1 + frame / 4);
            lights[1]!.position.x += 2;
            env.lightingMode = 'clustered';
            env.shareLists = false;
            const reference = await draw();
            const bytes = renderer.metrics.lightAssignmentUploadedBytes;
            env.shareLists = true;
            const observed = await draw();
            expect(renderer.metrics.lightAssignmentUploadedBytes).toBeLessThan(bytes);
            expect(observed).toEqual(reference);
            await draw();
            expect(renderer.metrics.lightAssignmentUploadedBytes).toBe(0);
            lights[50]!.intensity += 0.3;
            const edited = await draw();
            expect(renderer.metrics.lightAssignmentUploadedBytes).toBe(lights.length * 32);
            expect(edited).not.toEqual(observed);
            await render(backend, renderer, layer, target, environment([], 'fixed'), eye);
            expect(await draw()).toEqual(edited);
            expect(renderer.metrics.lightAssignmentUploadedBytes).toBeGreaterThan(lights.length * 32);
          }
        } finally {
          for (const value of [renderer, layer, material, geometry, target, eye, cameraForReference]) {
            value.destroy();
          }
        }
      }));

    test('PBR shading and illumination capture receive lights beyond the eighth', async () =>
      run(async backend => {
        const geometry = createQuad3D(4, 4, { centeredY: true });
        const lit = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none' });
        const pbr = new PbrMaterial3D({ baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const illumination = new ScreenSpaceLighting({ quality: 'low', intensity: 0, ambientOcclusion: 0 });
        const eye = camera();
        const distant = Array.from({ length: 8 }, () => new PointLight3D({ position: { x: 100, y: 100, z: 100 }, radius: 1 }));
        const near = grid(4, 0.5, 0.5, 2, 1.5);
        const center = (size / 2) * size * 4 + (size / 2) * 4;

        try {
          for (const material of [lit, pbr]) {
            const layer = new InstancedMesh3D(geometry, material);
            layer.add({ position: { x: 0, y: 0, z: 0 } });

            try {
              const dark = await render(backend, renderer, layer, target, environment(distant), eye, illumination);
              expect(Array.from(dark.subarray(center, center + 3))).toEqual([0, 0, 0]);
              const shaded = await render(backend, renderer, layer, target, environment([...distant, ...near]), eye);
              expect(shaded[center]!).toBeGreaterThan(0.05);
              await render(backend, renderer, layer, target, environment([...distant, ...near]), eye, illumination);
              const radiance = await backend.readPixels(illumination.target.attachment(2), size / 2, size / 2, 1, 1, 'float32');
              expect(radiance[0]!).toBeGreaterThan(0.01);
              expect(renderer.metrics.illuminationCaptureDrawCalls).toBe(1);
            } finally {
              layer.destroy();
            }
          }
        } finally {
          for (const value of [renderer, illumination, lit, pbr, geometry, target, eye]) {
            value.destroy();
          }
        }
      }));

    test('reports cluster overflow in metrics and warns once when it starts', async () =>
      run(async backend => {
        const geometry = createQuad3D(4, 4, { centeredY: true });
        const material = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'none' });
        const layer = new InstancedMesh3D(geometry, material);
        layer.add({ position: { x: 0, y: 0, z: 0 } });
        const target = new RenderTexture(size, size, { depth: true, format: TextureFormat.Rgba16F });
        const renderer = new SpatialRenderer(backend);
        const eye = camera();
        const crowded = environment(
          Array.from(
            { length: 300 },
            (_, index) => new PointLight3D({ position: { x: 0, y: 0, z: 0.5 }, radius: 1, intensity: index < 44 ? 0 : 0.01 }),
          ),
        );
        crowded.maxPointLights = 300;
        crowded.lightingMode = 'clustered';
        const sparse = environment(grid(4, 0.5, 0.5, 1, 1));
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

        try {
          const pixels = await render(backend, renderer, layer, target, crowded, eye);
          const m = renderer.metrics;
          expect(m.lightAssignmentOverflow).toBe(m.lightAssignmentOverflowClusters * 44);
          expect(m.lightAssignmentOverflowClusters).toBeGreaterThan(0);
          expect(m.maxLightsPerCluster).toBe(256);
          expect(m.assignedLights).toBe(300);
          // Each full cluster keeps the 256 nonzero lights; the 44 zero-intensity lights are dropped.
          const center = (size / 2) * size * 4 + (size / 2) * 4;
          expect(pixels[center]).toBeCloseTo(256 * 0.01 * 0.25, 1);
          expect(warn).toHaveBeenCalledTimes(1);
          expect(warn.mock.calls[0]?.[0]).toContain('dropped');
          expect(Array.from(await render(backend, renderer, layer, target, crowded, eye))).toEqual(Array.from(pixels));
          expect(warn).toHaveBeenCalledTimes(1);
          await render(backend, renderer, layer, target, sparse, eye);
          expect(renderer.metrics.lightAssignmentOverflow).toBe(0);
          await render(backend, renderer, layer, target, crowded, eye);
          expect(warn).toHaveBeenCalledTimes(2);
        } finally {
          warn.mockRestore();

          for (const value of [renderer, layer, material, geometry, target, eye]) {
            value.destroy();
          }
        }
      }));
  });
};
