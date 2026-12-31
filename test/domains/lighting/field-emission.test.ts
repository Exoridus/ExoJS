import { type RenderBackend } from '@codexo/exojs/rendering/sdk';
import { type PassContext, RenderTexture, Shader, ShaderFilter, TextureFormat, View } from '@codexo/exojs/rendering';
import { RenderBackendType } from '@codexo/exojs/rendering';
import { stripShaderSource } from '@codexo/exojs-build/shader-strip';
import { describe, expect, test, vi } from 'vitest';

import { cascadeUniforms } from '../../../src/lighting/2d/backends/radianceField';
import { transportCascadeShader } from '../../../src/lighting/2d/backends/transportShaders';
import type { DensityFieldSource } from '../../../src/lighting/2d/DensityMedium';
import { FieldEmission } from '../../../src/lighting/2d/FieldEmission';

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
    destroy: () => {
      first.destroy();
      second.destroy();
    },
  };
};

const fakePass = (backend = {} as RenderBackend) => ({ backend, drawBatch: vi.fn() });

const values = (uniform: { x: number; y: number; z: number; w: number }): number[] => [uniform.x, uniform.y, uniform.z, uniform.w];

describe('borrowed field emission', () => {
  test('gathers along both production-stripped cascade walks and writes its terms at build time', () => {
    const { field, first, second, publish, destroy } = source();
    const emission = new FieldEmission(field, {
      color: [1, 0.5, 0.25],
      intensity: 2,
      threshold: 0.25,
      radius: 40,
      samples: 12,
      channel: 2,
    });
    const base = transportCascadeShader(cascadeUniforms);
    const cascade = emission._composeCascade(
      new Shader({
        uniformSchema: base.uniformSchema,
        glsl: stripShaderSource(base.glsl!.fragment),
        wgsl: stripShaderSource(base.wgsl!),
      }),
      19,
    );

    expect(cascade.glsl!.fragment.match(/walked\.radiance \+= fieldEmissionAlong\(near, walked\.transmittance > 0\.0 \?/g)).toHaveLength(2);
    expect(cascade.wgsl!.match(/var walked = traceSegment/g)).toHaveLength(2);
    expect(cascade.wgsl).toContain('@group(1) @binding(19) var uEmissionField');
    expect(cascade.wgsl).toContain('@group(1) @binding(20) var uEmissionFieldSampler');
    expect(emission._composeCascade(base, 23).wgsl).toContain('@group(1) @binding(24) var uEmissionFieldSampler');
    expect(() => emission._composeCascade({ uniformSchema: {}, glsl: { fragment: 'void main() {}' }, wgsl: null }, 19)).toThrow(
      'field emission composition boundary',
    );

    const filter = new ShaderFilter({ shader: cascade });
    const backend = {} as RenderBackend;

    expect(emission._writeCascade(filter.uniforms, backend)).toBe(first);
    expect(field.prepare).toHaveBeenCalledWith(backend);

    const uniforms = filter.uniforms as unknown as Record<string, { x: number; y: number; z: number; w: number }>;

    expect(values(uniforms.uEmissionDomain!)).toEqual([-40, 20, 200, 100]);
    expect(values(uniforms.uEmissionControls!)).toEqual([12, -1, 2, 0.25]);
    expect(values(uniforms.uEmissionColor!)).toEqual([2, 1, 0.5, Math.fround(1 / 40)]);
    publish();
    expect(emission._writeCascade(filter.uniforms, backend)).toBe(second);
    filter.destroy();
    destroy();
  });

  test('defaults to the temperature channel and validates every setting', () => {
    const { field, destroy } = source();
    const emission = new FieldEmission(field);

    expect(emission.channel).toBe(1);
    expect(emission.color).toEqual([1, 1, 1]);
    expect([emission.intensity, emission.threshold, emission.radius, emission.samples]).toEqual([1, 0, 64, 16]);
    expect(() => new FieldEmission({ ...field, layout: 'staggered' })).toThrow('centered scalar');
    expect(() => new FieldEmission({ ...field, units: 'domain-per-second' })).toThrow('centered scalar');
    expect(() => new FieldEmission(field, { channel: 4 as never })).toThrow('channel');
    expect(() => new FieldEmission(field, { samples: 0 })).toThrow('samples');
    expect(() => new FieldEmission(field, { samples: 65 })).toThrow('samples');
    expect(() => new FieldEmission(field, { radius: 0 })).toThrow('radius');
    expect(() => new FieldEmission(field, { radius: Infinity })).toThrow('radius');
    expect(() => new FieldEmission(field, { intensity: -1 })).toThrow('intensity');
    expect(() => new FieldEmission(field, { threshold: NaN })).toThrow('threshold');
    expect(() => new FieldEmission(field, { color: [1, -1, 1] })).toThrow('color');
    expect(() => new FieldEmission(field, { color: [1, 1] as never })).toThrow('color');
    expect(() => {
      emission.samples = 2.5;
    }).toThrow('samples');
    emission.color = 2;
    expect(emission.color).toEqual([2, 2, 2]);
    destroy();
  });

  test('resolves publication at draw time and uploads its domain, gather and colour', () => {
    const { field, first, second, publish, destroy } = source();
    const emission = new FieldEmission(field, { color: [1, 0.5, 0.25], intensity: 2, threshold: 0.1, radius: 10, samples: 24, channel: 0 });
    const resources = emission._createDraw();
    const pass = fakePass();
    const view = new View(0, 0, 100, 100);

    resources.draw(pass as unknown as PassContext, view);
    expect(field.prepare).toHaveBeenCalledWith(pass.backend);
    const [batch, options] = pass.drawBatch.mock.calls[0]!;
    const material = batch.material;

    expect(options).toEqual({ view });
    expect(batch.count).toBe(1);
    expect(material.textures['u_emission']).toBe(first);
    expect(values(material.uniforms.u_emissionDomain)).toEqual([-40, 20, 200, 100]);
    expect(values(material.uniforms.u_emissionRect)).toEqual([-50, 10, 220, 120]);
    expect(values(material.uniforms.u_emissionControls)).toEqual([24, -1, 0, Math.fround(0.1)]);
    expect(values(material.uniforms.u_emissionColor)).toEqual([2, 1, 0.5, 10]);

    publish();
    emission.radius = 5;
    resources.draw(pass as unknown as PassContext, view);
    expect(material.textures['u_emission']).toBe(second);
    expect(values(material.uniforms.u_emissionRect)).toEqual([-45, 15, 210, 110]);
    expect(batch.count).toBe(1);

    resources.destroy();
    expect(first.destroyed).toBe(false);
    expect(second.destroyed).toBe(false);
    destroy();
  });

  test('rejects a destroyed field, an unusable domain and an unfilterable WebGPU binding before drawing', () => {
    const { field, destroy } = source();
    const pass = fakePass();
    const destroyed = new FieldEmission({ ...field, destroyed: true })._createDraw();
    expect(() => destroyed.draw(pass as unknown as PassContext, new View(0, 0, 1, 1))).toThrow('destroyed');
    const far = new FieldEmission({ ...field, bounds: { x: 1e9, y: 0, width: 32, height: 32 } })._createDraw();
    expect(() => far.draw(pass as unknown as PassContext, new View(0, 0, 1, 1))).toThrow('float32');
    expect(field.prepare).not.toHaveBeenCalled();

    const fullFloat = new RenderTexture(8, 8, { format: TextureFormat.Rgba32F });
    const unfilterable = new FieldEmission({ ...field, texture: fullFloat })._createDraw();
    const webGpu = fakePass({
      backendType: RenderBackendType.WebGpu,
      getColorFormatCapabilities: () => ({ filterable: false }),
    } as unknown as RenderBackend);
    expect(() => unfilterable.draw(webGpu as unknown as PassContext, new View(0, 0, 1, 1))).toThrow('float32-filterable');
    expect(pass.drawBatch).not.toHaveBeenCalled();
    expect(webGpu.drawBatch).not.toHaveBeenCalled();
    expect(fullFloat.destroyed).toBe(false);

    for (const resources of [destroyed, far, unfilterable]) {
      resources.destroy();
    }

    fullFloat.destroy();
    destroy();
  });
});
