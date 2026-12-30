import { deflateSync } from 'node:zlib';

const crc32 = (bytes: Uint8Array): number => {
  let value = 0xffffffff;

  for (const byte of bytes) {
    value ^= byte;

    for (let bit = 0; bit < 8; bit++) {
      value = (value >>> 1) ^ ((value & 1) === 0 ? 0 : 0xedb88320);
    }
  }

  return (value ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Buffer): Buffer => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length);
  header.write(type, 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])));

  return Buffer.concat([header, data, crc]);
};

/** Small self-authored raster fixture; existing ExoJS TextureFactory expects raster image bytes. */
export const createShipPng = (): Buffer => {
  const width = 48;
  const scanlines = Buffer.alloc((width * 4 + 1) * width);

  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * (width * 4 + 1) + 1 + x * 4;
      const ship = y >= 3 && y <= 40 && Math.abs(x - 24) <= (y - 3) * 0.51 && (y <= 32 || Math.abs(x - 24) >= (y - 32) * 2.3);
      const window = y >= 13 && y <= 28 && Math.abs(x - 24) <= (y - 13) * 0.46;
      const flame = y >= 35 && y < 45 && Math.abs(x - 24) <= (45 - y) * 0.4;
      const rgba = window ? [23, 48, 60, 255] : ship ? [140, 226, 185, 255] : flame ? [237, 174, 114, 255] : [0, 0, 0, 0];
      scanlines.set(rgba, offset);
    }
  }

  const dimensions = Buffer.alloc(13);
  dimensions.writeUInt32BE(width, 0);
  dimensions.writeUInt32BE(width, 4);
  dimensions[8] = 8;
  dimensions[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', dimensions),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};
