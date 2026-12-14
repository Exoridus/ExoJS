import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import { PixelSnapMode } from '#rendering/pixelSnap';
import { TransformBuffer } from '#rendering/TransformBuffer';

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Independent unsigned arithmetic and DataView conversion, including the original float read/write round trip. */
const mix = (hash: number, word: number): number => Number(((BigInt(hash) ^ BigInt(word)) * 0x1000193n) & 0xffff_ffffn);

const referenceRowHash = (hash: number, slot: number, matrix: Matrix, tint: Color, snap: PixelSnapMode): number => {
  const value = new DataView(new ArrayBuffer(4));
  const words = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.x, matrix.y, snap, 0];
  let result = mix(hash, slot);

  for (const word of words) {
    value.setFloat32(0, word, littleEndian);
    value.setFloat32(0, value.getFloat32(0, littleEndian), littleEndian);
    result = mix(result, value.getUint32(0, littleEndian));
  }

  const packedTint = new Uint8Array([tint.r, tint.g, tint.b, Math.round(tint.a * 255)]);
  const tintWord = (packedTint[0]! << 24) | (packedTint[1]! << 16) | (packedTint[2]! << 8) | packedTint[3]!;

  return mix(result, tintWord >>> 0);
};

const floatFromBits = (bits: number): number => new Float32Array(new Uint32Array([bits]).buffer)[0]!;

describe('transform row hash numerical reference', () => {
  test('matches the independent reference through growth, sparse writes and every snap mode', () => {
    const buffer = new TransformBuffer();
    const matrix = new Matrix();
    const tint = new Color(31, 127, 254, 0.625);
    let expected = 0x811c9dc5;

    for (let step = 0; step < 257; step++) {
      const slot = (step * 127) % 521;
      const snap = (step % 3) as PixelSnapMode;
      matrix.set(1 + step / 17, -step / 19, step * 0.625, step / 23, -1 - step / 29, -step * 0.375);
      buffer.write(slot, matrix, tint, snap);
      expected = referenceRowHash(expected, slot, matrix, tint, snap);

      expect(buffer.frameHash).toBe(expected);
    }

    const snapshot = buffer.commitSnapshot();

    expect(snapshot.hash).toBe(mix(expected, buffer.count));
    expect(buffer.capacity).toBeGreaterThan(16);
  });

  test('preserves signed zero, subnormal, overflow, infinity and NaN conversion semantics', () => {
    const values = [
      0,
      -0,
      Number.MIN_VALUE,
      -Number.MIN_VALUE,
      2 ** -149,
      -(2 ** -149),
      2 ** -126,
      3.4028234663852886e38,
      -3.4028234663852886e38,
      Number.MAX_VALUE,
      -Number.MAX_VALUE,
      Infinity,
      -Infinity,
      Number.NaN,
      floatFromBits(0x7f80_0001),
      floatFromBits(0x7fc0_0001),
      floatFromBits(0xff80_0001),
      floatFromBits(0xffc1_2345),
    ];
    const buffer = new TransformBuffer();
    const tint = new Color(255, 0, 0, 0.5);
    let expected = 0x811c9dc5;

    for (let index = 0; index < values.length; index++) {
      const value = values[index]!;
      const matrix = new Matrix(value, value, value, value, value, value);
      buffer.write(index, matrix, tint);
      expected = referenceRowHash(expected, index, matrix, tint, PixelSnapMode.None);

      expect(buffer.frameHash).toBe(expected);
    }
  });

  test('keeps restored hash snapshots and reused slots independent of retired rows', () => {
    const buffer = new TransformBuffer();
    const first = new Matrix(1.25, -0.75, 4.5, 0.625, 2.25, -3.75);
    const discarded = new Matrix(2, 1, 200, -1, 2, 300);
    const replacement = new Matrix(-2, 0.25, 30, -0.75, 4, -10);
    const tint = new Color(0, 127, 255, 0.375);

    buffer.write(0, first, tint);
    const firstHash = buffer.frameHash;
    buffer.write(80, discarded, tint);
    buffer.rewindTo(1, firstHash);
    buffer.write(1, replacement, tint, PixelSnapMode.Position);

    const expected = referenceRowHash(firstHash, 1, replacement, tint, PixelSnapMode.Position);

    expect(buffer.frameHash).toBe(expected);
    expect(buffer.commitSnapshot().hash).toBe(mix(expected, 2));

    buffer.begin();
    buffer.write(0, first, tint);
    buffer.write(1, replacement, tint, PixelSnapMode.Position);

    expect(buffer.commitSnapshot().changed).toBe(false);
  });
});
