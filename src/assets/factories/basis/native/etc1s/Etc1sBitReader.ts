import { checkedValue } from './checkedValue';

// Basis Universal ETC1S entropy decoding, adapted from Binomial LLC's Apache-2.0 reference.
// See LICENSE and README.md for source attribution and the changes in this implementation.
const codeLengthOrder = new Uint8Array([17, 18, 19, 20, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15, 16]);
/** A bounded, least-significant-bit-first reader for one ETC1S entropy stream. */
export class Etc1sBitReader {
  private position = 0;

  public constructor(private readonly bytes: Uint8Array) {}

  public peek(count: number): number {
    const byte = this.position >>> 3;
    const shift = this.position & 7;
    const value = (this.bytes[byte] ?? 0) | ((this.bytes[byte + 1] ?? 0) << 8) | ((this.bytes[byte + 2] ?? 0) << 16);

    return (value >>> shift) & ((1 << count) - 1);
  }

  public read(count: number): number {
    const result = this.peek(count);
    this.skip(count);

    return result;
  }

  public skip(count: number): void {
    if (count < 0 || count > 16 || this.position + count > this.bytes.length * 8) {
      throw new Error('ETC1S entropy stream is truncated.');
    }

    this.position += count;
  }

  public variableLength(chunkBits: number, maximum: number): number {
    let result = 0;
    let factor = 1;

    for (let chunk = 0; chunk < Math.ceil(32 / chunkBits); chunk++) {
      const value = this.read(chunkBits + 1);
      result += (value & ((1 << chunkBits) - 1)) * factor;

      if (result > maximum) {
        throw new Error('ETC1S repeat exceeds the remaining image.');
      }

      if ((value & (1 << chunkBits)) === 0) {
        return result;
      }

      factor *= 1 << chunkBits;
    }

    throw new Error('ETC1S variable-length integer overflows.');
  }

  public huffmanTable(required = true, maximumSymbols = 16384): Etc1sHuffmanTable {
    const total = this.read(14);

    if (total > maximumSymbols) {
      throw new Error('ETC1S Huffman alphabet exceeds its codec range.');
    }

    if (total === 0) {
      if (required) {
        throw new Error('ETC1S requires a nonempty Huffman table.');
      }

      return new Etc1sHuffmanTable(new Uint8Array(0));
    }

    const count = this.read(5);

    if (count === 0 || count > codeLengthOrder.length) {
      throw new Error('ETC1S Huffman code-length alphabet is invalid.');
    }

    const alphabet = new Uint8Array(21);

    for (let index = 0; index < count; index++) {
      alphabet[checkedValue(codeLengthOrder[index])] = this.read(3);
    }

    const lengths = new Etc1sHuffmanTable(alphabet);
    const codes = new Uint8Array(total);
    let position = 0;

    while (position < total) {
      const symbol = lengths.decode(this);

      if (symbol <= 16) {
        codes[position++] = symbol;
      } else {
        const zero = symbol === 17 || symbol === 18;
        let countBits = 7;
        let minimum = 3;

        if (symbol === 17) {
          countBits = 3;
        } else if (symbol === 18) {
          minimum = 11;
        } else if (symbol === 19) {
          countBits = 2;
        } else {
          minimum = 7;
        }

        const run = this.read(countBits) + minimum;

        if (position + run > total || (!zero && (position === 0 || checkedValue(codes[position - 1]) === 0))) {
          throw new Error('ETC1S Huffman code-length repeat is invalid.');
        }

        if (!zero) {
          codes.fill(checkedValue(codes[position - 1]), position, position + run);
        }

        position += run;
      }
    }

    return new Etc1sHuffmanTable(codes);
  }
}
/** Canonical Huffman table with bounded allocation and explicit invalid-code entries. */
class Etc1sHuffmanTable {
  public readonly symbolCount: number;
  private readonly table: Int32Array;
  private readonly bits: number;

  public constructor(lengths: Uint8Array) {
    this.symbolCount = lengths.length;
    const counts = new Uint32Array(17);
    let used = 0;
    let maximum = 0;

    for (const length of lengths) {
      if (length > 16) {
        throw new Error('ETC1S Huffman code exceeds sixteen bits.');
      }

      if (length !== 0) {
        counts[length] = checkedValue(counts[length]) + 1;
        used++;
        maximum = Math.max(maximum, length);
      }
    }

    if (lengths.length > 0 && used === 0) {
      throw new Error('ETC1S Huffman table contains no codes.');
    }

    const next = new Uint32Array(17);
    let remaining = 1;

    for (let length = 1; length <= maximum; length++) {
      remaining = remaining * 2 - checkedValue(counts[length]);
      next[length] = (checkedValue(next[length - 1]) + checkedValue(counts[length - 1])) * 2;

      if (remaining < 0) {
        throw new Error('ETC1S Huffman table is oversubscribed.');
      }
    }

    if (used > 1 && remaining !== 0) {
      throw new Error('ETC1S Huffman table is incomplete.');
    }

    this.bits = maximum;
    this.table = new Int32Array(1 << maximum);

    for (let symbol = 0; symbol < lengths.length; symbol++) {
      const length = checkedValue(lengths[symbol]);

      if (length === 0) {
        continue;
      }

      let code = checkedValue(next[length]);
      next[length] = code + 1;
      let reversed = 0;

      for (let bit = 0; bit < length; bit++) {
        reversed = (reversed << 1) | (code & 1);
        code >>>= 1;
      }

      for (let index = reversed; index < this.table.length; index += 1 << length) {
        this.table[index] = (length << 16) | symbol;
      }
    }
  }

  public decode(reader: Etc1sBitReader): number {
    const entry = checkedValue(this.table[reader.peek(this.bits)]);
    const length = entry >>> 16;

    if (length === 0) {
      throw new Error('ETC1S Huffman stream contains an undefined code.');
    }

    reader.skip(length);

    return entry & 0xffff;
  }
}
