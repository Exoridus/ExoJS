import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { MeshMaterial, type RenderBatch, RenderTexture, Shader, Texture, TextureFormat } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, test, vi } from 'vitest';

import { sunQuadShader } from '../../../src/lighting/2d/backends/FrameLightingBackend';
import { LightQuads } from '../../../src/lighting/2d/backends/lightQuads';
import { type DensityFieldSource, DensityMedium } from '../../../src/lighting/2d/DensityMedium';
import type { LightingHost } from '../../../src/lighting/2d/LightingHost';
import { litSpriteShader } from '../../../src/lighting/2d/LitMaterial';

const source = () => {
  const first = new RenderTexture(8, 8);
  const second = new RenderTexture(8, 8);
  let current = first;
  const field: DensityFieldSource = {
    get texture() {
      return current;
    },
    bounds: { x: -40, y: 20, width: 200, height: 100 },
    layout: 'center',
    units: 'scalar',
    orientation: -1,
    destroyed: false,
    prepare: vi.fn(),
  };

  return {
    field,
    first,
    second,
    publish: () => {
      current = second;
    },
  };
};

const sunBatch = (medium: DensityMedium, texture: Texture | RenderTexture) => {
  const material = medium._createSunMaterial(sunQuadShader, { u_shadow: texture, u_normal: texture });

  return { material, batch: { material } as unknown as RenderBatch };
};

const unusedSun = {} as RenderBatch;

const stripped = <S extends Shader<never>>(shader: S): S =>
  new Shader({
    uniformSchema: shader.uniformSchema,
    glsl: shader.glsl!.vertex
      ? { vertex: stripShaderSource(shader.glsl!.vertex), fragment: stripShaderSource(shader.glsl!.fragment) }
      : stripShaderSource(shader.glsl!.fragment),
    wgsl: stripShaderSource(shader.wgsl!),
  }) as unknown as S;

describe('borrowed dynamic density medium', () => {
  test('composes into production-stripped light and sun shaders', () => {
    const { field, first, second } = source();
    const medium = new DensityMedium(field);
    const quads = new LightQuads();
    const plain = quads.createMaterial(first, first, Texture.empty);
    const light = medium._createLightMaterial(stripped(plain.shader as never), { u_shadow: first });
    const sun = medium._createSunMaterial(stripped(sunQuadShader as never), { u_shadow: first, u_normal: first });

    expect(light.shader.glsl!.fragment).toContain('mediumTransmission(mediumScatter)');
    expect(light.shader.glsl!.fragment).toContain('(surfaceTerm(toSegment) + mediumScatter)');
    expect(light.shader.wgsl).toContain('mediumTransmission(input, &mediumScatter)');
    expect(light.shader.wgsl).toContain('(surface + mediumScatter)');
    expect(sun.shader.glsl!.vertex).toContain('v_mediumWorld = world;');
    expect(sun.shader.glsl!.fragment).toContain('(surfaceTerm() + mediumSunScatter())');
    expect(sun.shader.wgsl).toContain('mediumSunTransmission(input)');
    expect(sun.shader.wgsl).toContain('(surface + mediumSunScatter(input))');
    light.destroy();
    sun.destroy();
    plain.destroy();
    quads.destroy();
    first.destroy();
    second.destroy();
  });

  test('composes once into the production-stripped forward lit-sprite shader', () => {
    const { field, first, second } = source();
    const medium = new DensityMedium(field);
    const base = new Shader({
      uniformSchema: litSpriteShader.uniformSchema,
      glsl: { fragment: stripShaderSource(litSpriteShader.glsl!.fragment) },
      wgsl: stripShaderSource(litSpriteShader.wgsl!),
    });
    const options = medium._litOptions(base, { u_lights: second });
    const lit = options.shader;

    expect(medium._litOptions(litSpriteShader, {}).shader).toBe(lit);
    expect(lit.glsl!.fragment).toContain('mediumLight(v_worldPosition, toLight, falloff * coneTerm) * tint.rgb * ((');
    expect(lit.wgsl).toContain('mediumLight(input.worldPosition, toLight, falloff * coneTerm) *');
    expect(lit.wgsl).toContain('+ mediumScatter)');
    expect(lit.wgsl).toContain('@binding(5) var u_density');
    expect(Object.keys(lit.uniformSchema)).toContain('u_mediumScattering');
    expect(options.textures).toEqual({ u_lights: second, u_density: first });
    first.destroy();
    second.destroy();
  });

  test('validates units, sample budget and numeric optical properties', () => {
    const { field, first, second } = source();
    expect(() => new DensityMedium({ ...field, layout: 'staggered' })).toThrow('centered scalar');
    expect(() => new DensityMedium({ ...field, units: 'domain' })).toThrow('centered scalar');
    expect(() => new DensityMedium(field, { samples: 65 })).toThrow('samples');
    expect(() => new DensityMedium(field, { densityScale: Infinity })).toThrow('densityScale');
    expect(() => new DensityMedium(field, { extinction: [-1, 0, 1] })).toThrow('extinction');
    expect(() => new DensityMedium(field, { scattering: [0.5, 1.5, 0] })).toThrow('scattering');
    expect(() => new DensityMedium(field, { scattering: NaN })).toThrow('scattering');
    expect(() => new DensityMedium(field, { scatteringDepth: -1 })).toThrow('scatteringDepth');
    expect(new DensityMedium(field, { scattering: 0.25 }).scattering).toEqual([0.25, 0.25, 0.25]);
    const medium = new DensityMedium(field);
    expect(() => {
      medium.samples = 2.5;
    }).toThrow();
    expect(() => {
      medium.extinction = NaN;
    }).toThrow();
    first.destroy();
    second.destroy();
  });

  test('resolves publication at draw time and keeps borrowed textures alive', () => {
    const { field, first, second, publish } = source();
    const medium = new DensityMedium(field, { extinction: [0.01, 0.02, 0.04], samples: 32, channel: 1 });
    const quads = new LightQuads();
    const material = quads.createMaterial(first, first, Texture.empty, medium);
    const bind = vi.spyOn(material, 'setTexture');
    const batches = [{ material } as unknown as RenderBatch];
    const sun = sunBatch(medium, first);
    const sunBind = vi.spyOn(sun.material, 'setTexture');
    const backend = {} as RenderBackend;
    medium._bind(backend, batches, sun.batch);
    expect(field.prepare).toHaveBeenCalledWith(backend);
    expect(material._getTextureValue('u_density')).toBe(first);
    expect(sun.material._getTextureValue('u_density')).toBe(first);
    expect(bind).not.toHaveBeenCalled();
    expect(sun.material.shader.wgsl).toContain('@binding(5)');
    publish();
    medium.densityScale = 3;
    medium._bind(backend, batches, sun.batch);
    expect(bind).toHaveBeenLastCalledWith('u_density', second);
    expect(sunBind).toHaveBeenLastCalledWith('u_density', second);
    sun.material.destroy();
    quads.destroy();
    material.destroy();
    expect(first.destroyed).toBe(false);
    expect(second.destroyed).toBe(false);
    first.destroy();
    second.destroy();
  });

  test('prepares a lit sprite field once per frame and again only for a newly published surface', () => {
    const { field, first, second, publish } = source();
    const medium = new DensityMedium(field);
    const material = new MeshMaterial(medium._litOptions(litSpriteShader, { u_normalMap: first, u_lights: first }));
    const stats = { frame: 0 };
    const host = { rendering: { backend: {} as RenderBackend, stats } } as unknown as LightingHost;

    medium._bindLit(material, host);
    medium._bindLit(material, host);
    expect(field.prepare).toHaveBeenCalledTimes(1);
    publish();
    medium._bindLit(material, host);
    expect(field.prepare).toHaveBeenCalledTimes(2);
    expect(material._getTextureValue('u_density')).toBe(second);
    // Settings apply on the next queued sprite even within a frame.
    medium.densityScale = 3;
    medium._bindLit(material, host);
    expect(field.prepare).toHaveBeenCalledTimes(2);
    expect((material.uniforms as unknown as Record<string, { w: number }>).u_mediumExtinction!.w).toBe(3);
    stats.frame = 1;
    medium._bindLit(material, host);
    expect(field.prepare).toHaveBeenCalledTimes(3);
    expect(() => new DensityMedium({ ...field, destroyed: true })._bindLit(material, host)).toThrow('destroyed');
    material.destroy();
    first.destroy();
    second.destroy();
  });

  test('requires exactly one match for every density composition boundary', () => {
    const { field } = source();
    const twice = litSpriteShader.glsl!.fragment.replace(/lit\s*\+=\s*tint\.rgb[^;]*;/, match => `${match}\n${match}`);

    expect(() =>
      new DensityMedium(field)._litOptions(
        new Shader({ uniformSchema: litSpriteShader.uniformSchema, glsl: { fragment: twice }, wgsl: litSpriteShader.wgsl! }),
        {},
      ),
    ).toThrow('exactly one match');
  });

  test('does no field work without a medium and rejects a destroyed borrowed field', () => {
    const { field, first, second } = source();
    const quads = new LightQuads();
    const material = quads.createMaterial(first, first, Texture.empty);
    expect(material.shader.wgsl).not.toContain('mediumTransmission');
    material.destroy();
    expect(field.prepare).not.toHaveBeenCalled();
    const destroyed = new DensityMedium({ ...field, destroyed: true });
    expect(() => destroyed._bind({} as RenderBackend, [], unusedSun)).toThrow('destroyed');
    quads.destroy();
    first.destroy();
    second.destroy();
  });

  test('states the native WebGPU float32 texture-binding capability boundary explicitly', () => {
    const { field, first, second } = source();
    const fullFloat = new RenderTexture(8, 8, { format: TextureFormat.Rgba32F });
    const medium = new DensityMedium({ ...field, texture: fullFloat });
    const backend = {
      backendType: RenderBackendType.WebGpu,
      getColorFormatCapabilities: () => ({ filterable: false }),
    } as unknown as RenderBackend;
    expect(() => medium._bind(backend, [], unusedSun)).toThrow('float32-filterable');
    expect(fullFloat.destroyed).toBe(false);
    fullFloat.destroy();
    first.destroy();
    second.destroy();
  });

  test.each([
    { x: 1e9, y: 0, width: 32, height: 100 },
    { x: 0, y: -1e9, width: 100, height: 16 },
    { x: 3e38, y: 0, width: 3e38, height: 100 },
    { x: 0, y: 3e38, width: 100, height: 3e38 },
    { x: 0, y: 0, width: 2 ** -130, height: 100 },
    { x: 0, y: 0, width: 100, height: 2 ** -130 },
  ])('rejects unusable absolute shader domains before field preparation: %o', bounds => {
    const { field, first, second } = source();
    const medium = new DensityMedium({ ...field, bounds });
    expect(() => medium._bind({} as RenderBackend, [], unusedSun)).toThrow('float32');
    expect(field.prepare).not.toHaveBeenCalled();
    first.destroy();
    second.destroy();
  });

  test.each([
    { x: 1e9, y: -1e9, width: 128, height: 128 },
    { x: 0, y: 0, width: 2 ** -126, height: 2 ** -126 },
  ])('accepts distinct float32 corners and normal denominator extents: %o', bounds => {
    const { field, first, second } = source();
    const medium = new DensityMedium({ ...field, bounds });
    const backend = {} as RenderBackend;
    const sun = sunBatch(medium, first);
    expect(() => medium._bind(backend, [], sun.batch)).not.toThrow();
    expect(field.prepare).toHaveBeenCalledWith(backend);
    sun.material.destroy();
    first.destroy();
    second.destroy();
  });

  test('validates addition of rounded shader operands, not only the CPU endpoint', () => {
    const { field, first, second } = source();
    const bounds = { x: 3.4028234663852886e38 - 0.49 * 2 ** 104, y: 0, width: 0.51 * 2 ** 104, height: 100 };
    expect(Number.isFinite(Math.fround(bounds.x + bounds.width))).toBe(true);
    const medium = new DensityMedium({ ...field, bounds });
    expect(() => medium._bind({} as RenderBackend, [], unusedSun)).toThrow('float32');
    expect(field.prepare).not.toHaveBeenCalled();
    first.destroy();
    second.destroy();
  });
});
