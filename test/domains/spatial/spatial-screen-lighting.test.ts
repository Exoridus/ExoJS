import { Color } from '@codexo/exojs';
import { RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import type { WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { describe, expect, test } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { createSurfaceCaptureShader } from '#rendering/3d/lighting/createSurfaceCaptureShader';
import { ScreenSpaceLighting } from '#rendering/3d/lighting/ScreenSpaceLighting';
import { createSpatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';

const backend = { maxColorAttachments: 4, supportsColorFormat: () => true } as unknown as WebGpuBackend;

describe('screen-space lighting resource and quality contracts', () => {
  test('surface capture preserves the native main when production source whitespace is stripped', () => {
    const sources = createSpatialShaderSources();
    sources.fragment = sources.fragment.replace(/\bvoid\s+main\s*\(\s*\)\s*\{/, 'void main(){');
    const shader = createSurfaceCaptureShader(sources);

    try {
      expect(shader.vertexSource).toBe(sources.vertex);
      expect(shader.fragmentSource.startsWith('#version 300 es\n')).toBe(true);
      expect(shader.fragmentSource.match(/^\s*#version\b/gm)).toHaveLength(1);
      expect(shader.fragmentSource.match(/\bvoid\s+main\s*\(/g)).toHaveLength(1);
      expect(shader.fragmentSource).toContain('void shadeNativeColor() {');
      expect(shader.fragmentSource).toContain('const int u_renderMode = 0;');
      expect(shader.fragmentSource).not.toContain('uniform int u_renderMode;');
      expect(sources.fragment).toContain('uniform int u_renderMode;');
      expect(shader.fragmentSource).toContain('void captureSpatialSurface() {');
      expect(shader.fragmentSource).toContain('void main() { captureSpatialSurface(); }');
      expect(shader.gpuSource).toContain('fn surfaceFragmentMain(');
      expect(() => createSurfaceCaptureShader({ ...sources, fragment: 'void unsupportedEntry() {}' })).toThrow('entry is unavailable');
    } finally {
      shader.destroy();
    }
  });

  test('disabled capability has no textures or shader and does not reject the direct fallback', () => {
    const lighting = new ScreenSpaceLighting({ enabled: false });
    const camera = new Camera3D({ far: Infinity });
    const target = new RenderTexture(64, 32, { depth: 'attachment' });
    target.sampleCount = 4;

    try {
      expect(
        lighting.prepare(
          backend,
          { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } },
          target,
          new SpatialEnvironment(),
        ),
      ).toBeNull();
      expect(lighting.metrics.textureBytes).toBe(0);
      expect(lighting.indirectTexture).toBeNull();
      expect(() => lighting.target).toThrow('first enabled render');
    } finally {
      lighting.destroy();
      camera.destroy();
      target.destroy();
    }
  });

  test('resources resize in place and account every full-resolution prerequisite', () => {
    const lighting = new ScreenSpaceLighting({ quality: 'high', resolutionScale: 0.5 });
    const camera = new Camera3D({ far: 100 });
    const target = new RenderTexture(64, 32, { depth: true, format: TextureFormat.Rgba16F });
    const view = { camera, clear: Color.black, viewport: { x: 0.5, y: 0, width: 0.5, height: 1 } };
    camera.sync('webgpu', 1);

    try {
      expect(lighting.prepare(backend, view, target, new SpatialEnvironment())).toBe(lighting);
      const surfaces = lighting.target;
      const indirect = lighting.indirectTexture!;
      expect(surfaces.attachments).toHaveLength(4);
      expect(surfaces.hasDepth).toBe(true);
      expect(lighting.metrics.textureBytes).toBe(64 * 32 * 36 + 32 * 16 * 8);
      expect(lighting.metrics).toMatchObject({ rayCount: 64, sliceCount: 0, maxSteps: 128 });
      target.setSize(33, 17);
      lighting.prepare(backend, view, target, new SpatialEnvironment());
      expect(lighting.target).toBe(surfaces);
      expect(lighting.indirectTexture).toBe(indirect);
      expect([indirect.width, indirect.height]).toEqual([17, 9]);
      expect(lighting.metrics.textureBytes).toBe(33 * 17 * 36 + 17 * 9 * 8);
      lighting.technique = 'visibility-bitmask';
      lighting.prepare(backend, view, target, new SpatialEnvironment());
      expect(lighting.metrics).toMatchObject({ rayCount: 0, sliceCount: 8, maxSteps: 256 });
      lighting.destroy();
      expect(surfaces.destroyed).toBe(true);
      expect(indirect.destroyed).toBe(true);
      expect(target.destroyed).toBe(false);
      expect(camera.destroyed).toBe(false);
      expect(() => lighting.shader).toThrow('destroyed');
    } finally {
      lighting.destroy();
      camera.destroy();
      target.destroy();
    }
  });

  test('rejects invalid quality and representational limits before allocating resources', () => {
    expect(() => new ScreenSpaceLighting({ resolutionScale: 0 })).toThrow();
    expect(() => new ScreenSpaceLighting({ ambientOcclusion: 1.01 })).toThrow();
    expect(() => new ScreenSpaceLighting({ intensity: NaN })).toThrow();
    const lighting = new ScreenSpaceLighting({ thickness: 4, radius: 3 });
    const camera = new Camera3D({ far: 100 });
    const target = new RenderTexture(16, 16, { depth: true });
    const view = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };

    try {
      expect(() => lighting.prepare(backend, view, target, new SpatialEnvironment())).toThrow('thickness');
      expect(lighting.metrics.textureBytes).toBe(0);
      lighting.thickness = 0.1;
      target.sampleCount = 4;
      expect(() => lighting.prepare(backend, view, target, new SpatialEnvironment())).toThrow('single-sample');
      target.sampleCount = 1;
      camera.far = Infinity;
      expect(() => lighting.prepare(backend, view, target, new SpatialEnvironment())).toThrow('60000');
      expect(lighting.metrics.textureBytes).toBe(0);
    } finally {
      lighting.destroy();
      camera.destroy();
      target.destroy();
    }
  });

  test('every authored lighting change invalidates on-demand consumers', () => {
    const lighting = new ScreenSpaceLighting();

    try {
      let version = lighting.version;

      for (const change of [
        () => {
          lighting.enabled = false;
        },
        () => {
          lighting.quality = 'high';
        },
        () => {
          lighting.technique = 'visibility-bitmask';
        },
        () => {
          lighting.resolutionScale = 1;
        },
        () => {
          lighting.radius = 5;
        },
        () => {
          lighting.thickness = 0.2;
        },
        () => {
          lighting.intensity = 0.8;
        },
        () => {
          lighting.ambientOcclusion = 0;
        },
      ]) {
        change();
        expect(lighting.version).toBeGreaterThan(version);
        version = lighting.version;
      }
    } finally {
      lighting.destroy();
    }
  });
});
