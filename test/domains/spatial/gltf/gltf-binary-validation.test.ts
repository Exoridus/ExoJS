import { describe, expect, test } from 'vitest';

import { GltfAccessor, readGltfBufferViews } from '#importers/gltf/GltfAccessor';
import { readGltfContainer, readGltfDataUri } from '#importers/gltf/gltfContainer';
import { DecodeBudget, GLTF_LIMITS, type GltfRecord } from '#importers/gltf/gltfData';

import { glbBytes } from './gltfTestData';

const accessor = (source: GltfRecord, bytes: ArrayBuffer, view: GltfRecord = {}): GltfAccessor =>
  new GltfAccessor(
    source,
    readGltfBufferViews([{ buffer: 0, byteLength: bytes.byteLength, ...view }], [bytes]),
    'accessors[0]',
    new DecodeBudget(),
  );

describe('glTF container and accessor boundaries', () => {
  test('standalone accessor inspection accepts a default budget and preserves compact components', () => {
    const bytes = new Uint16Array([2, 4, 8]).buffer;
    const views = readGltfBufferViews([{ buffer: 0, byteLength: bytes.byteLength }], [bytes]);
    const source = new GltfAccessor({ bufferView: 0, componentType: 5123, count: 3, type: 'SCALAR' }, views);
    expect(source.getRaw(2)).toBe(8);
    expect(source.copyArray()).toEqual(new Uint16Array([2, 4, 8]));
  });

  test('reads UTF-8 JSON, aligned GLB chunks and unknown optional chunk types', () => {
    const json = { asset: { version: '2.0' } };
    expect(readGltfContainer(new TextEncoder().encode(JSON.stringify(json)).buffer).json).toEqual(json);
    const glb = glbBytes(json, undefined, [{ type: 0x1234, bytes: new Uint8Array([1, 2, 3, 4]) }]);
    expect(readGltfContainer(glb).json).toEqual(json);
    expect(readGltfContainer(glb).binary).toBeUndefined();
  });

  test.each([
    ['declared total length', (bytes: ArrayBuffer) => new DataView(bytes).setUint32(8, bytes.byteLength + 1, true)],
    ['container version', (bytes: ArrayBuffer) => new DataView(bytes).setUint32(4, 1, true)],
    ['first chunk type', (bytes: ArrayBuffer) => new DataView(bytes).setUint32(16, 0x004e4942, true)],
    ['unaligned chunk', (bytes: ArrayBuffer) => new DataView(bytes).setUint32(12, 3, true)],
    ['overflowing chunk', (bytes: ArrayBuffer) => new DataView(bytes).setUint32(12, 0xffff_fffc, true)],
  ])('rejects invalid %s before reading outside the container', (_name, corrupt) => {
    const bytes = glbBytes({ asset: { version: '2.0' } });
    corrupt(bytes);
    expect(() => readGltfContainer(bytes)).toThrow('glTF');
  });

  test('rejects duplicate/misplaced known chunks and malformed UTF-8', () => {
    expect(() => readGltfContainer(glbBytes({}, undefined, [{ type: 0x4e4f534a, bytes: new Uint8Array([123, 125, 32, 32]) }]))).toThrow(
      'JSON',
    );
    expect(() =>
      readGltfContainer(
        glbBytes({}, undefined, [
          { type: 0x1234, bytes: new Uint8Array(4) },
          { type: 0x004e4942, bytes: new Uint8Array(4) },
        ]),
      ),
    ).toThrow('BIN');
    expect(() => readGltfContainer(new Uint8Array([0xff, 0xfe, 0xff]).buffer)).toThrow('UTF-8');
    const executable = Object.defineProperty({}, 'json', {
      get: () => {
        throw new Error('executed');
      },
    });
    expect(() => readGltfContainer(executable as never)).toThrow('plain data');
  });

  test('decodes bounded data URIs and rejects invalid encoding before allocating the declared output', () => {
    expect(new Uint8Array(readGltfDataUri('data:application/octet-stream;base64,AQID', 'buffer').bytes)).toEqual(new Uint8Array([1, 2, 3]));
    expect(() => readGltfDataUri('data:application/octet-stream;base64,AQID', 'buffer', 2)).toThrow('byte budget');
    expect(() => readGltfDataUri('data:application/octet-stream;base64,AQ%3D%3D', 'buffer')).toThrow('base64');
    expect(() => readGltfDataUri('data:application/octet-stream,AQID', 'buffer')).toThrow('base64');
  });

  test('reads compact normalized interleaved components without expanding or exposing mutable source views', () => {
    const bytes = new Int16Array([-32768, 32767, 55, 66, 0, 16384, 77, 88]).buffer;
    const value = accessor({ bufferView: 0, componentType: 5122, count: 2, type: 'VEC2', normalized: true }, bytes, { byteStride: 8 });
    value.use('attribute');
    expect(value.layout.byteStride).toBe(8);
    expect(value.get(0, 0)).toBe(-1);
    expect(value.get(0, 1)).toBe(1);
    expect(value.get(1, 1)).toBeCloseTo(16384 / 32767);
    expect(value.copyArray()).toEqual(new Int16Array([-32768, 32767, 0, 16384]));
    const copy = value.copyArray();
    copy[0] = 0;
    expect(value.getRaw(0, 0)).toBe(-32768);
    expect(() => value.get(2)).toThrow('exceeds');
    expect(() => value.get(0, -1)).toThrow('exceeds');
  });

  test.each([
    [5121, 'MAT2', [1, 2, 0, 0, 3, 4], [1, 2, 3, 4]],
    [5121, 'MAT3', [1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9], [1, 2, 3, 4, 5, 6, 7, 8, 9]],
    [5123, 'MAT3', [1, 0, 2, 0, 3, 0, 0, 0, 4, 0, 5, 0, 6, 0, 0, 0, 7, 0, 8, 0, 9, 0], [1, 2, 3, 4, 5, 6, 7, 8, 9]],
  ])('honors four-byte matrix-column padding and optional final padding for %s %s', (componentType, type, bytes, expected) => {
    const value = accessor({ bufferView: 0, componentType, count: 1, type }, new Uint8Array(bytes as number[]).buffer);
    expect(Array.from(value.copyArray())).toEqual(expected);
  });

  test('reads sparse replacements over implicit zero storage and enforces sorted unique indices', () => {
    const bytes = new ArrayBuffer(16);
    new Uint8Array(bytes, 0, 2).set([1, 3]);
    new Float32Array(bytes, 4, 2).set([2.5, 7]);
    const views = readGltfBufferViews(
      [
        { buffer: 0, byteLength: 2 },
        { buffer: 0, byteOffset: 4, byteLength: 8 },
      ],
      [bytes],
    );
    const source = {
      componentType: 5126,
      count: 4,
      type: 'SCALAR',
      min: [0],
      max: [7],
      sparse: { count: 2, indices: { bufferView: 0, componentType: 5121 }, values: { bufferView: 1 } },
    };
    expect(new GltfAccessor(source, views, 'accessor', new DecodeBudget()).copyFloat32()).toEqual(new Float32Array([0, 2.5, 0, 7]));
    new Uint8Array(bytes)[1] = 1;
    expect(() => new GltfAccessor(source, views, 'accessor', new DecodeBudget())).toThrow('strictly increasing');
    new Uint8Array(bytes)[1] = 4;
    expect(() => new GltfAccessor(source, views, 'accessor', new DecodeBudget())).toThrow('within');
  });

  test('rejects unsafe spans, alignment, strides, type/normalization and mixed view usage', () => {
    const bytes = new ArrayBuffer(16);
    const base = { bufferView: 0, componentType: 5126, count: 1, type: 'VEC3' };
    expect(() => accessor({ ...base, byteOffset: 2 }, bytes)).toThrow('alignment');
    expect(() => accessor({ ...base, count: 2 }, bytes)).toThrow('range');
    expect(() => accessor({ ...base, normalized: true }, bytes)).toThrow('normalization');
    expect(() => accessor({ ...base, componentType: 5130 }, bytes)).toThrow('component');
    expect(() => accessor(base, bytes, { byteStride: 8 })).toThrow('stride');
    expect(() => accessor(base, bytes, { byteStride: 14 })).toThrow('stride');
    expect(() => accessor(base, bytes, { byteOffset: Number.MAX_SAFE_INTEGER })).toThrow('integer');
    expect(() => new GltfAccessor({ ...base, bufferView: undefined, byteOffset: 0 }, [], 'accessor', new DecodeBudget())).toThrow(
      'without a buffer view',
    );
    const value = accessor(base, bytes);
    value.use('attribute');
    expect(() => value.use('animation')).toThrow('mix');
  });

  test('requires actual finite values and accurate raw bounds and limits sparse amplification', () => {
    const bytes = new Float32Array([1, 2, 3]).buffer;
    const source = { bufferView: 0, componentType: 5126, count: 3, type: 'SCALAR' };
    expect(() => accessor({ ...source, min: [0] }, bytes)).toThrow('bounds');
    new Float32Array(bytes)[1] = NaN;
    expect(() => accessor(source, bytes)).toThrow('non-finite');
    const budget = new DecodeBudget();
    budget.add(GLTF_LIMITS.decodedBytes - 8, 'reserved');
    expect(() => new GltfAccessor({ componentType: 5126, count: 3, type: 'SCALAR' }, [], 'accessor', budget)).toThrow('budget');
    expect(
      () =>
        new GltfAccessor(
          { componentType: 5126, count: GLTF_LIMITS.accessorElements + 1, type: 'SCALAR' },
          [],
          'accessor',
          new DecodeBudget(),
        ),
    ).toThrow('integer');
  });
});
