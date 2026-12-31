import { Color, Signal } from '@codexo/exojs';
import { Rectangle } from '@codexo/exojs/math';
import { type DataTexture, RenderPipeline, RenderTexture, type TextureFormat, View } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import type { FrameLightingBackend } from '../../../src/lighting/2d/backends/FrameLightingBackend';
import type { LightingHost } from '../../../src/lighting/2d/LightingHost';
import { LightmapLighting } from '../../../src/lighting/2d/LightmapLighting';
import { PointLight } from '../../../src/lighting/2d/lights/PointLight';
import { DirectionalLight } from '../../../src/lighting/2d/lights/DirectionalLight';
import { PolygonOccluder } from '../../../src/lighting/2d/occluders/PolygonOccluder';

const makeHost = (): LightingHost =>
  ({
    framePasses: new RenderPipeline(),
    frameTexture: new RenderTexture(64, 64),
    onResize: new Signal(),
    rendering: {
      supportsColorFormat: (): boolean => true,
      view: new View(32, 32, 64, 64),
    },
    width: 64,
    height: 64,
  }) as unknown as LightingHost;

const sunRow = (lighting: LightmapLighting): Float32Array =>
  (lighting.backend as unknown as { _sunShadowMap: DataTexture<TextureFormat.R32F> })._sunShadowMap.buffer.subarray(0, 8);

describe('directional shadow collection', () => {
  test('collects an upstream caster in the field margin as the camera passes its face', () => {
    const host = makeHost();
    const lighting = new LightmapLighting(host, { ambient: Color.black, shadowResolution: 8, fieldMargin: 0.25 });

    lighting.add(new DirectionalLight({ softness: 0 }));
    lighting.occludeFrom(
      new PolygonOccluder(
        [
          { x: -8, y: 8 },
          { x: -8, y: 56 },
        ],
        { closed: false },
      ),
    );

    try {
      lighting.update();
      expect([...sunRow(lighting)]).toEqual([1, -0.125, -0.125, -0.125, -0.125, -0.125, -0.125, 1]);

      host.rendering.view.center.x = 40;
      lighting.update();
      expect([...sunRow(lighting)]).toEqual([1, -0.25, -0.25, -0.25, -0.25, -0.25, -0.25, 1]);
    } finally {
      lighting.destroy();
      host.frameTexture.destroy();
      host.framePasses.destroy();
    }
  });

  test('keeps the CPU local-light reach when the sun also requests its field margin', () => {
    const host = makeHost();
    const lighting = new LightmapLighting(host, { fieldMargin: 0.25 });
    const collected = new Rectangle();

    lighting.add(new DirectionalLight());
    lighting.add(new PointLight({ radius: 32 })).setPosition(-100, 32);
    lighting.occludeFrom({
      collect(bounds): void {
        collected.set(bounds.x, bounds.y, bounds.width, bounds.height);
      },
    });

    try {
      lighting.update();
      expect([collected.left, collected.top, collected.right, collected.bottom]).toEqual([
        -132,
        expect.closeTo(-16),
        expect.closeTo(80),
        expect.closeTo(80),
      ]);
    } finally {
      lighting.destroy();
      host.frameTexture.destroy();
      host.framePasses.destroy();
    }
  });

  test('the GPU sun pass follows casting, filler changes and attachment without retaining stale rows', () => {
    const host = makeHost();
    const lighting = new LightmapLighting(host, { shadowResolution: 8, fieldMargin: 0.25 });
    const backend = lighting.backend as FrameLightingBackend;
    const wall = new PolygonOccluder(
      [
        { x: -8, y: 8 },
        { x: -8, y: 56 },
      ],
      { closed: false },
    );

    lighting.add(new DirectionalLight());
    lighting.occludeFrom(wall);

    try {
      expect([...host.framePasses].some(pass => pass.label === 'lighting:sun-shadow-march')).toBe(false);

      backend.shadowFiller = 'gpu';
      lighting.update();

      const pass = [...host.framePasses].find(candidate => candidate.label === 'lighting:sun-shadow-march')!;
      const labels = [...host.framePasses].map(candidate => candidate.label);

      expect(pass.enabled).toBe(true);
      expect(labels.indexOf(pass.label)).toBeGreaterThan(labels.indexOf('lighting:occluder-mask'));
      expect(labels.indexOf(pass.label)).toBeLessThan(labels.indexOf('lighting:accumulate'));

      backend.detach();
      expect(host.framePasses.size).toBe(0);
      backend.attach();
      expect([...host.framePasses].filter(candidate => candidate === pass)).toHaveLength(1);

      backend.shadowFiller = 'cpu';
      lighting.update();
      expect(pass.enabled).toBe(false);
      expect(sunRow(lighting)[3]).toBe(-0.125);

      lighting.clearOccluders();
      backend.shadowFiller = 'gpu';
      lighting.update();
      expect(pass.enabled).toBe(false);

      lighting.occludeFrom(wall);
      lighting.update();
      expect(pass.enabled).toBe(true);
    } finally {
      lighting.destroy();
      expect(host.framePasses.size).toBe(0);
      host.frameTexture.destroy();
      host.framePasses.destroy();
    }
  });
});
