import { MeshMaterial } from '#rendering/material/MeshMaterial';
import type { PipelineState } from '#rendering/material/pipelineState';
import { Shader } from '#rendering/shader/Shader';

const shader = (): Shader => new Shader({ wgsl: '@fragment fn fragmentMain() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }' });

describe('material pipeline state', () => {
  test('ordinary materials share immutable painter state without enabling depth or culling', () => {
    const first = new MeshMaterial({ shader: shader() });
    const second = new MeshMaterial({ shader: shader() });

    expect(first.pipeline).toBe(second.pipeline);
    expect(first.pipeline).toEqual({ depthTest: false, depthWrite: false, depthCompare: 'less-equal', cullMode: 'none', frontFace: 'ccw' });
    expect(Object.isFrozen(first.pipeline)).toBe(true);
  });

  test('legacy writesDepth remains always-pass and explicit state takes precedence', () => {
    const legacy = new MeshMaterial({ shader: shader(), writesDepth: true });
    const explicit = new MeshMaterial({ shader: shader(), writesDepth: true, pipeline: { depthWrite: false, depthTest: true } });

    expect(legacy.pipeline.depthTest).toBe(false);
    expect(legacy.pipeline.depthWrite).toBe(true);
    expect(explicit.writesDepth).toBe(false);
    expect(explicit.pipeline.depthTest).toBe(true);
  });

  test('caller mutation cannot change a material pipeline or its key', () => {
    const pipeline = { depthTest: true, depthCompare: 'less' as const, cullMode: 'back' as const };
    const material = new MeshMaterial({ shader: shader(), pipeline });
    const key = material.pipelineKey;

    pipeline.depthTest = false;
    expect(material.pipeline.depthTest).toBe(true);
    expect(material.pipelineKey).toBe(key);
    expect(Object.isFrozen(material.pipeline)).toBe(true);
  });

  test('pipeline identities distinguish depth testing, writes, comparison, culling and winding', () => {
    const shared = shader();
    const states: Array<Partial<PipelineState>> = [
      {},
      { depthTest: true },
      { depthWrite: true },
      { depthTest: true, depthCompare: 'greater' },
      { cullMode: 'back' },
      { cullMode: 'front' },
      { cullMode: 'back', frontFace: 'cw' },
    ];
    const keys = states.map(pipeline => new MeshMaterial({ shader: shared, pipeline }).pipelineKey);

    expect(new Set(keys).size).toBe(states.length);
    expect(new MeshMaterial({ shader: shared, pipeline: { depthTest: true } }).pipelineKey).toBe(keys[1]);
  });

  test('invalid JavaScript state is rejected before GPU state is touched', () => {
    for (const invalid of [null, 1, 'state', []]) {
      expect(() => new MeshMaterial({ shader: shader(), pipeline: invalid as unknown as Partial<PipelineState> })).toThrow(TypeError);
    }

    expect(
      () => new MeshMaterial({ shader: shader(), pipeline: { depthCompare: 'unknown' } as unknown as Partial<PipelineState> }),
    ).toThrow(RangeError);
    expect(() => new MeshMaterial({ shader: shader(), pipeline: { cullMode: 'both' } as unknown as Partial<PipelineState> })).toThrow(
      RangeError,
    );
  });
});
