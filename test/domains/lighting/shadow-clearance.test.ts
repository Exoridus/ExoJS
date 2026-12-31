import { Color, Signal } from '@codexo/exojs';
import { Matrix, Rectangle } from '@codexo/exojs/math';
import { RenderPipeline, RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import type { FrameLightingBackend } from '../../../src/lighting/2d/backends/FrameLightingBackend';
import pointGlsl from '../../../src/lighting/2d/backends/shaders/light-quad.frag';
import pointWgsl from '../../../src/lighting/2d/backends/shaders/light-quad.wgsl';
import sunGlsl from '../../../src/lighting/2d/backends/shaders/sun-quad.frag';
import sunWgsl from '../../../src/lighting/2d/backends/shaders/sun-quad.wgsl';
import { ShadowMarchFiller } from '../../../src/lighting/2d/backends/shadowMarch';
import type { LightingHost } from '../../../src/lighting/2d/LightingHost';
import { LightmapLighting } from '../../../src/lighting/2d/LightmapLighting';
import { PointLight } from '../../../src/lighting/2d/lights/PointLight';

interface LightBatches {
  readonly _lightBatches: Map<
    unknown,
    {
      readonly material: {
        readonly uniforms: {
          readonly u_shadowDepthLowScale: { readonly value: number };
          readonly u_shadowClearance: { readonly value: number };
        };
      };
    }
  >;
}

const fakeApp = (frameSize = 64): LightingHost => {
  const view = {
    center: { x: 32, y: 32 },
    width: 64,
    height: 64,
    rotation: 0,
    getBounds: (): Rectangle => new Rectangle(0, 0, 64, 64),
    getTransform: (): Matrix => new Matrix(),
    getInverseTransform: (): Matrix => new Matrix(),
  };

  return {
    framePasses: new RenderPipeline(),
    frameTexture: new RenderTexture(frameSize, frameSize),
    onResize: new Signal(),
    rendering: {
      supportsColorFormat: (format: TextureFormat): boolean => format === TextureFormat.Rgba8 || format === TextureFormat.Rgba16F,
      view,
    },
    width: 64,
    height: 64,
  } as unknown as LightingHost;
};

describe('lightmap shadow clearance', () => {
  test('the GPU atlas allocates one texel per angular bin', () => {
    const mask = new RenderTexture(64, 64);
    const filler = new ShadowMarchFiller(mask, 64);

    try {
      filler.begin(4);
      expect(filler.texture.width).toBe(64);
      expect(filler.texture.height).toBe(4);

      filler.begin(2);
      expect(filler.texture.height).toBe(4);
    } finally {
      filler.destroy();
      mask.destroy();
    }
  });

  test.each([
    ['light-quad.frag', pointGlsl],
    ['light-quad.wgsl', pointWgsl],
  ])('%s clears a share of a fragment of the depth it compares, set by the renderer', (_file, source) => {
    // A constant in the row's own units scales with the light's reach, not
    // with what a fragment resolves.
    expect(source).not.toMatch(/SHADOW_BIAS|SHADOW_CLEARANCE/);
    expect(source).toContain('uniforms.u_shadowClearance * fwidth(radial)');
  });

  test.each([
    ['sun-quad.frag', sunGlsl, 'fwidth(v_sun.y)'],
    ['sun-quad.wgsl', sunWgsl, 'fwidth(input.sun.y)'],
  ])('%s clears three quarters of a fragment of the depth it compares', (_file, source, footprint) => {
    // A constant in the row's own units scales with the light's reach or the
    // sun's depth span, not with what a fragment resolves.
    expect(source).not.toMatch(/SHADOW_BIAS/);
    expect(source).toMatch(/SHADOW_CLEARANCE(: f32)? = 0\.75;/);
    expect(source).toContain(`SHADOW_CLEARANCE * ${footprint}`);
  });

  test('the clearance spares the occluder its own lit fragment unless the composite filters a coarse light texel across the face', () => {
    const clearance = (lightResolution: number): number[] => {
      const lighting = new LightmapLighting(fakeApp(), { ambient: Color.black, lightResolution });
      const backend = lighting.backend as FrameLightingBackend;

      lighting.add(new PointLight({ radius: 48 })).setPosition(32, 32);
      lighting.update();

      const values = [...(backend as unknown as LightBatches)._lightBatches.values()].map(
        batch => batch.material.uniforms.u_shadowClearance.value,
      );

      lighting.destroy();

      return values;
    };

    // One light texel per frame pixel: a quarter keeps the fragment in front of
    // a face lit and the first one behind it dark.
    expect(clearance(1)).toEqual([0.25]);
    // Two frame pixels per texel: the texel behind the face stays lit, or the
    // filtered composite darkens the floor in front of it.
    expect(clearance(0.5)).toEqual([0.75]);
  });

  test('the light materials follow the format of the rows they read', () => {
    const lighting = new LightmapLighting(fakeApp(), { ambient: Color.black });
    const backend = lighting.backend as FrameLightingBackend;
    const lowScale = (): number[] =>
      [...(backend as unknown as LightBatches)._lightBatches.values()].map(batch => batch.material.uniforms.u_shadowDepthLowScale.value);

    lighting.add(new PointLight({ radius: 48 })).setPosition(32, 32);
    lighting.update();

    // The walked rows reserve the low channel for partial blockers. The
    // marched half-float rows use it to reconstruct the depth.
    expect(lowScale()).toEqual([0]);

    backend.shadowFiller = 'gpu';

    expect(lowScale()).toEqual([1 / 2048]);

    backend.shadowFiller = 'cpu';

    expect(lowScale()).toEqual([0]);

    lighting.destroy();
  });
});
