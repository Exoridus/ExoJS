import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { expect, test, vi } from 'vitest';

import { GltfAssetType } from '#gltf/GltfAssetType';

import { createGltfLoader, fixtureSource, glbBytes, type JsonRecord } from './gltfTestData';

const extension = 'EXT_meshopt_compression';

const compressedBox = async () => {
  await MeshoptEncoder.ready;
  const fixture = fixtureSource('BoxInterleaved');
  const json = fixture.json as JsonRecord;
  const original = fixture.buffers![0]!;
  const views = json.bufferViews as Array<{ buffer: number; byteOffset: number; byteLength: number; extensions?: object }>;
  const indices = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(original, 576, 72), 36, 2, 'INDICES');
  const vertices = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(original, 0, 576), 24, 24, 'ATTRIBUTES', 0);
  const encoded = new Uint8Array(indices.length + vertices.length);
  encoded.set(indices);
  encoded.set(vertices, indices.length);
  json.extensionsUsed = [extension];
  json.extensionsRequired = [extension];
  json.buffers = [{ byteLength: encoded.length }, { byteLength: original.byteLength, extensions: { [extension]: { fallback: true } } }];
  views[0]!.buffer = 1;
  views[0]!.extensions = { [extension]: { buffer: 0, byteLength: indices.length, byteStride: 2, count: 36, mode: 'INDICES' } };
  views[1]!.buffer = 1;
  views[1]!.extensions = {
    [extension]: { buffer: 0, byteOffset: indices.length, byteLength: vertices.length, byteStride: 24, count: 24, mode: 'ATTRIBUTES' },
  };

  return { json, encoded, original };
};

test('decodes an interleaved Khronos mesh and indices from a required meshopt GLB without fallback bytes', async () => {
  const { json, encoded } = await compressedBox();
  const loader = createGltfLoader();
  const type = new GltfAssetType(MeshoptDecoder);

  try {
    const raw = await loader.load({ type, source: fixtureSource('BoxInterleaved') });
    const compressed = await loader.load({ type, source: glbBytes(json, encoded.buffer) });
    expect(compressed.accessors).toEqual(raw.accessors);
    expect(compressed.getMesh(0).primitives[0]!.geometry.vertices).toEqual(raw.getMesh(0).primitives[0]!.geometry.vertices);
    expect(compressed.getMesh(0).primitives[0]!.geometry.indices).toEqual(raw.getMesh(0).primitives[0]!.geometry.indices);
  } finally {
    loader.destroy();
  }
});

test('requires a decoder only for required meshopt and uses optional core fallback data without it', async () => {
  const { json, encoded, original } = await compressedBox();
  const loader = createGltfLoader();

  try {
    await expect(loader.load({ type: GltfAssetType, source: glbBytes(json, encoded.buffer) })).rejects.toThrow('installed meshopt decoder');
    delete json.extensionsRequired;
    (json.buffers as JsonRecord[])[0]!.uri = 'unused-compressed.bin';
    const model = await loader.load({ type: GltfAssetType, source: { json, buffers: [undefined, original] } });
    expect(model.getMesh(0).primitives[0]!.geometry.vertexCount).toBe(24);
  } finally {
    loader.destroy();
  }
});

test('rejects a malformed compressed range before invoking the decoder', async () => {
  const { json, encoded } = await compressedBox();
  const decodeGltfBufferAsync = vi.fn(MeshoptDecoder.decodeGltfBufferAsync);
  const loader = createGltfLoader();
  const type = new GltfAssetType({ supported: true, decodeGltfBufferAsync });
  const views = json.bufferViews as Array<{ extensions: Record<string, { byteLength: number }> }>;
  views[1]!.extensions[extension]!.byteLength = encoded.length;

  try {
    await expect(loader.load({ type, source: glbBytes(json, encoded.buffer) })).rejects.toThrow('compressed or decoded byte range');
    expect(decodeGltfBufferAsync).not.toHaveBeenCalled();
  } finally {
    loader.destroy();
  }
});

test('cancelling while a decoder runs leaves no published model or dependency claims', async () => {
  const { json, encoded } = await compressedBox();
  let finish!: (result: Uint8Array) => void;
  const output = new Promise<Uint8Array>(resolve => {
    finish = resolve;
  });
  const decodeGltfBufferAsync = vi.fn(() => output);
  const loader = createGltfLoader();
  const scope = loader.createScope();
  const pending = Promise.resolve(
    scope.load({ type: new GltfAssetType({ supported: true, decodeGltfBufferAsync }), source: glbBytes(json, encoded.buffer) }),
  );
  void pending.catch(() => undefined);

  try {
    await vi.waitFor(() => expect(decodeGltfBufferAsync).toHaveBeenCalledTimes(1));
    scope.destroy();
    finish(new Uint8Array(72));
    await expect(pending).rejects.toThrow();
    expect(decodeGltfBufferAsync).toHaveBeenCalledTimes(1);
    expect(loader.inspect()).toHaveLength(0);
  } finally {
    loader.destroy();
  }
});
