import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import { Container } from '#rendering/Container';
import { PixelSnapMode } from '#rendering/pixelSnap';
import { Sprite } from '#rendering/sprite/Sprite';
import { Texture } from '#rendering/texture/Texture';
import { packTintRow, packTransformRow, TransformBuffer } from '#rendering/TransformBuffer';

describe('TransformBuffer', () => {
  test('packTransformRow writes the snap mode at offset 6 and keeps offset 7 reserved', () => {
    const row = new Float32Array(8).fill(Number.NaN);

    packTransformRow(row, 0, new Matrix(), PixelSnapMode.Geometry);

    expect(row[6]).toBe(2);
    expect(row[7]).toBe(0);

    packTransformRow(row, 0, new Matrix(), PixelSnapMode.None);

    expect(row[6]).toBe(0);
  });

  test('packTintRow writes r/g/b/a as 0..255 bytes', () => {
    const row = new Uint8Array(4).fill(0xff);

    packTintRow(row, 0, new Color(64, 128, 255, 0.5));

    expect(row[0]).toBe(64);
    expect(row[1]).toBe(128);
    expect(row[2]).toBe(255);
    expect(row[3]).toBe(128); // round(0.5 * 255)
  });

  test('stores transform rows at the requested slot, tint in the parallel tintData row', () => {
    const buffer = new TransformBuffer();
    const transform = new Matrix(2, 3, 11, 5, 7, 13, 0, 0, 1);
    const tint = new Color(64, 128, 255, 0.5);

    buffer.begin();
    buffer.write(0, transform, tint);

    const data = buffer.data;
    const tintData = buffer.tintData;

    expect(buffer.count).toBe(1);
    expect(data[0]).toBe(2);
    expect(data[1]).toBe(3);
    expect(data[2]).toBe(5);
    expect(data[3]).toBe(7);
    expect(data[4]).toBe(11);
    expect(data[5]).toBe(13);
    expect(data[6]).toBe(0);
    expect(data[7]).toBe(0);
    expect(tintData[0]).toBe(64);
    expect(tintData[1]).toBe(128);
    expect(tintData[2]).toBe(255);
    expect(tintData[3]).toBe(128); // round(0.5 * 255)
  });

  test('sparse nodeIndex writes keep the highest slot as frame count', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(3, identity, Color.white);

    expect(buffer.count).toBe(4);
  });

  test('commit snapshot is stable across identical frames', () => {
    const buffer = new TransformBuffer();
    const transform = new Matrix(1, 2, 3, 4, 5, 6, 0, 0, 1);
    const tint = new Color(10, 20, 30, 0.75);

    buffer.begin();
    buffer.write(0, transform, tint);
    const first = buffer.commitSnapshot();

    buffer.begin();
    buffer.write(0, transform, tint);
    const second = buffer.commitSnapshot();

    expect(first.changed).toBe(true);
    expect(second.changed).toBe(false);
    expect(first.hash).toBe(second.hash);
    expect(first.count).toBe(second.count);
  });

  test('bloom upsampling and compositing need distinct uploads even when their row hashes match', () => {
    const buffer = new TransformBuffer();
    const prefix = new Matrix(1, 0, 765, 0, 1, 0);
    const upsample = new Matrix(2, 0, 0, 0, 2, 0);
    const source = new Matrix();
    buffer.push(prefix, Color.white);
    const hash = buffer.frameHash;
    buffer.push(upsample, Color.white);
    const first = buffer.commitSnapshot();
    buffer.consumeDirtyRange(first.count);

    buffer.rewindTo(1, hash);
    buffer.push(source, Color.white);
    const second = buffer.commitSnapshot();
    expect(second.hash).toBe(first.hash);
    expect(second.changed).toBe(true);
    expect(buffer.consumeDirtyRange(second.count)).toEqual({ firstRow: 1, rowCount: 1 });

    buffer.begin();
    buffer.push(prefix, Color.white);
    buffer.push(upsample, Color.white);
    expect(buffer.commitSnapshot().changed).toBe(true);
  });

  test('grows capacity when writing beyond the current slot range', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(64, identity, Color.white);

    expect(buffer.capacity).toBeGreaterThanOrEqual(65);
    expect(buffer.count).toBe(65);
  });

  test('write and push increment the internal write count', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();

    expect(buffer.writeCount).toBe(0);

    buffer.write(0, identity, Color.white);
    buffer.write(1, identity, Color.white);
    buffer.push(identity, Color.white);

    expect(buffer.writeCount).toBe(3);
  });

  test('recordSkippedWrite tracks skips without touching contents or count', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(0, identity, new Color(10, 20, 30, 0.5));
    buffer.recordSkippedWrite();
    buffer.recordSkippedWrite();

    expect(buffer.writeCount).toBe(1);
    expect(buffer.skippedWriteCount).toBe(2);
    // Skips never advance the slot count or write into the buffer.
    expect(buffer.count).toBe(1);
    expect(Array.from(buffer.data.subarray(8, 16))).toEqual(new Array(8).fill(0));
  });

  test('recordUpload accumulates upload count and uploaded record count', () => {
    const buffer = new TransformBuffer();

    buffer.begin();
    buffer.recordUpload(4);
    buffer.recordUpload(6);

    expect(buffer.uploadCount).toBe(2);
    expect(buffer.uploadedRecordCount).toBe(10);
  });

  test('begin resets all transform write/skip/upload counters', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(0, identity, Color.white);
    buffer.recordSkippedWrite();
    buffer.recordUpload(8);

    expect(buffer.writeCount).toBe(1);
    expect(buffer.skippedWriteCount).toBe(1);
    expect(buffer.uploadCount).toBe(1);
    expect(buffer.uploadedRecordCount).toBe(8);

    buffer.begin();

    expect(buffer.writeCount).toBe(0);
    expect(buffer.skippedWriteCount).toBe(0);
    expect(buffer.uploadCount).toBe(0);
    expect(buffer.uploadedRecordCount).toBe(0);
  });

  test('matches nested getGlobalTransform output including skew and anchor semantics', () => {
    const buffer = new TransformBuffer();
    const parent = new Container();
    const child = new Sprite(Texture.white);

    parent.setPosition(32, -12).setScale(1.25, 0.75).setRotation(18).setShear(7, -5);
    child.setPosition(11, 9).setScale(1.5, 0.5).setRotation(-22).setShear(-3, 4).setAnchor(0.5, 0.25);
    child.setTint(new Color(40, 100, 220, 0.6));
    parent.addChild(child);

    const global = child.getGlobalTransform();
    const slot = 7;

    buffer.begin();
    buffer.write(slot, global, child.tint);

    const offset = slot * 8;
    const tintOffset = slot * 4;
    const data = buffer.data;
    const tintData = buffer.tintData;

    expect(buffer.count).toBe(8);
    expect(data[offset + 0]).toBeCloseTo(global.a, 5);
    expect(data[offset + 1]).toBeCloseTo(global.b, 5);
    expect(data[offset + 2]).toBeCloseTo(global.c, 5);
    expect(data[offset + 3]).toBeCloseTo(global.d, 5);
    expect(data[offset + 4]).toBeCloseTo(global.x, 5);
    expect(data[offset + 5]).toBeCloseTo(global.y, 5);
    expect(tintData[tintOffset + 0]).toBe(child.tint.r);
    expect(tintData[tintOffset + 1]).toBe(child.tint.g);
    expect(tintData[tintOffset + 2]).toBe(child.tint.b);
    expect(tintData[tintOffset + 3]).toBe(Math.round(child.tint.a * 255));

    parent.destroy();
  });

  test('consumeDirtyRange returns empty sentinel on a fresh buffer after begin()', () => {
    const buffer = new TransformBuffer();

    buffer.begin();
    const result = buffer.consumeDirtyRange(10);

    expect(result.rowCount).toBe(0);
    expect(result.firstRow).toBe(0);
  });

  test('consumeDirtyRange covers all written slots and clears itself on second call', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(0, identity, Color.white);
    buffer.write(1, identity, Color.white);
    buffer.write(2, identity, Color.white);

    const first = buffer.consumeDirtyRange(3);

    expect(first).toEqual({ firstRow: 0, rowCount: 3 });

    const second = buffer.consumeDirtyRange(3);

    expect(second.rowCount).toBe(0);
  });

  test('consumeDirtyRange tracks reuse below the high-water mark', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(0, identity, Color.white);
    buffer.write(1, identity, Color.white);
    buffer.write(2, identity, Color.white);
    buffer.consumeDirtyRange(3); // clear after first writes

    buffer.write(1, identity, Color.white); // reuse slot 1 below high-water mark

    const result = buffer.consumeDirtyRange(3);

    expect(result).toEqual({ firstRow: 1, rowCount: 1 });
  });

  test('consumeDirtyRange clamps to maxCount — a write above the limit is excluded', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(5, identity, Color.white); // slot 5 is above maxCount = 3

    const result = buffer.consumeDirtyRange(3);

    expect(result.rowCount).toBe(0);
  });

  test('rewindTo restores the write cursor and optionally the frame hash', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(0, identity, Color.white);
    const savedHash = buffer.frameHash;

    buffer.write(1, identity, Color.white);
    buffer.rewindTo(1, savedHash);

    expect(buffer.count).toBe(1);
    expect(buffer.frameHash).toBe(savedHash);
  });

  test('begin() resets the dirty range so consumeDirtyRange returns empty', () => {
    const buffer = new TransformBuffer();
    const identity = new Matrix();

    buffer.begin();
    buffer.write(0, identity, Color.white);
    buffer.write(1, identity, Color.white);

    buffer.begin(); // should reset dirty range

    const result = buffer.consumeDirtyRange(10);

    expect(result.rowCount).toBe(0);
  });
});
