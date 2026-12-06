/*
 * XXH64 algorithm adapted from zstdify, Copyright (c) 2025 Ben Houston (MIT).
 * See LICENSE-zstdify.txt. This implementation uses exact 32-bit lane pairs
 * and incremental stripes to bound allocation and checksum scheduling cost.
 */
import { readZstdEntry } from './zstdBits';

const prime1Low = 0x85eb_ca87;
const prime1High = 0x9e37_79b1;
const prime2Low = 0x27d4_eb4f;
const prime2High = 0xc2b2_ae3d;
const prime3Low = 0x9e37_79f9;
const prime3High = 0x1656_67b1;
const prime4Low = 0xc2b2_ae63;
const prime4High = 0x85eb_ca77;
const prime5Low = 0x1656_67c5;
const prime5High = 0x27d4_eb2f;

/** Low 64 bits of arithmetic, without BigInt allocations in the stripe loop. */
class HashWord {
  public low: number;
  public high: number;

  public constructor(low = 0, high = 0) {
    this.low = low;
    this.high = high;
  }

  public set(low: number, high: number): this {
    this.low = low;
    this.high = high;

    return this;
  }

  public add(low: number, high: number): this {
    const sum = this.low + low;
    this.high = (this.high + high + (sum >= 0x1_0000_0000 ? 1 : 0)) >>> 0;
    this.low = sum >>> 0;

    return this;
  }

  public multiply(low: number, high: number): this {
    const a0 = this.low & 65535;
    const a1 = this.low >>> 16;
    const b0 = low & 65535;
    const b1 = low >>> 16;
    const first = a0 * b0;
    const middle = a1 * b0 + a0 * b1 + (first >>> 16);
    // The 16-bit products and their sums stay exactly representable in a Number.
    const upperProduct = a1 * b1 + Math.floor(middle / 65536);
    this.high = (upperProduct + Math.imul(this.high, low) + Math.imul(this.low, high)) >>> 0;
    this.low = Math.imul(this.low, low) >>> 0;

    return this;
  }

  public rotate(bits: number): this {
    const low = this.low;
    this.low = ((low << bits) | (this.high >>> (32 - bits))) >>> 0;
    this.high = ((this.high << bits) | (low >>> (32 - bits))) >>> 0;

    return this;
  }

  public xor(low: number, high: number): this {
    this.low = (this.low ^ low) >>> 0;
    this.high = (this.high ^ high) >>> 0;

    return this;
  }

  public xorShift(bits: number): this {
    if (bits >= 32) {
      this.low = (this.low ^ (this.high >>> (bits - 32))) >>> 0;
    } else {
      this.low = (this.low ^ ((this.low >>> bits) | (this.high << (32 - bits)))) >>> 0;
      this.high = (this.high ^ (this.high >>> bits)) >>> 0;
    }

    return this;
  }
}

/** Incremental XXH64 with seed zero, truncated to the Zstandard frame checksum. */
export class ZstdChecksum {
  private readonly first = new HashWord(prime1Low, prime1High).add(prime2Low, prime2High);
  private readonly second = new HashWord(prime2Low, prime2High);
  private readonly third = new HashWord();
  private readonly fourth = new HashWord(-prime1Low >>> 0, ~prime1High >>> 0);
  private readonly scratch = new HashWord();
  private readonly remainder = new Uint8Array(32);
  private readonly remainderView = new DataView(this.remainder.buffer);
  private buffered = 0;
  private length = 0;

  public update(data: Uint8Array): void {
    this.length += data.length;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let offset = 0;

    if (this.buffered !== 0) {
      const count = Math.min(32 - this.buffered, data.length);
      this.remainder.set(data.subarray(0, count), this.buffered);
      this.buffered += count;
      offset = count;

      if (this.buffered === 32) {
        this.processStripe(this.remainderView, 0);
        this.buffered = 0;
      }
    }

    while (offset + 32 <= data.length) {
      this.processStripe(view, offset);
      offset += 32;
    }

    if (offset < data.length) {
      this.remainder.set(data.subarray(offset), this.buffered);
      this.buffered += data.length - offset;
    }
  }

  public digest(): number {
    const result = new HashWord(prime5Low, prime5High);

    if (this.length >= 32) {
      result.set(0, 0);
      this.addRotated(result, this.first, 1);
      this.addRotated(result, this.second, 7);
      this.addRotated(result, this.third, 12);
      this.addRotated(result, this.fourth, 18);
      this.merge(result, this.first);
      this.merge(result, this.second);
      this.merge(result, this.third);
      this.merge(result, this.fourth);
    }

    result.add(this.length, 0);
    let offset = 0;

    while (offset + 8 <= this.buffered) {
      this.roundValue(this.remainderView.getUint32(offset, true), this.remainderView.getUint32(offset + 4, true));
      result.xor(this.scratch.low, this.scratch.high).rotate(27).multiply(prime1Low, prime1High).add(prime4Low, prime4High);
      offset += 8;
    }

    if (offset + 4 <= this.buffered) {
      this.scratch.set(this.remainderView.getUint32(offset, true), 0).multiply(prime1Low, prime1High);
      result.xor(this.scratch.low, this.scratch.high).rotate(23).multiply(prime2Low, prime2High).add(prime3Low, prime3High);
      offset += 4;
    }

    while (offset < this.buffered) {
      this.scratch.set(readZstdEntry(this.remainder, offset++), 0).multiply(prime5Low, prime5High);
      result.xor(this.scratch.low, this.scratch.high).rotate(11).multiply(prime1Low, prime1High);
    }

    return result.xorShift(33).multiply(prime2Low, prime2High).xorShift(29).multiply(prime3Low, prime3High).xorShift(32).low;
  }

  private addRotated(result: HashWord, lane: HashWord, bits: number): void {
    this.scratch.set(lane.low, lane.high).rotate(bits);
    result.add(this.scratch.low, this.scratch.high);
  }

  private roundValue(low: number, high: number): void {
    this.scratch.set(low, high).multiply(prime2Low, prime2High).rotate(31).multiply(prime1Low, prime1High);
  }

  private merge(result: HashWord, lane: HashWord): void {
    this.roundValue(lane.low, lane.high);
    result.xor(this.scratch.low, this.scratch.high).multiply(prime1Low, prime1High).add(prime4Low, prime4High);
  }

  private roundLane(lane: HashWord, data: DataView, offset: number): void {
    this.scratch.set(data.getUint32(offset, true), data.getUint32(offset + 4, true)).multiply(prime2Low, prime2High);
    lane.add(this.scratch.low, this.scratch.high).rotate(31).multiply(prime1Low, prime1High);
  }

  private processStripe(data: DataView, offset: number): void {
    this.roundLane(this.first, data, offset);
    this.roundLane(this.second, data, offset + 8);
    this.roundLane(this.third, data, offset + 16);
    this.roundLane(this.fourth, data, offset + 24);
  }
}
