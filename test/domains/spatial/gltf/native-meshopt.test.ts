import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import { beforeAll, expect, test } from 'vitest';

import { NativeMeshoptDecoder } from '#importers/gltf/meshopt/NativeMeshoptDecoder';

const native = new NativeMeshoptDecoder();
const attributes = 'ATTRIBUTES';

beforeAll(async () => {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
});

const compare = async (count: number, stride: number, stream: Uint8Array, mode: string, filter = 'NONE'): Promise<Uint8Array> => {
  const padded = new Uint8Array(stream.length + 5).fill(0xcd);
  padded.set(stream, 3);
  const input = padded.subarray(3, -2);
  const reference = await MeshoptDecoder.decodeGltfBufferAsync(count, stride, stream, mode, filter);
  const output = await native.decodeGltfBufferAsync(count, stride, input, mode, filter);
  expect(output.buffer).not.toBe(input.buffer);
  expect(output.byteLength).toBe(count * stride);
  expect(output.buffer.byteLength).toBe(output.byteLength);
  expect(Buffer.compare(output, reference)).toBe(0);
  expect(Buffer.compare(input, stream)).toBe(0);

  return output;
};

test.each([0, 1] as const)(
  'v%i matches the independent WASM decoder through partial groups, block boundaries and all strides',
  async version => {
    for (let stride = 4; stride <= 256; stride += 4) {
      const block = Math.min(256, Math.floor(512 / stride) * 16);

      for (const count of [1, 15, 16, 17, block - 1, block, block + 1]) {
        const bytes = new Uint8Array(count * stride);

        for (let i = 0; i < bytes.length; ++i) {
          const row = Math.floor(i / stride);
          bytes[i] = (i % stride) % 7 === 0 ? row * 113 : (i % stride) * 13 + (row >> ((i % stride) % 6));
        }

        const stream = MeshoptEncoder.encodeVertexBufferLevel(bytes, count, stride, 3, version);
        const output = await compare(count, stride, stream, attributes);
        expect(Buffer.compare(output, bytes)).toBe(0);
      }
    }
  },
);

test('rotated XOR, short and byte deltas in literal v1 lanes', async () => {
  // Three independent channels, all literal. A 1-bit rotation turns 2 into 1.
  const source = Uint8Array.of(
    0xa1,
    255,
    255,
    255,
    1,
    2,
    3,
    4,
    1,
    0,
    2,
    0,
    2,
    0,
    0,
    0,
    ...new Uint8Array(9),
    ...new Uint8Array(12),
    0,
    1,
    0x12,
  );
  const result = await compare(1, 12, source, attributes);
  expect([...result]).toEqual([255, 1, 254, 2, 255, 255, 1, 0, 1, 0, 0, 0]);
});

test.each([2, 4])('triangle history, restarts, explicit deltas and sequence baselines at stride %i', async stride => {
  const Type = stride === 2 ? Uint16Array : Uint32Array;
  const values = new Type([0, 1, 2, 2, 1, 3, 0, 1, 2, 65535, 0, 5, 6, 5, 7, 2, 3, 0, 777777, 2, 100005, 123, 999999, 10]);

  for (const mode of ['TRIANGLES', 'INDICES']) {
    const stream = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(values.buffer), values.length, stride, mode);
    await compare(values.length, stride, stream, mode);
  }

  await compare(6, stride, Uint8Array.of(0xe1, 0xf0, 0xfe, 0, ...new Uint8Array(16)), 'TRIANGLES');
  await compare(4, stride, Uint8Array.of(0xd1, 255, 255, 255, 255, 15, 2, 4, 5, 0, 0, 0, 0), 'INDICES');
});

test.each([0, 1] as const)('v%i matches octahedral, quaternion, color and exponential output', async version => {
  const count = 513;
  const vectors = new Float32Array(count * 4);
  const colors = new Float32Array(count * 4);
  const quaternions = new Float32Array(count * 4);

  for (let i = 0; i < count; ++i) {
    const angle = i * 0.17;
    vectors.set([Math.sin(angle) * Math.cos(i), Math.sin(angle) * Math.sin(i), Math.cos(angle), i % 2 === 0 ? 1 : -1], i * 4);
    colors.set([i / count, 1 - i / count, (i % 17) / 16, (i % 7) / 6], i * 4);
    const q = [Math.sin(angle), Math.cos(angle), Math.sin(i), Math.cos(i)];
    quaternions.set(
      q.map(x => x / Math.SQRT2),
      i * 4,
    );
  }

  const check = async (data: Uint8Array, stride: number, filter: string): Promise<void> => {
    await compare(count, stride, MeshoptEncoder.encodeGltfBuffer(data, count, stride, attributes, version), attributes, filter);
  };

  for (const stride of [4, 8]) {
    for (const bits of [2, 6, stride * 2]) {
      await check(MeshoptEncoder.encodeFilterOct(vectors, count, stride, bits), stride, 'OCTAHEDRAL');
      await check(MeshoptEncoder.encodeFilterColor(colors, count, stride, bits), stride, 'COLOR');
    }
  }

  for (const bits of [4, 12, 16]) {
    await check(MeshoptEncoder.encodeFilterQuat(quaternions, count, 8, bits), 8, 'QUATERNION');
  }

  await check(MeshoptEncoder.encodeFilterExp(vectors, count, 16, 20), 16, 'EXPONENTIAL');
  const limits = new Int32Array([(-100 << 24) | 0x800000, (100 << 24) | 0x7fffff]);
  await compare(1, 8, MeshoptEncoder.encodeGltfBuffer(new Uint8Array(limits.buffer), 1, 8, attributes, version), attributes, 'EXPONENTIAL');
});

test.each([
  [0, 4, attributes, 'NONE'],
  [1.5, 4, attributes, 'NONE'],
  [1, 0, attributes, 'NONE'],
  [1, 6, attributes, 'NONE'],
  [1, 260, attributes, 'NONE'],
  [1 << 27, 4, attributes, 'NONE'],
  [1, 4, attributes, 'QUATERNION'],
  [1, 12, attributes, 'COLOR'],
  [1, 12, attributes, 'OCTAHEDRAL'],
  [1, 4, attributes, 'OTHER'],
  [2, 2, 'TRIANGLES', 'NONE'],
  [3, 2, 'TRIANGLES', 'EXPONENTIAL'],
  [3, 1, 'INDICES', 'NONE'],
  [3, 4, 'INDICES', 'COLOR'],
  [1, 4, 'OTHER', 'NONE'],
] as const)('reject invalid layout %i x %i %s %s', async (count, stride, mode, filter) => {
  await expect(native.decodeGltfBufferAsync(count, stride, Uint8Array.of(0xa1), mode, filter)).rejects.toThrow(/glTF meshopt/);
});

test.each([attributes, 'TRIANGLES', 'INDICES'])(
  'reject every truncation, wrong header and excess data in a minimal %s stream',
  async mode => {
    const count = 3;
    const bytes = new Uint8Array(new Uint32Array([0, 1, 2]).buffer);
    const stream = MeshoptEncoder.encodeGltfBuffer(bytes, count, 4, mode, 1);

    const reject = async (source: Uint8Array): Promise<void> => {
      await expect(native.decodeGltfBufferAsync(count, 4, source, mode)).rejects.toThrow();
    };

    for (let i = 0; i < stream.length; ++i) {
      await reject(stream.subarray(0, i));
    }

    const wrong = stream.slice();
    wrong[0] = mode === attributes ? 0xa2 : stream[0]! & 0xf0;
    await reject(wrong);
    await reject(Uint8Array.of(...stream, 0));
  },
);

test('round the squared missing quaternion component to float32 before taking the square root', async () => {
  const values = new Int16Array([-320, -1884, 2321, 4095]);
  const stream = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(values.buffer), 1, 8, attributes, 1);
  const bytes = await compare(1, 8, stream, attributes, 'QUATERNION');
  expect([...new Int16Array(bytes.buffer)]).toEqual([-1811, -10660, 13132, 28005]);
});

test('reject nonzero unused selector bits without treating actual groups as padding', async () => {
  for (const count of [1, 17, 33, 65]) {
    const groups = Math.ceil(count / 16);
    const header = new Uint8Array(Math.ceil(groups / 4));
    header[header.length - 1] = 1 << (2 * (groups % 4));
    const stream = Uint8Array.of(0xa1, 0xa8, ...header, ...new Uint8Array(24));
    await expect(native.decodeGltfBufferAsync(count, 4, stream, attributes)).rejects.toThrow('group padding');
  }
});

test('reject invalid predictor tags, tables, FIFO references and LEB128 with no terminator', async () => {
  for (const tag of [3, 4, 16, 17, 255]) {
    await expect(native.decodeGltfBufferAsync(1, 4, Uint8Array.of(0xa1, 0xaa, ...new Uint8Array(23), tag), attributes)).rejects.toThrow(
      'channel',
    );
  }

  const zeros = new Uint8Array(16);

  for (const data of [
    [0, ...zeros],
    [0xf0, 0x10, ...zeros.slice(1)],
    [0xf0, 0x0f, ...zeros.slice(1)],
    [0xf0, ...zeros.slice(1), 1],
    [0xff, 0xff, ...zeros],
  ]) {
    await expect(native.decodeGltfBufferAsync(3, 4, Uint8Array.of(0xe1, ...data), 'TRIANGLES')).rejects.toThrow();
  }

  await expect(native.decodeGltfBufferAsync(1, 2, Uint8Array.of(0xd1, 128, 128, 128, 128, 128, 0, 0, 0, 0), 'INDICES')).rejects.toThrow(
    'varint',
  );
});

test('reject invalid filter data and discard a cancelled decode without affecting concurrent calls', async () => {
  for (const [filter, stride] of [
    ['COLOR', 4],
    ['OCTAHEDRAL', 8],
    ['QUATERNION', 8],
    ['EXPONENTIAL', 4],
  ] as const) {
    const bytes = new Uint8Array(stride);

    if (filter === 'EXPONENTIAL') {
      bytes[3] = 101;
    }

    const stream = MeshoptEncoder.encodeGltfBuffer(bytes, 1, stride, attributes, 1);
    await expect(native.decodeGltfBufferAsync(1, stride, stream, attributes, filter)).rejects.toThrow('Invalid meshopt');
  }

  const count = 262145;
  const source = new Uint8Array(count + 5);
  source[0] = 0xd1;
  const controller = new AbortController();
  const pending = native.decodeGltfBufferAsync(count, 2, source, 'INDICES', 'NONE', controller.signal);
  const other = native.decodeGltfBufferAsync(1, 2, source.subarray(0, 6), 'INDICES');
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await expect(other).resolves.toEqual(new Uint8Array(2));
  await expect(native.decodeGltfBufferAsync(count, 2, source, 'INDICES', 'NONE', controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
});

test('zero controls clear earlier literal lanes for short and XOR predictors', async () => {
  const count = 17;
  const literals = new Uint8Array(count * 4).fill(7);
  const seed = new Uint8Array(12).fill(23);
  const stream = Uint8Array.of(0xa1, 0xff, 0xaa, 0xaa, ...literals, ...new Uint8Array(9), ...seed, 1, 1, 0x32);
  const output = await compare(count, 12, stream, attributes);

  for (let i = 0; i < count; ++i) {
    expect(output.slice(i * 12 + 4, i * 12 + 12)).toEqual(seed.slice(4));
  }
});

test('partial byte groups consume packed words and all escapes without reading the tail', async () => {
  const tail = new Uint8Array(24);
  // One live row, two two-bit escapes at opposite ends of the group.
  const body = [0xc0, 0, 0, 3, 10, 91];
  const stream = (size: number): Uint8Array => Uint8Array.of(0xa1, 0xa8, 2, ...body.slice(0, size), ...tail);
  const output = await compare(1, 4, stream(body.length), attributes);
  expect([...output]).toEqual([5, 0, 0, 0]);

  for (let i = 0; i < body.length; ++i) {
    await expect(native.decodeGltfBufferAsync(1, 4, stream(i), attributes)).rejects.toThrow('Truncated');
  }
});

test('every exponential scale matches WASM with signed mantissas and zero', async () => {
  const values = new Int32Array(201 * 5);

  for (let exp = -100; exp <= 100; ++exp) {
    const row = [0x800000, 0xffffff, 0, 1, 0x7fffff];
    values.set(
      row.map(value => (exp << 24) | value),
      (exp + 100) * row.length,
    );
  }

  const stream = MeshoptEncoder.encodeGltfBuffer(new Uint8Array(values.buffer), 201, 20, attributes, 1);
  await compare(201, 20, stream, attributes, 'EXPONENTIAL');
});

test('triangle history survives a batch boundary and an interrupted concurrent decode', async () => {
  const faces = 65539;
  const indices = new Uint32Array(faces * 3);

  for (let i = 0; i < faces; ++i) {
    const left = i + (i & 1);
    const right = i + 1 - (i & 1);
    indices.set([left, right, i + 2], i * 3);
  }

  const stream = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(indices.buffer), indices.length, 4);
  const controller = new AbortController();
  const pending = native.decodeGltfBufferAsync(indices.length, 4, stream, 'TRIANGLES', 'NONE', controller.signal);
  const other = compare(indices.length, 4, stream, 'TRIANGLES');
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await other;
});

test('all signed 8-bit octahedral pairs at full precision preserve the fourth component', async () => {
  const count = 255 * 255;
  const vectors = new Uint8Array(count * 4);
  let offset = 0;

  for (let x = -127; x <= 127; ++x) {
    for (let y = -127; y <= 127; ++y) {
      vectors[offset++] = x;
      vectors[offset++] = y;
      vectors[offset++] = 127;
      vectors[offset++] = x ^ y;
    }
  }

  const stream = MeshoptEncoder.encodeGltfBuffer(vectors, count, 4, attributes, 1);
  await compare(count, 4, stream, attributes, 'OCTAHEDRAL');
});

test.each([4, 8])('mixed color precision and alpha endpoints at stride %i', async stride => {
  const max = stride === 4 ? 255 : 65535;
  const half = max >> 1;
  const values = [max, 0, 0, max, 1, -1, 0, 3, half, half, 0, half + 1, half, 0, -half, max - 1];
  const bytes = new Uint8Array(4 * stride);

  if (stride === 4) {
    bytes.set(values);
  } else {
    const view = new DataView(bytes.buffer);
    values.forEach((value, i) => view.setUint16(i * 2, value, true));
  }

  const stream = MeshoptEncoder.encodeGltfBuffer(bytes, 4, stride, attributes, 1);
  await compare(4, stride, stream, attributes, 'COLOR');
});

test('both index sequence baselines survive a cancellation checkpoint', async () => {
  const count = (1 << 18) + 5;
  const view = new DataView(new ArrayBuffer(count * 4));

  for (let i = 0; i < count; ++i) {
    view.setUint32(i * 4, (i & 1 ? 1000000 : 0) + (i >> 1), true);
  }

  const stream = MeshoptEncoder.encodeIndexSequence(new Uint8Array(view.buffer), count, 4);
  const expected = await compare(count, 4, stream, 'INDICES');
  const actual = await native.decodeGltfBufferAsync(count, 4, stream, 'INDICES', 'NONE', new AbortController().signal);
  expect(Buffer.compare(actual, expected)).toBe(0);
});

test('escapes scatter into every row for each packed width', async () => {
  // v1 control 1 selects widths 1, 2 and 4 with selectors 0, 1 and 2. The other three lanes stay zero.
  for (const [selector, bits] of [1, 2, 4].entries()) {
    const literal = (1 << bits) - 1;

    for (let mask = 0; mask < 1 << 16; mask += 251) {
      const packed = new Uint8Array(bits * 2);
      const escapes: number[] = [];

      for (let row = 0; row < 16; ++row) {
        const escaped = (mask >> row) & 1;
        const delta = escaped ? literal : row % literal;
        const shift = bits === 1 ? row % 8 : 8 - bits - ((row * bits) % 8);
        packed[(row * bits) >> 3]! |= delta << shift;

        if (escaped) {
          escapes.push(255 - row * 13);
        }
      }

      await compare(16, 4, Uint8Array.of(0xa1, 0xa9, selector, ...packed, ...escapes, ...new Uint8Array(24)), attributes);
    }
  }
});

test('a timer can cancel a long decode between checkpoints', async () => {
  const count = 1 << 22;
  const source = new Uint8Array(count + 5);
  source[0] = 0xd1;
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 0);
  await expect(native.decodeGltfBufferAsync(count, 2, source, 'INDICES', 'NONE', controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
});

test('sync and signalled paths agree across all modes, filters and sparse or all-literal v0 lanes', async () => {
  const signal = new AbortController().signal;
  // Sparse v0 attribute block (only low two byte lanes live) and all-literal v0 block (every selector is 3).
  const count = 128;
  const sparse = new Uint8Array(count * 8);
  const literal = new Uint8Array(count * 8);
  let seed = 42;

  for (let i = 0; i < count; ++i) {
    sparse[i * 8] = (i * 5) & 0xff;
    sparse[i * 8 + 1] = (i * 11) & 0xff;
    sparse[i * 8 + 4] = (i * 3) & 0xff;
    sparse[i * 8 + 5] = (i * 7) & 0xff;

    for (let b = 0; b < 8; ++b) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      literal[i * 8 + b] = seed >>> 24;
    }
  }

  for (const raw of [sparse, literal]) {
    const encoded = MeshoptEncoder.encodeGltfBuffer(raw, count, 8, 'ATTRIBUTES', 0);
    const syncOut = await native.decodeGltfBufferAsync(count, 8, encoded, 'ATTRIBUTES', 'NONE');
    const asyncOut = await native.decodeGltfBufferAsync(count, 8, encoded, 'ATTRIBUTES', 'NONE', signal);
    const expected = await MeshoptDecoder.decodeGltfBufferAsync(count, 8, encoded, 'ATTRIBUTES', 'NONE');
    expect(Buffer.compare(syncOut, expected)).toBe(0);
    expect(Buffer.compare(asyncOut, expected)).toBe(0);
  }
});

test('returns little-endian bytes from native words and preserves narrow filter component order', async () => {
  // Hand-authored bytes keep both sides independent of the host and encoder byte order.
  const check = async (count: number, stride: number, stream: Uint8Array, mode: string, filter: string, expected: number[]) => {
    for (const signal of [undefined, new AbortController().signal]) {
      const result = await native.decodeGltfBufferAsync(count, stride, stream, mode, filter, signal);
      expect([...result]).toEqual(expected);
    }
  };

  await check(2, 2, Uint8Array.of(0xd1, 4, 4, 0, 0, 0, 0), 'INDICES', 'NONE', [1, 0, 2, 0]);
  await check(3, 4, Uint8Array.of(0xe1, 0xf0, ...new Uint8Array(16)), 'TRIANGLES', 'NONE', [0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]);

  const seed = async (filter: string, bytes: number[], expected: number[]) => {
    const controls = bytes.length / 4;
    const source = new Uint8Array(1 + controls + 24);
    source[0] = 0xa1;
    source.fill(0xaa, 1, 1 + controls);
    source.set(bytes, source.length - controls - bytes.length);
    await check(1, bytes.length, source, attributes, filter, expected);
  };

  await seed('NONE', [1, 2, 3, 4], [1, 2, 3, 4]);
  await seed('OCTAHEDRAL', [4, 0, 7, 171], [102, 0, 76, 171]);
  await seed('COLOR', [52, 18, 1, 0, 2, 0, 255, 255], [51, 18, 54, 18, 49, 18, 255, 255]);
  await seed('EXPONENTIAL', [1, 0, 0, 0], [0, 0, 128, 63]);
});
