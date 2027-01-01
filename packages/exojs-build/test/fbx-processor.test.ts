// @vitest-environment node
import { FbxAssetProcessor } from '../src/FbxAssetProcessor.js';

describe('FbxAssetProcessor', () => {
  test('validates processor options and emits delegate-sensitive cache identity', async () => {
    const delegate = (version: string) => ({
      id: 'fbx',
      version,
      identity: (options: Readonly<Record<string, unknown>> = {}) =>
        `converter@${version};rate=${options['animationSampleRate'] ?? 'auto'}`,
      process: vi.fn(() => Promise.resolve({ bytes: new Uint8Array(0), format: 'spatial-model', type: 'spatial-fbx' })),
    });
    const before = new FbxAssetProcessor({ delegate: delegate('1') });
    const after = new FbxAssetProcessor({ delegate: delegate('2') });
    expect(before.id).toBe('fbx');
    expect([after.version, await after.identity()]).not.toEqual([before.version, await before.identity()]);
    expect(await before.identity({ animationSampleRate: 30 })).toContain('rate=30');
    await expect(before.identity({ animationSampleRate: 0 })).rejects.toThrow(TypeError);
    await expect(before.identity({ animationSampleRate: 240 })).rejects.toThrow(TypeError);
    await expect(before.identity({ unsupportedOption: true })).rejects.toThrow(TypeError);
  });

  test('delegates cooking cleanly to an injected native FBX processor', async () => {
    const fakeBytes = new Uint8Array([0x45, 0x58, 0x4f, 0x53, 0x50, 0x4d, 0x00, 0x00]);
    const delegate = {
      id: 'fbx',
      version: '2',
      process: vi.fn(() => Promise.resolve({ bytes: fakeBytes, format: 'spatial-model', type: 'spatial-fbx' })),
    };
    const processor = new FbxAssetProcessor({ delegate });
    const result = await processor.process({
      key: 'models/hero.fbx',
      file: '/tmp/hero.fbx',
      format: 'fbx',
      type: 'spatial-fbx',
      options: { animationSampleRate: 24 },
      output: '/tmp/hero.spatial-model',
      read: () => Promise.resolve(new Uint8Array(0)),
      readDependency: () => Promise.resolve(new Uint8Array(0)),
    });
    expect(delegate.process).toHaveBeenCalledOnce();
    expect(result).toEqual({ bytes: fakeBytes, format: 'spatial-model', type: 'spatial-fbx' });
  });
});
