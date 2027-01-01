// @vitest-environment node
import { FbxAssetProcessor } from '../src/FbxAssetProcessor.js';

describe('FbxAssetProcessor', () => {
  test('validates processor options and emits deterministic cache identity', () => {
    const processor = new FbxAssetProcessor();
    expect(processor.id).toBe('fbx');
    expect(processor.version).toBe('1');
    expect(processor.identity()).toBe('exojs-fbx@7400;cooked@1;rate=auto');
    expect(processor.identity({ animationSampleRate: 30 })).toBe('exojs-fbx@7400;cooked@1;rate=30');
    expect(() => processor.identity({ animationSampleRate: 0 })).toThrow(TypeError);
    expect(() => processor.identity({ animationSampleRate: 240 })).toThrow(TypeError);
    expect(() => processor.identity({ unsupportedOption: true })).toThrow(TypeError);
  });

  test('delegates cooking cleanly to an injected native FBX processor', async () => {
    const fakeBytes = new Uint8Array([0x45, 0x58, 0x4f, 0x46, 0x42, 0x58, 0x00, 0x00]);
    const delegate = {
      id: 'fbx',
      version: '1',
      process: vi.fn(() => Promise.resolve({ bytes: fakeBytes, format: 'exofbx', type: 'spatial-fbx' })),
    };
    const processor = new FbxAssetProcessor({ delegate });
    const result = await processor.process({
      key: 'models/hero.fbx',
      file: '/tmp/hero.fbx',
      format: 'fbx',
      type: 'spatial-fbx',
      options: { animationSampleRate: 24 },
      output: '/tmp/hero.exofbx',
      read: () => Promise.resolve(new Uint8Array(0)),
      readDependency: () => Promise.resolve(new Uint8Array(0)),
    });
    expect(delegate.process).toHaveBeenCalledOnce();
    expect(result).toEqual({ bytes: fakeBytes, format: 'exofbx', type: 'spatial-fbx' });
  });
});
