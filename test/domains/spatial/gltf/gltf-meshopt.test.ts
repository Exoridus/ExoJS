import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { expect, test, vi } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { NativeMeshoptDecoder } from '#importers/gltf/meshopt/NativeMeshoptDecoder';

import { createGltfLoader, fixtureSource, glbBytes, type JsonRecord, triangleSource } from './gltfTestData';

const extension = 'EXT_meshopt_compression';
const khr = 'KHR_meshopt_compression';

const compressedBox = async (version: 0 | 1 = 0, name = extension) => {
  await MeshoptEncoder.ready;
  const fixture = fixtureSource('BoxInterleaved');
  const json = fixture.json as JsonRecord;
  const original = fixture.buffers![0]!;
  const views = json.bufferViews as Array<{ buffer: number; byteOffset: number; byteLength: number; extensions?: object }>;
  const indices = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(original, 576, 72), 36, 2, 'INDICES');
  const vertices = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(original, 0, 576), 24, 24, 'ATTRIBUTES', version);
  const encoded = new Uint8Array(indices.length + vertices.length);
  encoded.set(indices);
  encoded.set(vertices, indices.length);
  json.extensionsUsed = [name];
  json.extensionsRequired = [name];
  json.buffers = [{ byteLength: encoded.length }, { byteLength: original.byteLength, extensions: { [name]: { fallback: true } } }];
  views[0]!.buffer = 1;
  views[0]!.extensions = { [name]: { buffer: 0, byteLength: indices.length, byteStride: 2, count: 36, mode: 'INDICES' } };
  views[1]!.buffer = 1;
  views[1]!.extensions = {
    [name]: { buffer: 0, byteOffset: indices.length, byteLength: vertices.length, byteStride: 24, count: 24, mode: 'ATTRIBUTES' },
  };

  return { json, encoded, original };
};

test.each([
  [0, extension, 'WASM', MeshoptDecoder],
  [0, khr, 'WASM', MeshoptDecoder],
  [1, khr, 'WASM', MeshoptDecoder],
  [0, extension, 'native', new NativeMeshoptDecoder()],
  [0, khr, 'native', new NativeMeshoptDecoder()],
  [1, khr, 'native', new NativeMeshoptDecoder()],
] as const)('decodes interleaved geometry with meshopt version %s (%s, %s)', async (version, name, _label, decoder) => {
  const { json, encoded } = await compressedBox(version, name);
  const loader = createGltfLoader();
  const type = new GltfAssetType(decoder);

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

test('rejects an EXT view with a KHR bitstream and rejects dual extension annotations', async () => {
  const { json, encoded } = await compressedBox(1);
  const loader = createGltfLoader();
  const type = new GltfAssetType(MeshoptDecoder);

  try {
    await expect(loader.load({ type, source: glbBytes(json, encoded.buffer) })).rejects.toThrow('unsupported attribute bitstream');
    (json.extensionsUsed as string[]).push(khr);
    const views = json.bufferViews as Array<{ extensions: JsonRecord }>;
    views[1]!.extensions[khr] = views[1]!.extensions[extension];
    await expect(loader.load({ type, source: glbBytes(json, encoded.buffer) })).rejects.toThrow('cannot share');
  } finally {
    loader.destroy();
  }
});

test.each([
  ['WASM', MeshoptDecoder],
  ['native', new NativeMeshoptDecoder()],
] as const)('decodes the KHR COLOR filter and permits distinct authored fallback bounds (%s)', async (_label, decoder) => {
  await MeshoptEncoder.ready;
  const source = triangleSource();
  const rgba = new Float32Array([0.75, 0, 0, 1, 0.75, 0, 0, 1, 0.75, 0, 0, 1]);
  const encoded = MeshoptEncoder.encodeGltfBuffer(MeshoptEncoder.encodeFilterColor(rgba, 3, 4, 8), 3, 4, 'ATTRIBUTES', 1);
  const fallback = new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
  source.buffers.push(Uint8Array.from(encoded).buffer, fallback.buffer);
  (source.json.buffers as JsonRecord[]).push({ byteLength: encoded.length }, { byteLength: fallback.length });
  (source.json.bufferViews as JsonRecord[]).push({
    buffer: 2,
    byteLength: fallback.length,
    extensions: {
      [khr]: { buffer: 1, byteLength: encoded.length, byteStride: 4, count: 3, mode: 'ATTRIBUTES', filter: 'COLOR' },
    },
  });
  (source.json.accessors as JsonRecord[]).push({
    bufferView: 4,
    componentType: 5121,
    normalized: true,
    count: 3,
    type: 'VEC4',
    min: [255, 0, 0, 255],
    max: [255, 0, 0, 255],
  });
  (source.json.meshes as Array<{ primitives: Array<{ attributes: JsonRecord }> }>)[0]!.primitives[0]!.attributes.COLOR_0 = 4;
  source.json.extensionsUsed = [khr];
  const loader = createGltfLoader();

  try {
    const model = await loader.load({ type: new GltfAssetType(decoder), source });
    expect(model.getMesh(0).primitives[0]!.geometry.vertices[8]).toBeCloseTo(0.75, 1);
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
    expect(model.diagnostics).toEqual([
      expect.objectContaining({ code: 'decoder-fallback', path: `bufferViews[0].extensions.${extension}` }),
    ]);
  } finally {
    loader.destroy();
  }
});

test.each([true, false])('optional meshopt needs real fallback data even with a decoder (installed=%s)', async installed => {
  const { json, encoded } = await compressedBox();
  delete json.extensionsRequired;
  const loader = createGltfLoader();
  const type = new GltfAssetType(installed ? MeshoptDecoder : null);

  try {
    await expect(loader.load({ type, source: glbBytes(json, encoded.buffer) })).rejects.toThrow('needs an uncompressed fallback');
  } finally {
    loader.destroy();
  }
});

test('validates supplied fallback lengths even when a decoder skips the uncompressed buffer', async () => {
  const { json, encoded } = await compressedBox();
  delete json.extensionsRequired;
  const loader = createGltfLoader();

  try {
    const source = { json, buffers: [encoded.buffer, new ArrayBuffer(0)] };
    await expect(loader.load({ type: new GltfAssetType(MeshoptDecoder), source })).rejects.toThrow('buffers[1]');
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

test('native failures preserve the source path, release claims and never retry with an authored fallback', async () => {
  const { json, encoded, original } = await compressedBox();
  delete json.extensionsRequired;
  const loader = createGltfLoader();
  const scope = loader.createScope();
  const type = new GltfAssetType(new NativeMeshoptDecoder());
  const source = { json, buffers: [encoded.buffer, original] };
  const header = encoded[0]!;

  try {
    encoded[0] = 0xd0;
    await expect(scope.load({ type, source })).rejects.toThrow('bufferViews[0].extensions.EXT_meshopt_compression');
    expect(loader.inspect()).toMatchObject([{ inFlight: false, dependencies: [] }]);
    encoded[0] = header;
    const views = json.bufferViews as Array<{ extensions: Record<string, JsonRecord> }>;
    views[1]!.extensions[extension]!.filter = 'COLOR';
    await expect(scope.load({ type, source })).rejects.toThrow('unsupported meshopt filter');
    expect(loader.inspect()).toMatchObject([{ inFlight: false, dependencies: [] }]);
    delete views[1]!.extensions[extension]!.filter;
    const model = await scope.load({ type, source });
    expect(model.getMesh(0).primitives[0]!.geometry.vertexCount).toBe(24);
    scope.destroy();
    expect(loader.inspect()).toHaveLength(0);
  } finally {
    loader.destroy();
  }
});

test('submits one ordered batch per GLB and never retries a failed batch inline', async () => {
  const { json, encoded } = await compressedBox(1, khr);
  const loader = createGltfLoader();
  const native = new NativeMeshoptDecoder();
  const single = vi.spyOn(native, 'decodeGltfBufferAsync');
  const type = new GltfAssetType({
    supported: true,
    decodeGltfBufferAsync: single,
    async decodeGltfBuffersAsync(views) {
      expect(views.map(v => v.mode)).toEqual(['INDICES', 'ATTRIBUTES']);

      return [new Uint8Array(72), new Uint8Array(1)];
    },
  });

  try {
    await expect(loader.load({ type, source: glbBytes(json, encoded.buffer) })).rejects.toThrow(
      'bufferViews[1].extensions.KHR_meshopt_compression',
    );
    expect(single).not.toHaveBeenCalled();
  } finally {
    loader.destroy();
  }
});
