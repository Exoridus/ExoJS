import { AssetDecodeError } from '#assets/AssetDecodeError';

export const failZstd = (message: string): never => {
  throw new AssetDecodeError({ assetType: 'ktx2', message: `Invalid Zstandard payload: ${message}.` });
};

export const requireZstdBytes = (data: Uint8Array, offset: number, length: number): void => {
  if (offset < 0 || length < 0 || offset > data.length - length) {
    failZstd('truncated input');
  }
};

/** Checked input and entropy-table access; malformed streams must never become undefined arithmetic. */
export const readZstdEntry = <T>(data: ArrayLike<T>, index: number): T => {
  const value = data[index];

  if (value === undefined) {
    return failZstd('read outside bounded data');
  }

  return value;
};

export const readZstdU32 = (data: Uint8Array, offset: number): number =>
  (readZstdEntry(data, offset) |
    (readZstdEntry(data, offset + 1) << 8) |
    (readZstdEntry(data, offset + 2) << 16) |
    (readZstdEntry(data, offset + 3) << 24)) >>>
  0;

/** Reads up to 31 bits. The caller validates the consumed range; unused lookahead is zero. */
export const readZstdBits = (data: Uint8Array, position: number, count: number): number => {
  if (count === 0) {
    return 0;
  }

  const byte = position >>> 3;
  const shift = position & 7;
  const word = ((data[byte] ?? 0) | ((data[byte + 1] ?? 0) << 8) | ((data[byte + 2] ?? 0) << 16) | ((data[byte + 3] ?? 0) << 24)) >>> 0;
  const available = 32 - shift;

  if (count <= available) {
    return (word >>> shift) & (2 ** count - 1);
  }

  return (word >>> shift) + ((data[byte + 4] ?? 0) & (2 ** (count - available) - 1)) * 2 ** available;
};

/** Backwards Zstandard bitstream, with an explicit one-bit end marker. */
export class ZstdReverseBits {
  public position: number;
  private readonly data: Uint8Array;

  public constructor(data: Uint8Array) {
    const last = readZstdEntry(data, data.length - 1);

    if (last === 0) {
      failZstd('missing entropy bitstream end marker');
    }

    this.data = data;
    this.position = (data.length - 1) * 8 + 31 - Math.clz32(last);
  }

  public read(count: number): number {
    const position = this.position;

    // Fast path: one 32-bit load. byte = floor((position - 25) / 8) keeps at
    // least 25 unconsumed bits in the word, and byte + 3 cannot pass the final
    // input byte, which holds the end marker.
    if (position >= 32 && count >= 0 && count <= 25) {
      const byte = (position - 25) >>> 3;
      const data = this.data;
      const word = data[byte]! | (data[byte + 1]! << 8) | (data[byte + 2]! << 16) | (data[byte + 3]! << 24);
      this.position = position - count;

      return (word >>> (position - byte * 8 - count)) & ((1 << count) - 1);
    }

    if (count < 0 || count > 31 || this.position < count) {
      return failZstd('entropy bitstream underflow');
    }

    this.position -= count;

    return readZstdBits(this.data, this.position, count);
  }

  /** Huffman table lookahead may be padded; consumed code bits may never be padded. */
  public peekPadded(count: number): number {
    if (this.position >= count) {
      return readZstdBits(this.data, this.position - count, count);
    }

    return readZstdBits(this.data, 0, this.position) * 2 ** (count - this.position);
  }
}
