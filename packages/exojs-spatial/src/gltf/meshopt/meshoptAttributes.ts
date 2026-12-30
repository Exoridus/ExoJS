import { MeshoptStream, unzig, yieldMeshopt } from './MeshoptStream';

// Widths of four consecutive groups, indexed by a two-bit selector.
// v0 uses 0/2/4/8. v1 control 0 uses 0/1/2/4 and control 1 uses 1/2/4/8.
const widths = (control: number): number => {
  if (control < 0) {
    return 0x8420;
  }

  return control === 0 ? 0x4210 : 0x8421;
};

// Reserve the complete fixed part before any wide reads. Only escapes advance the cursor further.
const unpack = (stream: MeshoptStream, lane: DataView, start: number, bits: number): void => {
  const data = stream.data;
  const base = stream.take(bits * 2);

  if (bits === 0 || bits === 8) {
    for (let j = 0; j < 16; j += 4) {
      lane.setUint32(start + j, bits === 0 ? 0 : data.getUint32(base + j));
    }
  } else if (bits === 1) {
    // v1 one-bit groups alone run least significant bit first.
    let packed = data.getUint16(base, true);

    for (let j = 0; j < 16; j += 4) {
      lane.setUint32(start + j, 0);
    }

    // Consume escapes in ascending bit order and leave absent deltas at zero.
    while (packed !== 0) {
      const index = 31 - Math.clz32(packed & -packed);
      lane.setUint8(start + index, stream.byte());
      packed &= packed - 1;
    }
  } else {
    const mask = (1 << bits) - 1;

    for (let j = 0; j < 16; j += 4) {
      const packed = bits === 2 ? data.getUint8(base + j / 4) : data.getUint16(base + j / 2);
      const a = packed >> (bits * 3);
      const b = (packed >> (bits * 2)) & mask;
      const c = (packed >> bits) & mask;
      const d = packed & mask;
      // Preserve left-to-right escape order and store the four deltas together.
      lane.setUint32(
        start + j,
        ((a === mask ? stream.byte() : a) << 24) |
          ((b === mask ? stream.byte() : b) << 16) |
          ((c === mask ? stream.byte() : c) << 8) |
          (d === mask ? stream.byte() : d),
      );
    }
  }
};

// A block contains at most sixteen 2-bit selectors. Shifting by 32 would wrap back to zero.
const readSelectors = (stream: MeshoptStream, size: number, control: number): number => {
  if (control === 2) {
    return 0;
  }

  const data = stream.data;
  const groups = Math.ceil(size / 16);
  let selectors = 0;

  const headerBytes = Math.ceil(groups / 4);
  const header = stream.take(headerBytes);

  for (let i = 0; i < headerBytes; ++i) {
    selectors |= data.getUint8(header + i) << (8 * i);
  }

  if (groups < 16 && selectors >>> (groups * 2) !== 0) {
    throw new Error('Invalid meshopt group padding.');
  }

  return selectors;
};

// Short deltas and rotated XOR need all four lanes. Control 2 clears stale scratch,
// while control 3 stores only the live rows, without padding the last group.
const readCoupledLane = (stream: MeshoptStream, lane: DataView, start: number, size: number, control: number): void => {
  const data = stream.data;

  if (control === 3) {
    const base = stream.take(size);
    let i = 0;

    for (; i + 4 <= size; i += 4) {
      lane.setUint32(start + i, data.getUint32(base + i));
    }

    for (; i < size; ++i) {
      lane.setUint8(start + i, data.getUint8(base + i));
    }

    return;
  }

  let selectors = readSelectors(stream, size, control);
  const table = control === 2 ? 0 : widths(control);

  for (let i = 0; i < size; i += 16) {
    unpack(stream, lane, start + i, (table >> ((selectors & 3) * 4)) & 15);
    selectors >>>= 2;
  }
};

const restoreBytes = (
  target: Uint8Array,
  offset: number,
  stride: number,
  size: number,
  data: DataView,
  start: number,
  seed: number,
): number => {
  let value = seed;

  for (let i = 0; i < size; ++i) {
    value += unzig(data.getUint8(start + i));
    target[offset + i * stride] = value;
  }

  return value & 255;
};

// Each output byte is visited once, so zero runs can use the zero-initialized destination.
const repeat = (target: Uint8Array, offset: number, stride: number, size: number, value: number): void => {
  if (value !== 0) {
    for (let i = 0; i < size; ++i) {
      target[offset + i * stride] = value;
    }
  }
};

// Independent byte predictors can consume literal data directly. For grouped data
// always consume all 16 deltas (including escapes), even when fewer rows are emitted.
const decodeBytes = (
  stream: MeshoptStream,
  target: Uint8Array,
  offset: number,
  stride: number,
  size: number,
  lanes: DataView,
  packed: number,
  seed: number,
): void => {
  for (let k = 0; k < 4; ++k) {
    const control = packed < 0 ? -1 : (packed >> (2 * k)) & 3;
    let value = (seed >>> (8 * k)) & 255;

    if (control === 3) {
      restoreBytes(target, offset + k, stride, size, stream.data, stream.take(size), value);
      continue;
    }

    let selectors = readSelectors(stream, size, control);

    // With control 1 even selector zero denotes a one-bit group.
    if (selectors === 0 && control !== 1) {
      repeat(target, offset + k, stride, size, value);
      continue;
    }

    const table = widths(control);

    for (let i = 0; i < size; i += 16) {
      const bits = (table >> ((selectors & 3) * 4)) & 15;
      const pos = offset + k + i * stride;
      const length = Math.min(size - i, 16);

      if (bits === 0) {
        repeat(target, pos, stride, length, value);
      } else if (bits === 8) {
        value = restoreBytes(target, pos, stride, length, stream.data, stream.take(16), value);
      } else {
        unpack(stream, lanes, 0, bits);
        value = restoreBytes(target, pos, stride, length, lanes, 0, value);
      }

      selectors >>>= 2;
    }
  }
};

const restoreCoupled = (
  target: DataView,
  offset: number,
  stride: number,
  size: number,
  lanes: DataView,
  channel: number,
  seed: number,
): void => {
  if (channel === 1) {
    for (let k = 0; k < 4; k += 2) {
      let value = (seed >>> (8 * k)) & 65535;

      for (let i = 0; i < size; ++i) {
        const pos = k * 256 + i;
        value += unzig(lanes.getUint8(pos) | (lanes.getUint8(pos + 256) << 8));
        target.setUint16(offset + k + i * stride, value, true);
      }
    }
  } else {
    const rotation = channel >> 4;
    let value = seed;

    for (let i = 0; i < size; ++i) {
      const delta = lanes.getUint8(i) | (lanes.getUint8(256 + i) << 8) | (lanes.getUint8(512 + i) << 16) | (lanes.getUint8(768 + i) << 24);
      value ^= (delta >>> rotation) | (delta << (32 - rotation));
      target.setUint32(offset + i * stride, value, true);
    }
  }
};

const validateTail = (data: DataView, end: number, seed: number, stride: number, controls: number): void => {
  for (let p = end; p < seed; ++p) {
    if (data.getUint8(p) !== 0) {
      throw new Error('Invalid meshopt attribute padding.');
    }
  }

  for (let k = 0; k < controls; ++k) {
    const channel = data.getUint8(seed + stride + k);

    if (channel > 1 && (channel & 15) !== 2) {
      throw new Error('Invalid meshopt attribute channel.');
    }
  }
};

export const decodeAttributes = async (
  source: Uint8Array,
  count: number,
  stride: number,
  lanes: DataView,
  signal?: AbortSignal,
): Promise<Uint8Array> => {
  const v1 = source[0] === 0xa1;

  if (!v1 && source[0] !== 0xa0) {
    throw new Error('Expected meshopt attribute stream v0 or v1.');
  }

  const block = Math.min(256, Math.floor(512 / stride) * 16);
  const controls = v1 ? stride / 4 : 0;
  const seed = source.length - stride - controls;
  const end = Math.min(seed, source.length - (v1 ? 24 : 32));
  const minHeaders = v1
    ? Math.ceil(count / block) * controls
    : (Math.floor(count / block) * Math.ceil(block / 64) + Math.ceil((count % block) / 64)) * stride;
  const stream = new MeshoptStream(source, end, minHeaders);

  validateTail(stream.data, end, seed, stride, controls);

  const bytes = new Uint8Array(count * stride);
  const target = new DataView(bytes.buffer);
  let checkpoint = 1 << 20;

  for (let row = 0; row < count; row += block) {
    if (signal && row * stride >= checkpoint) {
      await yieldMeshopt(signal);
      checkpoint += 1 << 20;
    }

    const size = Math.min(count - row, block);
    const header = stream.take(controls);

    for (let k = 0; k < stride; k += 4) {
      const packed = v1 ? stream.data.getUint8(header + k / 4) : -1;
      const channel = v1 ? stream.data.getUint8(seed + stride + k / 4) : 0;

      const offset = row * stride + k;
      const previous = row === 0 ? stream.data.getUint32(seed + k, true) : target.getUint32(offset - stride, true);

      if (channel === 0) {
        decodeBytes(stream, bytes, offset, stride, size, lanes, packed, previous);
      } else {
        for (let lane = 0; lane < 4; ++lane) {
          readCoupledLane(stream, lanes, lane * 256, size, (packed >> (2 * lane)) & 3);
        }

        restoreCoupled(target, offset, stride, size, lanes, channel, previous);
      }
    }
  }

  stream.finish();

  return bytes;
};
