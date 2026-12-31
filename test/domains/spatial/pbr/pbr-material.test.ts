import { DataTexture, ScaleModes, Texture, TextureFormat, WrapModes } from '@codexo/exojs/rendering';
import { describe, expect, test } from 'vitest';

import { LitMaterial3D } from '#rendering/3d/LitMaterial3D';
import { PbrEnvironment } from '#rendering/3d/pbr/PbrEnvironment';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { transformPbrUv } from '#rendering/3d/pbr/pbrTextureBindings';
import { UnlitMaterial3D } from '#rendering/3d/UnlitMaterial3D';

describe('native PBR material semantics and ownership', () => {
  test('retains linear factors and alpha exactly, with glTF defaults and independent native shader lifetime', () => {
    const first = new PbrMaterial3D({ baseColorFactor: [0.25, 0.5, 0.75, 0.3] });
    const second = new PbrMaterial3D();
    const shader = first.shader!;
    const parameters = first.textureBindings.textures[8] as DataTexture<TextureFormat.Rgba32F>;
    const neutral = first.textureBindings.textures[0] as DataTexture<TextureFormat.Rgba8>;
    const lit = new LitMaterial3D();
    const unlit = new UnlitMaterial3D();

    try {
      expect(parameters.buffer[0]).toBe(0.25);
      expect(parameters.buffer[3]).toBeCloseTo(0.3, 7);
      expect(neutral).toBeInstanceOf(DataTexture);
      expect([...neutral.buffer]).toEqual([255, 255, 255, 255]);
      expect(second.textureBindings.textures[0]).toBe(neutral);
      expect(second.baseColorFactor).toEqual([1, 1, 1, 1]);
      expect(second.metallicFactor).toBe(1);
      expect(second.roughnessFactor).toBe(1);
      expect(second.emissiveFactor).toEqual([0, 0, 0]);
      expect(second.alphaMode).toBe('OPAQUE');
      expect(second.alphaCutoff).toBe(0.5);
      expect(second.doubleSided).toBe(false);
      expect(second.shader).toBe(shader);
      expect(lit.textureBindings).toBeNull();
      expect(unlit.textureBindings).toBeNull();
      expect(lit.shader).toBeNull();
      expect(unlit.shader).toBeNull();
      first.destroy();
      expect(parameters.destroyed).toBe(true);
      expect(shader.destroyed).toBe(false);
      expect(neutral.destroyed).toBe(false);
      second.destroy();
      expect(shader.destroyed).toBe(true);
      expect(neutral.destroyed).toBe(true);
    } finally {
      first.destroy();
      second.destroy();
      lit.destroy();
      unlit.destroy();
    }
  });

  test('copies per-slot sampler/UV metadata without mutating or destroying borrowed textures', () => {
    const texture = new Texture(null, { colorSpace: 'srgb', premultiplyAlpha: false });
    const sampler = {
      minFilter: ScaleModes.LinearMipmapNearest,
      magFilter: ScaleModes.Nearest as const,
      wrapS: WrapModes.Repeat,
      wrapT: WrapModes.ClampToEdge,
    };
    const offset: [number, number] = [0.2, 0.3];
    const material = new PbrMaterial3D({
      baseColorTexture: { texture, texCoord: 1, offset, rotation: Math.PI / 2, scale: [2, 3], sampler },
    });

    try {
      offset[0] = 100;
      sampler.wrapT = WrapModes.Repeat;
      expect(material.baseColorTexture?.offset).toEqual([0.2, 0.3]);
      expect(material.textureBindings.samplers?.[0]?.wrapT).toBe(WrapModes.ClampToEdge);
      expect(material.textureBindings.samplers?.[0]?.magFilter).toBe(ScaleModes.Nearest);
      const transformed = transformPbrUv(material.baseColorTexture!, 0.25, 0.5);
      expect(transformed[0]).toBeCloseTo(-1.3, 7);
      expect(transformed[1]).toBeCloseTo(0.8, 7);
      material.destroy();
      expect(texture.destroyed).toBe(false);
    } finally {
      material.destroy();
      texture.destroy();
    }
  });

  test('validates role color spaces and preserves the previous binding after rejected edits', () => {
    const color = new Texture(null, { colorSpace: 'srgb', premultiplyAlpha: false });
    const data = new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba8 });
    const material = new PbrMaterial3D({ baseColorTexture: { texture: color }, metallicRoughnessTexture: { texture: data } });

    try {
      expect(() => {
        material.normalTexture = { texture: color };
      }).toThrow('colorSpace: none');
      expect(() => {
        material.baseColorTexture = { texture: data };
      }).toThrow('srgb or linear-srgb');
      expect(material.baseColorTexture?.texture).toBe(color);
      expect(() => {
        material.environment = { destroyed: false, intensity: 1, rotation: 0 } as PbrEnvironment;
      }).toThrow('live PbrEnvironment');
      expect(material.environment).toBeNull();
      expect(() => new PbrMaterial3D({ environment: Object.create(PbrEnvironment.prototype) as PbrEnvironment })).toThrow(
        'live PbrEnvironment',
      );
      expect(() => {
        material.roughnessFactor = -0.5;
      }).toThrow();
      expect(material.roughnessFactor).toBe(1);
      material.alphaMode = 'MASK';
      expect(material.transparency).toBe('cutout');
      material.alphaMode = 'BLEND';
      expect(material.transparency).toBe('sorted');
      material.doubleSided = true;
      expect(material.cullMode).toBe('none');
      material.emissiveFactor = [4, 2, 1];
      expect(material.emissiveFactor).toEqual([4, 2, 1]);
    } finally {
      material.destroy();
      color.destroy();
      data.destroy();
    }
  });

  test('releases parameter and shader resources even when a destruction observer throws', () => {
    const material = new PbrMaterial3D();
    const shader = material.shader!;
    const parameters = material.textureBindings.textures[8]!;
    material.onDestroy.add(() => {
      throw new Error('material observer failed');
    });
    expect(() => material.destroy()).toThrow('material observer failed');
    expect(parameters.destroyed).toBe(true);
    expect(shader.destroyed).toBe(true);
    expect(() => material.destroy()).not.toThrow();
  });

  test('clones editable state for local overrides while borrowing textures and the reusable environment', () => {
    const texture = new Texture(null, { colorSpace: 'srgb', premultiplyAlpha: false });
    const environment = new PbrEnvironment(
      { width: 1, height: 1, data: new Float32Array([1, 1, 1]) },
      { irradianceSize: 1, specularSize: 2, brdfSize: 2, sampleCount: 8 },
    );
    const source = new PbrMaterial3D({
      baseColorFactor: [0.2, 0.4, 0.8, 0.6],
      baseColorTexture: { texture, texCoord: 1, offset: [0.2, 0.3] },
      metallicFactor: 0.7,
      roughnessFactor: 0.6,
      normalScale: 0.8,
      emissiveFactor: [1, 2, 3],
      environment,
    });
    source.color = 0xaabbcc;
    source.opacity = 0.75;
    source.transparency = 'wboit';
    source.cullMode = 'front';
    const local = source.clone({ roughnessFactor: 0.2 });
    const cutout = source.clone({ alphaMode: 'MASK', doubleSided: true, environment: null });

    try {
      expect(local.baseColorFactor).toEqual(source.baseColorFactor);
      expect(local.baseColorFactor).not.toBe(source.baseColorFactor);
      expect(local.emissiveFactor).toEqual([1, 2, 3]);
      expect(local.normalScale).toBe(0.8);
      expect(local.metallicFactor).toBe(0.7);
      expect(local.roughnessFactor).toBe(0.2);
      expect(local.baseColorTexture).not.toBe(source.baseColorTexture);
      expect(local.baseColorTexture?.texture).toBe(texture);
      expect(local.baseColorTexture?.offset).toEqual([0.2, 0.3]);
      expect(local.environment).toBe(environment);
      expect(local.color).toBe(source.color);
      expect(local.opacity).toBe(source.opacity);
      expect(local.transparency).toBe('wboit');
      expect(local.cullMode).toBe('front');
      expect(local.shader).toBe(source.shader);
      expect(local.textureBindings.textures[8]).not.toBe(source.textureBindings.textures[8]);
      expect(cutout.alphaMode).toBe('MASK');
      expect(cutout.doubleSided).toBe(true);
      expect(cutout.environment).toBeNull();
      local.baseColorFactor = [1, 0, 0, 1];
      expect(source.baseColorFactor).toEqual([0.2, 0.4, 0.8, 0.6]);
      expect(source.roughnessFactor).toBe(0.6);
      source.destroy();
      expect(local.destroyed).toBe(false);
      expect(local.shader?.destroyed).toBe(false);
      expect(texture.destroyed).toBe(false);
      expect(environment.destroyed).toBe(false);
      expect(() => source.clone()).toThrow('destroyed');
    } finally {
      source.destroy();
      local.destroy();
      cutout.destroy();
      texture.destroy();
      environment.destroy();
    }
  });
});

test('shares programs by map presence, keeps mutable factors local and releases the dense environment stack', () => {
  const data = new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba8 });
  const map = { texture: data };
  const light = new PbrEnvironment(
    { width: 4, height: 2, data: new Float32Array(24).fill(1) },
    { specularSize: 4, irradianceSize: 4, brdfSize: 4, sampleCount: 4 },
  );
  const base = new PbrMaterial3D({ ior: 0, emissiveStrength: 8, environment: light });
  const coat = base.clone({ clearcoatTexture: map });
  const dense = coat.clone({ clearcoatNormalTexture: map, clearcoatRoughnessTexture: map, specularTexture: map });
  const copy = dense.clone({ ior: 2, specularColorFactor: [2, 0.1, 1] });
  const atlas = dense.textureBindings.textures[7]!;

  try {
    expect(base.textureBindings.textures).toHaveLength(9);
    expect(coat.textureBindings.textures).toHaveLength(10);
    expect(coat.shader).not.toBe(dense.shader);
    expect(copy.shader).toBe(dense.shader);
    expect(dense.shader?.gpuSource).toMatch(/specular\.a \*= select\(.*ctrl\.opaqueMask & \(1u << 9u\)/);
    expect(copy.textureBindings.textures[7]).toBe(atlas);
    expect(copy.emissiveStrength).toBe(8);
    expect(dense.ior).toBe(0);
    expect(() => {
      copy.ior = 0.99;
    }).toThrow();
    expect(copy.ior).toBe(2);
    expect(() => {
      copy.clearcoatFactor = 1.1;
    }).toThrow();
    expect(() => {
      copy.emissiveStrength = -1;
    }).toThrow();
    expect(() => base.clone({ specularColorTexture: map })).toThrow(/srgb/);
    copy.environment = null;
    expect(copy.textureBindings.textures[7]).not.toBe(atlas);
    expect(copy.textureBindings.textures[5]).toBe(data);
  } finally {
    for (const item of [base, coat, dense, copy, light]) {
      item.destroy();
    }

    expect(data.destroyed).toBe(false);
    expect(atlas.destroyed).toBe(true);
    data.destroy();
  }
});

test('keeps opaque shaders free of refraction and validates live optical state before publishing', () => {
  const base = new PbrMaterial3D({ metallicFactor: 0 });
  const glass = base.clone({ transmissionFactor: 0, thicknessFactor: 0.4 });
  const copy = glass.clone({ transmissionFactor: 1 });

  try {
    expect(base.textureBindings.textures[8]?.width).toBe(24);
    expect(base.shader?.gpuSource).not.toContain('pbrTransmit');
    expect(base.shader?.fragmentSource).not.toContain('pbrVolume');
    expect(() => {
      base.transmissionFactor = 1;
    }).toThrow(/clone/);
    expect(glass.shader).toBe(copy.shader);
    expect(glass.needsSceneColor).toBe(false);
    expect(copy.needsSceneColor).toBe(true);
    expect(copy.transparency).toBe('opaque');
    expect(copy.castShadow).toBe(false);
    copy.ior = 0;
    expect(copy.needsSceneColor).toBe(false);
    copy.ior = 1.5;
    copy.metallicFactor = 1;
    expect(copy.needsSceneColor).toBe(false);
    expect(() => {
      glass.transmissionFactor = 2;
    }).toThrow();
    expect(() => {
      glass.thicknessFactor = -1;
    }).toThrow();
    expect(() => {
      glass.attenuationColor = [1, -1, 0];
    }).toThrow();
    expect(() => {
      glass.attenuationDistance = 0;
    }).toThrow();
    expect(glass.attenuationDistance).toBe(Infinity);
    expect(glass.thicknessFactor).toBe(0.4);
  } finally {
    copy.destroy();
    glass.destroy();
    base.destroy();
  }
});
