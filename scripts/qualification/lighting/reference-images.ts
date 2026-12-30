/** Offline numerical reference images. These are not native rendered screenshots. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

import {
  createLightingReferenceScenes,
  referenceBitmaskModel,
  referenceCapture,
  referenceDiffuse,
  referencePixel,
  referenceProjectedRayModel,
} from './reference.ts';

const output = resolve(process.argv[2] ?? '.workspace/qualification/lighting/reference-images');
const width = 96;
const height = 54;
const captureWidth = 192;
const captureHeight = 108;
const samples = 4096;
const hash = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

const encode = (value: number): number => {
  const mapped = Math.max(value, 0) / (1 + Math.max(value, 0));

  return Math.round(255 * (mapped <= 0.0031308 ? mapped * 12.92 : 1.055 * mapped ** (1 / 2.4) - 0.055));
};

const crc32 = (bytes: Buffer): number => {
  let value = 0xffffffff;

  for (const byte of bytes) {
    value ^= byte;

    for (let bit = 0; bit < 8; bit++) {
      value = (value >>> 1) ^ ((value & 1) === 0 ? 0 : 0xedb88320);
    }
  }

  return (value ^ 0xffffffff) >>> 0;
};

const chunk = (name: string, value: Buffer): Buffer => {
  const data = Buffer.concat([Buffer.from(name), value]);
  const size = Buffer.alloc(4);
  const crc = Buffer.alloc(4);
  size.writeUInt32BE(value.length);
  crc.writeUInt32BE(crc32(data));

  return Buffer.concat([size, data, crc]);
};

const png = (pixels: Buffer): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const scanlines = Buffer.alloc(height * (width * 3 + 1));

  for (let row = 0; row < height; row++) {
    pixels.copy(scanlines, row * (width * 3 + 1) + 1, row * width * 3, (row + 1) * width * 3);
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

await mkdir(output, { recursive: true });
const entries: Array<Record<string, unknown>> = [];
const figures: string[] = [];
const columns = [
  'Independent geometry reference',
  'Projected rays: 64 x 128',
  'Experimental bitmask: 6 x 12',
  'Ray absolute HDR error',
] as const;

for (const original of createLightingReferenceScenes().filter(scene =>
  ['parallel-area-emitter', 'colored-interior', 'thin-wall'].includes(scene.name),
)) {
  const scene = { ...original, camera: { ...original.camera, aspect: captureWidth / captureHeight } };
  const snapshot = referenceCapture(scene, captureWidth, captureHeight);
  const images = columns.map(() => Buffer.alloc(width * height * 3));
  const values = new Float64Array(width * height * 9);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const captureX = x * 2 + 1;
      const captureY = y * 2 + 1;
      const receiver = referencePixel(snapshot, captureX, captureY);

      if (receiver === null) {
        continue;
      }

      const exact = referenceDiffuse(scene.surfaces, receiver.position, receiver.normal, samples, 6);
      const ray = referenceProjectedRayModel(snapshot, captureX, captureY, { radius: 6, thickness: 0.15, rays: 64, steps: 128, slices: 6 });
      const mask = referenceBitmaskModel(snapshot, captureX, captureY, { radius: 6, thickness: 0.15, rays: 64, steps: 256, slices: 8 });
      const base = (y * width + x) * 3;

      for (const [index, estimate] of [exact, ray, mask].entries()) {
        for (let channel = 0; channel < 3; channel++) {
          values[(y * width + x) * 9 + index * 3 + channel] = estimate.incoming[channel];
          images[index][base + channel] = encode(receiver.radiance[channel] + estimate.incoming[channel] * 0.8);
        }
      }

      const error = Math.max(...ray.incoming.map((value, channel) => Math.abs(value - exact.incoming[channel])));
      images[3][base] = Math.round(Math.min(error * 4, 1) * 255);
      images[3][base + 1] = Math.round(Math.min(error, 1) * 255);
      images[3][base + 2] = 0;
    }
  }

  const panelImages: string[] = [];

  for (const [index, pixels] of images.entries()) {
    const data = png(pixels);
    const name = `${scene.name}-${index}.png`;
    await writeFile(resolve(output, name), data);
    entries.push({ scene: scene.name, column: columns[index], file: name, sha256: hash(data) });
    panelImages.push(
      `<figure><figcaption>${columns[index]}</figcaption><img alt="${scene.name}: ${columns[index]}" src="data:image/png;base64,${data.toString('base64')}"></figure>`,
    );
  }

  const linearFile = `${scene.name}-linear.f64`;
  await writeFile(resolve(output, linearFile), Buffer.from(values.buffer));
  entries.push({
    scene: scene.name,
    geometrySha256: hash(JSON.stringify(scene)),
    linearFile,
    linearSha256: hash(Buffer.from(values.buffer)),
  });
  figures.push(`<section><h2>${scene.name}</h2><div class="row">${panelImages.join('')}</div></section>`);
}

const html = `<!doctype html><meta charset="utf-8"><title>Offline CPU lighting references</title><style>body{background:#121722;color:#edf0f5;font:16px system-ui;margin:32px;max-width:1250px}h1{font-size:28px}.row{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}figure{margin:0}figcaption{font-size:12px;min-height:32px;color:#c5cfdf}img{width:100%;image-rendering:pixelated;background:black;border:1px solid #435069}p{line-height:1.55;max-width:1000px}h2{font-size:18px}</style><h1>Offline CPU lighting reference comparison</h1><p><strong>Diagnostic numerical images. These are not ExoJS native screenshots or GPU performance evidence.</strong> ${width} x ${height} output probes from a ${captureWidth} x ${captureHeight} exact first-layer capture. The independent geometry reference uses ${samples} cosine-weighted rays per receiver. Display is one-sided source emission plus 0.8 times incident diffuse, using shared Reinhard mapping and sRGB encoding. The error panel shows absolute incoming HDR difference, with red saturating at 0.25 and yellow at 1.0.</p>${figures.join('')}<p>The wall in the last scene lies in the camera plane and is absent from both screen-space estimators' inputs. The independent geometry reference still blocks it. These images deliberately expose that limitation. Raw linear RGB arrays and content hashes accompany this page.</p>`;
await writeFile(resolve(output, 'index.html'), html);
await writeFile(
  resolve(output, 'manifest.json'),
  `${JSON.stringify(
    {
      kind: 'offline-cpu-numerical-reference-images',
      nativeRendering: false,
      gpuQualification: false,
      outputResolution: [width, height],
      captureResolution: [captureWidth, captureHeight],
      referenceSamples: samples,
      sourceHashes: Object.fromEntries(
        await Promise.all(
          ['scripts/qualification/lighting/reference.ts', 'scripts/qualification/lighting/reference-images.ts'].map(async path => [
            path,
            hash(await readFile(path)),
          ]),
        ),
      ),
      linearLayout: 'Little-endian float64; row-major pixels; reference RGB, ray RGB, bitmask RGB per pixel.',
      htmlSha256: hash(html),
      entries,
    },
    null,
    2,
  )}\n`,
);
process.stdout.write(`${JSON.stringify({ output, images: 12, nativeRendering: false })}\n`);
