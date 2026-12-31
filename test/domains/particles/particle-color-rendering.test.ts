import { Color } from '@codexo/exojs';

import { ColorGradient } from '../../../src/vfx/particles/distributions/ColorGradient';
import { ColorOverLifetime } from '../../../src/vfx/particles/modules/ColorOverLifetime';
import { ColorOverSpeed } from '../../../src/vfx/particles/modules/ColorOverSpeed';
import { ParticleColorLookup, sampleColorLookup } from '../../../src/vfx/particles/modules/particleLookup';
import { meshParticleShader, quadParticleShader, stripParticleShader } from '../../../src/vfx/particles/renderModes/particleShaders';

const particleShaders = [quadParticleShader, meshParticleShader, stripParticleShader];

/** Decode particle color once, multiply the already-linear draw tint, then associate combined alpha once. */
const decodesGlslTint = (source: string): void => {
  expect(source).toContain('uniform vec4 u_systemTint;');
  expect(source).toContain('srgbToLinear(a_color.rgb) * u_systemTint.rgb');
  expect(source).not.toContain('colorPipelineEnabled');
  expect(source).not.toContain('srgbToLinear(u_systemTint');
  expect(source).toContain('float alpha = a_color.a * u_systemTint.a;');
  expect(source).toContain('v_color = vec4(linearTint * alpha, alpha);');
};

/** WGSL keeps the same decode, linear draw-tint and combined-alpha contract as GLSL. */
const decodesWgslTint = (source: string): void => {
  expect(source).toContain('tint: vec4<f32>');
  expect(source).toContain('srgbToLinear(input.color.rgb) * uniforms.tint.rgb');
  expect(source).not.toContain('colorPipelineEnabled');
  expect(source).not.toContain('srgbToLinear(uniforms.tint');
  expect(source).toContain('let alpha = input.color.a * uniforms.tint.a;');
  expect(source).toContain('output.color = vec4(linearTint * alpha, alpha);');
};

describe('particle colour rendering - authored tint decode', () => {
  test.each(particleShaders)('shader $id decodes the authored tint on both backends', shader => {
    decodesGlslTint(shader.glsl!.vertex!);
    decodesWgslTint(shader.wgsl!);
  });
});

describe('particle colour rendering - shared gradient lookup parity', () => {
  // Mirrors the shader-side sample: texelFetch/textureLoad on an unorm texture
  // returns bytes normalized to 0..1, so the lerp runs in that domain before
  // ColorOverLifetime/ColorOverSpeed's shader body repacks it to bytes - unlike
  // sampleColorLookup, which lerps the raw bytes directly. Both must agree
  // within a byte (see the tolerance rationale in the WebGPU parity browser test).
  const mirrorShaderSample = (data: Uint8Array, t: number): number => {
    const x = Math.max(0, Math.min(1, t)) * 255;
    const lo = Math.floor(x);
    const hi = Math.min(lo + 1, 255);
    const ratio = x - lo;
    let result = 0;

    for (let channel = 0; channel < 4; channel++) {
      const a = (data[lo * 4 + channel] ?? 0) / 255;
      const b = (data[hi * 4 + channel] ?? 0) / 255;

      result |= Math.floor((a + (b - a) * ratio) * 255 + 0.5) << (channel * 8);
    }

    return result >>> 0;
  };

  const expectLookupParity = (data: Uint8Array, t: number): void => {
    const cpu = sampleColorLookup(data, t);
    const shader = mirrorShaderSample(data, t);

    for (const shift of [0, 8, 16, 24]) {
      expect(Math.abs(((cpu >>> shift) & 255) - ((shader >>> shift) & 255))).toBeLessThanOrEqual(1);
    }
  };

  test('gray, color and alpha keyframes agree between the CPU lerp and the shader-normalized lerp', () => {
    const lookup = new ParticleColorLookup();
    const gradients = [
      new ColorGradient([
        { t: 0, color: new Color(32, 32, 32, 1) },
        { t: 1, color: new Color(224, 224, 224, 1) },
      ]),
      new ColorGradient([
        { t: 0, color: new Color(255, 0, 0, 1) },
        { t: 0.5, color: new Color(0, 255, 0, 1) },
        { t: 1, color: new Color(0, 0, 255, 1) },
      ]),
      new ColorGradient([
        { t: 0, color: new Color(255, 255, 255, 1) },
        { t: 1, color: new Color(255, 255, 255, 0) },
      ]),
    ];

    for (const gradient of gradients) {
      const data = lookup.get(gradient);

      for (const t of [0, 0.1, 0.25, 0.41, 0.5, 0.73, 0.9, 1]) {
        expectLookupParity(data, t);
      }
    }
  });

  test('ColorOverLifetime and ColorOverSpeed declare the lookup texture as numeric, not hardware-sRGB', () => {
    const gradient = new ColorGradient([{ t: 0, color: new Color(0, 0, 0) }]);

    for (const module of [new ColorOverLifetime(gradient), new ColorOverSpeed(gradient, 0, 1)]) {
      expect(module.wgsl!().textures).toEqual([{ name: 'gradient', format: 'rgba8unorm' }]);
    }
  });
});
