import { MeshoptStream, unzig, yieldMeshopt } from './MeshoptStream';

// Widths of four consecutive groups, indexed by a two-bit selector.
// v0 uses 0/2/4/8. v1 control 0 uses 0/1/2/4 and control 1 uses 1/2/4/8.
const widths = (control: number): number => {
  if (control < 0) {
    return 0x8420;
  }

  return control === 0 ? 0x4210 : 0x8421;
};

const readLane = (stream: MeshoptStream, lane: DataView, start: number, size: number, control: number): void => {
  const data = stream.data;

  if (control >= 2) {
    // v1 controls 2 and 3 omit group headers entirely. Literal lanes omit final group padding too.
    const literal = control === 3;
    const base = literal ? stream.take(size) : 0;

    for (let i = 0; i < size; ++i) {
      lane.setUint8(start + i, literal ? data.getUint8(base + i) : 0);
    }

    return;
  }

  const groups = Math.ceil(size / 16);
  const headerBytes = Math.ceil(groups / 4);
  const header = stream.take(headerBytes);
  const used = (groups & 3) * 2;

  if (used !== 0 && data.getUint8(header + headerBytes - 1) >>> used !== 0) {
    throw new Error('Invalid meshopt group padding.');
  }

  const table = widths(control);

  for (let i = 0; i < size; i += 16) {
    const selector = (data.getUint8(header + (i >> 6)) >> ((i >> 3) & 6)) & 3;
    const bits = (table >> (selector * 4)) & 15;
    const base = stream.take(bits * 2);

    if (bits === 0 || bits === 8) {
      for (let j = 0; j < 16; ++j) {
        lane.setUint8(start + i + j, bits === 0 ? 0 : data.getUint8(base + j));
      }
    } else {
      const mask = (1 << bits) - 1;

      for (let j = 0; j < 16; ++j) {
        const bit = j * bits;
        // Only the v1 one-bit groups run least significant bit first.
        const shift = bits === 1 ? bit & 7 : 8 - bits - (bit & 7);
        const delta = (data.getUint8(base + (bit >> 3)) >> shift) & mask;
        lane.setUint8(start + i + j, delta === mask ? stream.byte() : delta);
      }
    }
  }
};

// Reconstruct one four-byte channel at a time. The previous row already lives in the output.
const restore = (target: DataView, offset: number, stride: number, size: number, lanes: DataView, channel: number, seed: number): void => {
  if (channel === 0) {
    for (let k = 0; k < 4; ++k) {
      let value = (seed >>> (8 * k)) & 255;

      for (let i = 0; i < size; ++i) {
        value += unzig(lanes.getUint8(k * 256 + i));
        target.setUint8(offset + k + i * stride, value);
      }
    }
  } else if (channel === 1) {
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

export const decodeAttributes = async (source: Uint8Array, count: number, stride: number, signal?: AbortSignal): Promise<Uint8Array> => {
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

  for (let p = end; p < seed; ++p) {
    if (stream.data.getUint8(p) !== 0) {
      throw new Error('Invalid meshopt attribute padding.');
    }
  }

  for (let k = 0; k < controls; ++k) {
    const channel = stream.data.getUint8(seed + stride + k);

    if (channel > 1 && (channel & 15) !== 2) {
      throw new Error('Invalid meshopt attribute channel.');
    }
  }

  const bytes = new Uint8Array(count * stride);
  const target = new DataView(bytes.buffer);
  const lanes = new DataView(new ArrayBuffer(4 * 256));
  let checkpoint = 1 << 20;

  for (let row = 0; row < count; row += block) {
    if (signal && row * stride >= checkpoint) {
      await yieldMeshopt(signal);
      checkpoint += 1 << 20;
    }

    const size = Math.min(count - row, block);
    const header = stream.take(controls);

    for (let k = 0; k < stride; k += 4) {
      const packed = v1 ? stream.data.getUint8(header + k / 4) : 0;
      const channel = v1 ? stream.data.getUint8(seed + stride + k / 4) : 0;

      for (let lane = 0; lane < 4; ++lane) {
        readLane(stream, lanes, lane * 256, size, v1 ? (packed >> (2 * lane)) & 3 : -1);
      }

      const offset = row * stride + k;
      const previous = row === 0 ? stream.data.getUint32(seed + k, true) : target.getUint32(offset - stride, true);
      restore(target, offset, stride, size, lanes, channel, previous);
    }
  }

  stream.finish();

  return bytes;
};
