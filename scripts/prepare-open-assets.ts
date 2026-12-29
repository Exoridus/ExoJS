/**
 * Rebuild the two catalog packs from pinned local upstream files.
 * See packages/exojs-assets/README.md for the source URLs and tool versions.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { type AssetPackInput, encodeAssetPack, verifyAssetPack } from '@codexo/exojs-build';

const input = resolve(process.argv[2] ?? '.workspace/open-assets');
const output = resolve(process.argv[3] ?? '.workspace/cooked');
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const checked = (file: string, digest: string): Buffer => {
  const bytes = readFileSync(join(input, file));

  if (hash(bytes) !== digest) {
    throw new Error(`Unexpected source bytes: ${file}`);
  }

  return bytes;
};

const run = (tool: string, args: string[], bytes?: Buffer): Buffer =>
  execFileSync(tool, args, { input: bytes, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, MAGICK_THREAD_LIMIT: '1' } });

mkdirSync(output, { recursive: true });

const cook = async (id: string, inputs: AssetPackInput[], sourceBytes: number): Promise<void> => {
  const bytes = await encodeAssetPack(inputs, { blockSize: 65536, compression: 'none' });
  const file = `${id}.${hash(bytes)}.exopack`;
  writeFileSync(join(output, file), bytes);
  const verification = await verifyAssetPack(join(output, file));
  console.log(
    JSON.stringify({
      file,
      sourceBytes,
      bytes: bytes.length,
      entries: inputs.map(item => [item.key, item.bytes?.byteLength]),
      verification,
    }),
  );
};

// Project a rectilinear camera before encoding. The 1K RGBE panorama remains
// independently addressable for lighting; opening the preview never needs it.
const plaza = checked('zwinger_night_4k.hdr', '2e5268fdc8d50006ad3adadf1d37e0309294dc24bd05808214c2b6a1f7a39c29');
const lighting = checked('zwinger_night_1k.hdr', '36c2b020663857ab721fea55594ab304b1a82670b9d3adf408cb356ed7035bdb');
const lake = checked('fish_eagle_hill_2k.hdr', 'f80bafd5333c4b39b2f80557ede99e27db18ca756565e3065994626ddd3eed6b');

const projection = (source: Buffer, size: string, angle: number, yaw: number, grade: string[]): Buffer => {
  const rgb = run('convert', ['hdr:-', ...grade, '-depth', '8', 'ppm:-'], source);

  return run(
    'ffmpeg',
    [
      '-v',
      'error',
      '-threads',
      '1',
      '-filter_threads',
      '1',
      '-i',
      'pipe:0',
      '-vf',
      `v360=input=equirect:output=flat:yaw=${yaw}:pitch=-8:h_fov=${angle}:w=${size.split('x')[0]}:h=${size.split('x')[1]}:interp=lanczos`,
      '-frames:v',
      '1',
      '-threads',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-quality',
      '90',
      '-c:v',
      'libwebp',
      '-f',
      'webp',
      'pipe:1',
    ],
    rgb,
  );
};

const court = projection(plaza, '1600x1100', 104, 39.6, [
  '-gamma',
  '2.1',
  '-channel',
  'R',
  '-evaluate',
  'multiply',
  '0.68',
  '-channel',
  'G',
  '-evaluate',
  'multiply',
  '0.92',
  '-channel',
  'B',
  '-evaluate',
  'multiply',
  '1.45',
  '+channel',
]);
const horizon = projection(lake, '640x640', 66, -31, ['-gamma', '1.4']);
await cook(
  'night-gate',
  [
    { key: 'gate/court.webp', type: 'texture', bytes: court },
    { key: 'gate/horizon.webp', type: 'texture', bytes: horizon },
    { key: 'gate/zwinger.hdr', type: 'binary', bytes: lighting },
  ],
  plaza.length + lighting.length + lake.length,
);

const plates = checked('MetalPlates016A_1K-JPG.zip', 'd55717381061939128938eaa145b0d407e0ae8219bcbe66184605272dda8d5d3');
const plate = (name: string): Buffer =>
  run('unzip', ['-p', join(input, 'MetalPlates016A_1K-JPG.zip'), `MetalPlates016A_1K-JPG_${name}.jpg`]);
const map = (name: string, mode: string): Buffer =>
  run('convert', ['jpg:-', '-resize', '512x512', '-strip', ...mode.split(' '), 'webp:-'], plate(name));
const data = ['AmbientOcclusion', 'Roughness', 'Metalness'].map(name =>
  run('convert', ['jpg:-', '-resize', '512x512', '-colorspace', 'Gray', '-depth', '8', 'pgm:-'], plate(name)),
);
const orm = run(
  'convert',
  ['pgm:-', '-combine', '-set', 'colorspace', 'sRGB', '-define', 'webp:lossless=true', 'webp:-'],
  Buffer.concat(data),
);
await cook(
  'alloy',
  [
    { key: 'alloy/color.webp', type: 'texture', bytes: map('Color', '-quality 88') },
    { key: 'alloy/normal.webp', type: 'texture', bytes: map('NormalGL', '-define webp:lossless=true') },
    { key: 'alloy/orm.webp', type: 'texture', bytes: orm },
  ],
  plates.length,
);
