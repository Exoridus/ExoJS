import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import catalog from '../src/music/catalog.json' with { type: 'json' };

const check = (bytes: Uint8Array, hash: string) => {
  if (createHash('sha256').update(bytes).digest('hex') !== hash) {
    throw Error('Sample checksum mismatch');
  }
};

for (const { url, file, sourceHash, sha256 } of catalog.samples) {
  const response = await fetch(url);

  if (!response.ok) {
    throw Error(url);
  }

  const input = new Uint8Array(await response.arrayBuffer());
  check(input, sourceHash);
  const dir = await mkdtemp(join(tmpdir(), 'exo-sample-'));
  const src = join(dir, 'source.wav');
  await writeFile(src, input);
  const convert = () =>
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-i',
      src,
      '-ac',
      '1',
      '-ar',
      '24000',
      '-af',
      'atrim=end=2.5,afade=t=out:st=2.15:d=0.35',
      '-bitexact',
      '-f',
      'wav',
      'pipe:1',
    ]);
  const wav = await Promise.resolve()
    .then(convert)
    .finally(async () => {
      await unlink(src);
      await rmdir(dir);
    });
  // A pipe is not seekable, so FFmpeg leaves the two RIFF lengths unset.
  wav.writeUInt32LE(wav.length - 8, 4);
  const offset = wav.indexOf('data') + 4;
  wav.writeUInt32LE(wav.length - offset - 4, offset);
  check(wav, sha256);
  await writeFile(new URL(`../public/music/${file}`, import.meta.url), wav);
}
