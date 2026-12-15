import { readFileSync } from 'node:fs';

import { Color } from '@codexo/exojs';

import { ColorGradient } from '../src/distributions/ColorGradient';
import { ColorOverLifetime } from '../src/modules/ColorOverLifetime';
import { ColorOverSpeed } from '../src/modules/ColorOverSpeed';
import { ParticleColorLookup, sampleColorLookup } from '../src/modules/particleLookup';
import { meshParticleWgsl } from '../src/renderModes/MeshParticles';
import { quadParticleWgsl } from '../src/renderModes/QuadParticles';
import { ribbonParticleWgsl } from '../src/renderModes/RibbonParticles';
import { trailParticleWgsl } from '../src/renderModes/TrailParticles';

// Vitest stubs shader-module imports to empty strings, so the sources are read from disk.
const shaderSource = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const particleFragmentGlsl = shaderSource('../src/renderers/shaders/particle.frag');
const particleVertexGlsl = shaderSource('../src/renderers/shaders/particle.vert');
const meshVertexGlsl = shaderSource('../src/renderModes/shaders/mesh.vert');
const ribbonFragmentGlsl = shaderSource('../src/renderModes/shaders/ribbon.frag');
const ribbonVertexGlsl = shaderSource('../src/renderModes/shaders/ribbon.vert');
const trailFragmentGlsl = shaderSource('../src/renderModes/shaders/trail.frag');
const trailVertexGlsl = shaderSource('../src/renderModes/shaders/trail.vert');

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
  test('quad particles (particle.vert) decode the authored tint', () => {
    decodesGlslTint(particleVertexGlsl);
  });

  test('mesh particles (mesh.vert) decode the authored tint', () => {
    decodesGlslTint(meshVertexGlsl);
  });

  test('ribbon particles (ribbon.vert) decode the authored tint', () => {
    decodesGlslTint(ribbonVertexGlsl);
  });

  test('trail particles (trail.vert) decode the authored tint', () => {
    decodesGlslTint(trailVertexGlsl);
  });

  test('WGSL quad/mesh/ribbon/trail particles decode the authored tint', () => {
    for (const wgsl of [quadParticleWgsl, meshParticleWgsl, ribbonParticleWgsl, trailParticleWgsl]) {
      decodesWgslTint(wgsl);
    }
  });
});

describe('particle colour rendering - fragment stage', () => {
  // The tint decode lives entirely in the vertex stage. The fragment stage's
  // sample/tint combine now carries the same sample-alpha association on both
  // backends: GLSL under u_associateSample, WGSL under uniforms.flags.x, each
  // set from the backend's texture policy.
  test('GLSL fragment stages associate a straight-alpha sample under the backend flag', () => {
    for (const source of [particleFragmentGlsl, ribbonFragmentGlsl, trailFragmentGlsl]) {
      expect(source).toContain('uniform float u_associateSample;');
      expect(source).toContain('texel.rgb * texel.a');
      expect(source).toContain('fragColor = texel * v_color;');
    }
  });

  test('WGSL fragment stages keep their existing sample-alpha association', () => {
    for (const wgsl of [quadParticleWgsl, meshParticleWgsl, ribbonParticleWgsl, trailParticleWgsl]) {
      expect(wgsl).toContain('uniforms.flags.x > 0.5');
    }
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
