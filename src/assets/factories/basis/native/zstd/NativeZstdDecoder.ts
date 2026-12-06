/*
 * Zstandard decompression adapted from fzstd, Copyright (c) 2020 Arjun Barrett (MIT).
 * See LICENSE-fzstd.txt and README.md. This decoder adds checked input/output,
 * frame checksums, bounded-block execution and frame-local decoding state.
 */
import { failZstd, readZstdEntry, readZstdU32, requireZstdBytes, ZstdReverseBits } from './zstdBits';
import { ZstdChecksum } from './ZstdChecksum';
import {
  decodeZstdHuffman,
  readZstdFseTable,
  readZstdHuffmanTable,
  zstdDefaultLiteralLengths,
  zstdDefaultMatchLengths,
  zstdDefaultOffsets,
  type ZstdFseTable,
  type ZstdHuffmanTable,
  zstdLiteralLengthBase,
  zstdLiteralLengthBits,
  zstdMatchLengthBase,
  zstdMatchLengthBits,
} from './zstdEntropy';

interface FrameHeader {
  readonly offset: number;
  readonly windowSize: number;
  readonly contentSize: number | undefined;
  readonly checksum: boolean;
}

type SequenceTables = readonly [literal: ZstdFseTable, offset: ZstdFseTable, match: ZstdFseTable];

const blockLimit = 128 * 1024;
const maxDecodedBytes = 256 * 1024 * 1024;
const zstdMagic = 0xfd2f_b528;
const isSkippable = (magic: number): boolean => (magic & 0xffff_fff0) === 0x184d_2a50;

const readHeader = (data: Uint8Array, offset: number, budget: number): FrameHeader => {
  requireZstdBytes(data, offset, 5);

  if (readZstdU32(data, offset) !== zstdMagic) {
    return failZstd('unrecognized frame magic');
  }

  const descriptor = readZstdEntry(data, offset + 4);
  const singleSegment = (descriptor & 32) !== 0;
  const checksum = (descriptor & 4) !== 0;
  const contentFlag = descriptor >>> 6;
  const dictionaryFlag = descriptor & 3;
  let cursor = offset + 5;

  if (descriptor & 8) {
    return failZstd('reserved frame-header bit is set');
  }

  let windowSize = 0;

  if (!singleSegment) {
    requireZstdBytes(data, cursor, 1);
    const window = readZstdEntry(data, cursor++);
    const base = 2 ** (10 + (window >>> 3));
    windowSize = base + (base / 8) * (window & 7);

    if (windowSize > budget) {
      return failZstd('window exceeds the decoding budget');
    }
  }

  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
  requireZstdBytes(data, cursor, dictionaryBytes);

  for (let index = 0; index < dictionaryBytes; index++) {
    if (data[cursor + index] !== 0) {
      return failZstd('external dictionaries are unsupported');
    }
  }

  cursor += dictionaryBytes;
  let contentBytes = 1 << contentFlag;

  if (contentFlag === 0) {
    contentBytes = Number(singleSegment);
  }

  requireZstdBytes(data, cursor, contentBytes);
  let contentSize: number | undefined;

  if (contentBytes !== 0) {
    contentSize = 0;

    for (let index = 0; index < contentBytes; index++) {
      contentSize += readZstdEntry(data, cursor + index) * 2 ** (index * 8);
    }

    if (contentBytes === 2) {
      contentSize += 256;
    }

    if (!Number.isSafeInteger(contentSize) || contentSize > budget) {
      return failZstd('frame content size exceeds the decoding budget');
    }
  }

  if (singleSegment) {
    windowSize = contentSize ?? failZstd('single segment is missing its content size');
  }

  return { offset: cursor + contentBytes, windowSize, contentSize, checksum };
};

interface LiteralHeader {
  readonly type: number;
  readonly sizeFormat: number;
  readonly literalSize: number;
  readonly compressedSize: number;
  readonly offset: number;
}

const readLiteralHeader = (data: Uint8Array): LiteralHeader => {
  requireZstdBytes(data, 0, 1);
  const header = readZstdEntry(data, 0);
  const type = header & 3;
  const sizeFormat = (header >>> 2) & 3;
  let literalSize = header >>> 4;
  let compressedSize = 0;
  let offset = 1;

  if (type < 2) {
    if ((sizeFormat & 1) === 0) {
      literalSize = header >>> 3;
    } else {
      requireZstdBytes(data, offset, sizeFormat === 1 ? 1 : 2);
      literalSize |= readZstdEntry(data, offset++) << 4;

      if (sizeFormat === 3) {
        literalSize |= readZstdEntry(data, offset++) << 12;
      }
    }
  } else if (sizeFormat < 2) {
    requireZstdBytes(data, offset, 2);
    literalSize |= (readZstdEntry(data, offset) & 63) << 4;
    compressedSize = (readZstdEntry(data, offset++) >>> 6) | (readZstdEntry(data, offset++) << 2);
  } else if (sizeFormat === 2) {
    requireZstdBytes(data, offset, 3);
    literalSize |= (readZstdEntry(data, offset++) << 4) | ((readZstdEntry(data, offset) & 3) << 12);
    compressedSize = (readZstdEntry(data, offset++) >>> 2) | (readZstdEntry(data, offset++) << 6);
  } else {
    requireZstdBytes(data, offset, 4);
    literalSize |= (readZstdEntry(data, offset++) << 4) | ((readZstdEntry(data, offset) & 63) << 12);
    compressedSize = (readZstdEntry(data, offset++) >>> 6) | (readZstdEntry(data, offset++) << 2) | (readZstdEntry(data, offset++) << 10);
  }

  return { type, sizeFormat, literalSize, compressedSize, offset };
};

/**
 * Internal, dictionary-free Zstandard decoder for a validated KTX2 level.
 *
 * Each call to decodeNextBlock processes at most one 128 KiB block (or one
 * skippable frame). It returns true when more input remains, and false only
 * after all frames and the exact output length have been verified. A worker
 * can yield between calls. finish never performs additional decoding.
 *
 * The input is borrowed and must remain unchanged until decoding completes.
 * The exact-size output is owned by this decoder and transferred by finish.
 */
export class NativeZstdDecoder {
  private readonly data: Uint8Array;
  private readonly output: Uint8Array<ArrayBuffer>;
  private readonly budget: number;
  private readonly literals = new Uint8Array(blockLimit);
  private inputOffset = 0;
  private outputOffset = 0;
  private frameStart = 0;
  private frame: FrameHeader | undefined;
  private checksum: ZstdChecksum | undefined;
  private huffman: ZstdHuffmanTable | undefined;
  private sequences: SequenceTables | undefined;
  private readonly repeats = new Uint32Array([1, 4, 8]);
  private complete = false;
  private failed = false;
  private frameCount = 0;

  public constructor(data: Uint8Array, expectedByteLength: number, maxByteLength: number) {
    if (
      !Number.isSafeInteger(expectedByteLength) ||
      expectedByteLength < 0 ||
      !Number.isSafeInteger(maxByteLength) ||
      maxByteLength < 0 ||
      expectedByteLength > maxByteLength ||
      maxByteLength > maxDecodedBytes
    ) {
      failZstd('invalid or excessive decoded-byte budget');
    }

    this.data = data;
    this.budget = maxByteLength;
    requireZstdBytes(data, 0, 4);
    const magic = readZstdU32(data, 0);

    if (!isSkippable(magic)) {
      const header = readHeader(data, 0, maxByteLength);

      if (header.contentSize !== undefined && header.contentSize > expectedByteLength) {
        failZstd('frame content size exceeds the declared level size');
      }
    }

    this.output = new Uint8Array(expectedByteLength);
  }

  public decodeNextBlock(): boolean {
    if (this.failed) {
      return failZstd('decoder is unusable after an earlier error');
    }

    if (this.complete) {
      return false;
    }

    try {
      return this.decodeBlock();
    } catch (error) {
      this.failed = true;

      throw error;
    }
  }

  public finish(): Uint8Array<ArrayBuffer> {
    if (!this.complete || this.failed) {
      return failZstd('decoding has not completed successfully');
    }

    return this.output;
  }

  private decodeBlock(): boolean {
    const data = this.data;

    if (this.frame === undefined) {
      requireZstdBytes(data, this.inputOffset, 4);
      const magic = readZstdU32(data, this.inputOffset);

      if (isSkippable(magic)) {
        requireZstdBytes(data, this.inputOffset, 8);
        const skip = readZstdU32(data, this.inputOffset + 4);
        requireZstdBytes(data, this.inputOffset + 8, skip);
        this.inputOffset += 8 + skip;

        return this.checkComplete();
      }

      this.frame = readHeader(data, this.inputOffset, this.budget);

      if (this.frame.contentSize !== undefined && this.frame.contentSize > this.output.length - this.outputOffset) {
        return failZstd('frame content size exceeds the remaining output');
      }

      this.frameCount++;
      this.inputOffset = this.frame.offset;
      this.frameStart = this.outputOffset;
      this.huffman = undefined;
      this.sequences = undefined;
      this.repeats.set([1, 4, 8]);
      this.checksum = this.frame.checksum ? new ZstdChecksum() : undefined;
    }

    const frame = this.frame;
    const start = this.outputOffset;
    requireZstdBytes(data, this.inputOffset, 3);
    const first = readZstdEntry(data, this.inputOffset);
    const last = (first & 1) !== 0;
    const type = (first >>> 1) & 3;
    const size = (first >>> 3) | (readZstdEntry(data, this.inputOffset + 1) << 5) | (readZstdEntry(data, this.inputOffset + 2) << 13);
    this.inputOffset += 3;
    const maxBlockSize = Math.min(blockLimit, frame.windowSize);

    if (size > maxBlockSize) {
      return failZstd('block size exceeds its frame limit');
    }

    const storedBytes = type === 1 ? 1 : size;
    requireZstdBytes(data, this.inputOffset, storedBytes);

    if (type === 0) {
      this.requireOutput(size, start, maxBlockSize);
      this.output.set(data.subarray(this.inputOffset, this.inputOffset + size), this.outputOffset);
      this.outputOffset += size;
    } else if (type === 1) {
      this.requireOutput(size, start, maxBlockSize);
      this.output.fill(readZstdEntry(data, this.inputOffset), this.outputOffset, this.outputOffset + size);
      this.outputOffset += size;
    } else if (type === 2) {
      this.decodeCompressed(data.subarray(this.inputOffset, this.inputOffset + size), start, maxBlockSize);
    } else {
      return failZstd('reserved block type');
    }

    this.inputOffset += storedBytes;
    this.checksum?.update(this.output.subarray(start, this.outputOffset));

    if (last) {
      if (frame.contentSize !== undefined && this.outputOffset - this.frameStart !== frame.contentSize) {
        return failZstd('frame content size does not match decoded bytes');
      }

      if (this.checksum !== undefined) {
        requireZstdBytes(data, this.inputOffset, 4);

        if (readZstdU32(data, this.inputOffset) !== this.checksum.digest()) {
          return failZstd('frame checksum mismatch');
        }

        this.inputOffset += 4;
      }

      this.frame = undefined;
      this.checksum = undefined;

      return this.checkComplete();
    }

    return true;
  }

  private checkComplete(): boolean {
    if (this.inputOffset !== this.data.length) {
      return true;
    }

    if (this.frameCount === 0 || this.outputOffset !== this.output.length) {
      return failZstd('decoded level byte length does not match its declaration');
    }

    this.complete = true;

    return false;
  }

  private requireOutput(count: number, blockStart: number, maxBlockSize: number): void {
    const end = this.outputOffset + count;
    const frameContentSize = this.frame?.contentSize;

    if (
      count < 0 ||
      end > this.output.length ||
      end - blockStart > maxBlockSize ||
      (frameContentSize !== undefined && end - this.frameStart > frameContentSize)
    ) {
      failZstd('decoded block exceeds its output bound');
    }
  }

  private decodeLiterals(data: Uint8Array, maxBlockSize: number): { offset: number; literals: Uint8Array } {
    const header = readLiteralHeader(data);
    const { type, sizeFormat, literalSize, compressedSize } = header;
    let offset = header.offset;

    if (literalSize > maxBlockSize) {
      failZstd('literal section exceeds the block size');
    }

    const literals = this.literals.subarray(0, literalSize);

    if (type === 0) {
      requireZstdBytes(data, offset, literalSize);
      literals.set(data.subarray(offset, offset + literalSize));
      offset += literalSize;
    } else if (type === 1) {
      requireZstdBytes(data, offset, 1);
      literals.fill(readZstdEntry(data, offset++));
    } else {
      requireZstdBytes(data, offset, compressedSize);
      const end = offset + compressedSize;

      if (type === 2) {
        const result = readZstdHuffmanTable(data.subarray(0, end), offset);
        this.huffman = result.table;
        offset = result.offset;
      }

      const table = this.huffman;

      if (table === undefined) {
        return failZstd('reused Huffman table is unavailable');
      }

      if (sizeFormat === 0) {
        decodeZstdHuffman(data.subarray(offset, end), literals, table);
      } else {
        requireZstdBytes(data.subarray(0, end), offset, 6);
        const first = readZstdEntry(data, offset) | (readZstdEntry(data, offset + 1) << 8);
        const second = readZstdEntry(data, offset + 2) | (readZstdEntry(data, offset + 3) << 8);
        const third = readZstdEntry(data, offset + 4) | (readZstdEntry(data, offset + 5) << 8);
        offset += 6;
        const fourth = end - offset - first - second - third;
        const segment = Math.ceil(literalSize / 4);

        if (fourth <= 0 || first === 0 || second === 0 || third === 0 || segment * 3 > literalSize) {
          return failZstd('invalid Huffman jump table');
        }

        let output = 0;

        for (const length of [first, second, third, fourth]) {
          decodeZstdHuffman(
            data.subarray(offset, offset + length),
            literals.subarray(output, Math.min(output + segment, literalSize)),
            table,
          );
          offset += length;
          output += segment;
        }
      }

      offset = end;
    }

    return { offset, literals };
  }

  private decodeCompressed(data: Uint8Array, blockStart: number, maxBlockSize: number): void {
    const decoded = this.decodeLiterals(data, maxBlockSize);
    const literals = decoded.literals;
    const literalSize = literals.length;
    let offset = decoded.offset;

    requireZstdBytes(data, offset, 1);
    let sequenceCount = readZstdEntry(data, offset++);

    if (sequenceCount === 0) {
      if (offset !== data.length) {
        return failZstd('unexpected bytes after an empty sequence section');
      }

      this.requireOutput(literalSize, blockStart, maxBlockSize);
      this.output.set(literals, this.outputOffset);
      this.outputOffset += literalSize;

      return;
    }

    if (sequenceCount === 255) {
      requireZstdBytes(data, offset, 2);
      sequenceCount = (readZstdEntry(data, offset++) | (readZstdEntry(data, offset++) << 8)) + 0x7f00;
    } else if (sequenceCount > 127) {
      requireZstdBytes(data, offset, 1);
      sequenceCount = ((sequenceCount - 128) << 8) | readZstdEntry(data, offset++);
    }

    if (sequenceCount * 3 > maxBlockSize) {
      return failZstd('sequence count cannot fit in a block');
    }

    requireZstdBytes(data, offset, 1);
    const modes = readZstdEntry(data, offset++);

    if (modes & 3) {
      return failZstd('reserved sequence-mode bits');
    }

    const tables: [ZstdFseTable, ZstdFseTable, ZstdFseTable] = [zstdDefaultLiteralLengths, zstdDefaultOffsets, zstdDefaultMatchLengths];
    const maxSymbols = [35, 31, 52] as const;

    for (let index = 0; index < 3; index++) {
      const mode = (modes >>> (6 - index * 2)) & 3;

      if (mode === 1) {
        requireZstdBytes(data, offset, 1);
        const symbol = readZstdEntry(data, offset++);

        if (symbol > readZstdEntry(maxSymbols, index)) {
          return failZstd('RLE sequence symbol exceeds its alphabet');
        }

        tables[index] = { accuracy: 0, symbols: new Uint8Array([symbol]), bits: new Uint8Array(1), next: new Uint16Array(1) };
      } else if (mode === 2) {
        const result = readZstdFseTable(data, offset, index === 1 ? 8 : 9, readZstdEntry(maxSymbols, index));
        tables[index] = result.table;
        offset = result.offset;
      } else if (mode === 3) {
        if (this.sequences === undefined) {
          return failZstd('reused FSE table is unavailable');
        }

        tables[index] = readZstdEntry(this.sequences, index);
      }
    }

    this.sequences = tables;
    this.executeSequences(data.subarray(offset), tables, sequenceCount, literals, blockStart, maxBlockSize);
  }

  private executeSequences(
    data: Uint8Array,
    tables: SequenceTables,
    count: number,
    literals: Uint8Array,
    blockStart: number,
    maxBlockSize: number,
  ): void {
    const reader = new ZstdReverseBits(data);
    const [literalTable, offsetTable, matchTable] = tables;
    const output = this.output;
    const frameStart = this.frameStart;
    const windowSize = this.frame?.windowSize ?? 0;
    const contentSize = this.frame?.contentSize;
    // One combined bound replaces the per-sequence requireOutput call; it is the
    // same minimum of the output, block and declared frame limits.
    const outputLimit = Math.min(
      output.length,
      blockStart + maxBlockSize,
      contentSize === undefined ? Number.POSITIVE_INFINITY : frameStart + contentSize,
    );
    const literalSymbols = literalTable.symbols;
    const literalBits = literalTable.bits;
    const literalNext = literalTable.next;
    const offsetSymbols = offsetTable.symbols;
    const offsetBits = offsetTable.bits;
    const offsetNext = offsetTable.next;
    const matchSymbols = matchTable.symbols;
    const matchBits = matchTable.bits;
    const matchNext = matchTable.next;
    const literalSize = literals.length;
    let repeat0 = this.repeats[0]!;
    let repeat1 = this.repeats[1]!;
    let repeat2 = this.repeats[2]!;
    let outputOffset = this.outputOffset;
    let literalState = reader.read(literalTable.accuracy);
    let offsetState = reader.read(offsetTable.accuracy);
    let matchState = reader.read(matchTable.accuracy);
    let literalOffset = 0;

    // FSE states stay below their table size: a validated table's next[state]
    // plus bits[state] fresh bits is always in [0, size). Table reads therefore
    // need no undefined checks; all bitstream reads remain checked.
    for (let sequence = 0; sequence < count; sequence++) {
      const literalCode = literalSymbols[literalState]!;
      const matchCode = matchSymbols[matchState]!;
      const offsetCode = offsetSymbols[offsetState]!;
      // Table construction limits every code to its alphabet, so the baseline
      // tables below are indexed within bounds. Offset codes above 30 exceed
      // signed 32-bit shifts and keep exact floating-point arithmetic.
      const offsetValue = (offsetCode <= 30 ? 1 << offsetCode : 2 ** offsetCode) + reader.read(offsetCode);
      const matchLength = zstdMatchLengthBase[matchCode]! + reader.read(zstdMatchLengthBits[matchCode]!);
      const literalLength = zstdLiteralLengthBase[literalCode]! + reader.read(zstdLiteralLengthBits[literalCode]!);

      if (literalLength > literalSize - literalOffset) {
        return failZstd('sequence consumes unavailable literals');
      }

      if (outputOffset + literalLength + matchLength > outputLimit) {
        return failZstd('decoded block exceeds its output bound');
      }

      copyLiterals(output, outputOffset, literals, literalOffset, literalLength);
      outputOffset += literalLength;
      literalOffset += literalLength;
      let distance: number;

      if (offsetValue > 3) {
        distance = offsetValue - 3;
        repeat2 = repeat1;
        repeat1 = repeat0;
        repeat0 = distance;
      } else {
        const index = offsetValue - (literalLength === 0 ? 0 : 1);

        if (index === 0) {
          distance = repeat0;
        } else {
          if (index === 1) {
            distance = repeat1;
          } else {
            distance = index === 2 ? repeat2 : repeat0 - 1;
            repeat2 = repeat1;
          }

          repeat1 = repeat0;
          repeat0 = distance;
        }
      }

      if (distance <= 0 || distance > outputOffset - frameStart || distance > windowSize) {
        return failZstd('match distance exceeds available frame history');
      }

      copyMatch(output, outputOffset, distance, matchLength);
      outputOffset += matchLength;

      if (sequence + 1 < count) {
        literalState = literalNext[literalState]! + reader.read(literalBits[literalState]!);
        matchState = matchNext[matchState]! + reader.read(matchBits[matchState]!);
        offsetState = offsetNext[offsetState]! + reader.read(offsetBits[offsetState]!);
      }
    }

    if (reader.position !== 0) {
      return failZstd('sequence bitstream has excess bits');
    }

    this.repeats[0] = repeat0;
    this.repeats[1] = repeat1;
    this.repeats[2] = repeat2;
    this.outputOffset = outputOffset;
    const remaining = literalSize - literalOffset;
    this.requireOutput(remaining, blockStart, maxBlockSize);
    output.set(literals.subarray(literalOffset), this.outputOffset);
    this.outputOffset += remaining;
  }
}

const copyLiterals = (output: Uint8Array, start: number, literals: Uint8Array, offset: number, length: number): void => {
  if (length <= 16) {
    for (let index = 0; index < length; index++) {
      output[start + index] = literals[offset + index]!;
    }
  } else {
    output.set(literals.subarray(offset, offset + length), start);
  }
};

/** Forward LZ copy; overlapping matches repeat the most recent `distance` bytes. */
const copyMatch = (output: Uint8Array, start: number, distance: number, length: number): void => {
  const source = start - distance;

  // Short matches dominate texture payloads; a byte loop is cheaper than a
  // native call there and naturally reproduces overlapping forward copies.
  if (length <= 32) {
    for (let index = 0; index < length; index++) {
      output[start + index] = output[source + index]!;
    }

    return;
  }

  const first = Math.min(distance, length);
  output.copyWithin(start, source, source + first);
  let copied = first;

  // copyWithin has memmove semantics. Doubling a completed prefix preserves
  // forward LZ overlap semantics without a JavaScript loop over every byte.
  while (copied < length) {
    const count = Math.min(copied, length - copied);
    output.copyWithin(start + copied, start, start + count);
    copied += count;
  }
};
