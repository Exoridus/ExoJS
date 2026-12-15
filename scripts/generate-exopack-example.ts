/** Rebuild the native Playground fixture: node --import tsx scripts/generate-exopack-example.ts [--check]. */
import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeAssetPack } from '../packages/exojs-build/src/assetPack.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const check = process.argv.includes('--check');
const encoder = new TextEncoder();
const json = (value: unknown): Uint8Array => encoder.encode(JSON.stringify(value));

const region = (seed: number, title: string, palette: readonly number[]) => {
  const width = 64;
  const height = 32;
  const cells = Array.from({ length: width * height }, (_, i) => {
    const x = i % width;
    const y = Math.floor(i / width);
    const ridge = ((x * 13 + y * 7 + seed * 11) % 19) - 9;
    const distance = (x - 30 - seed) ** 2 + (y - 16) ** 2 * 4;

    return distance > 790 + ridge * 5
      ? 0
      : distance > 650 + ridge * 5
        ? 1
        : distance > 410 + ridge * 4
          ? 2
          : distance > 160 + ridge * 3
            ? 3
            : 4;
  });

  return { title, width, height, palette, cells, shared: '../shared/beacon.json' };
};

const terrain = Uint8Array.from({ length: 16 * 4096 }, (_, index) => {
  const page = Math.floor(index / 4096);
  const phase = ((index % 4096) * (page + 3) + page * 29) % 256;
  const ridge = phase < 128 ? phase : 255 - phase;

  return 42 + ridge + ((index * 17 + page * 11) % 47);
});
const bytes = await encodeAssetPack(
  [
    {
      key: 'regions/amber.json',
      type: 'json',
      format: 'json',
      dependencies: ['shared/beacon.json'],
      bytes: json(region(1, 'Amber Archipelago', [0x102730, 0x35646a, 0xceaa61, 0x7d995a, 0x405e4e])),
    },
    {
      key: 'regions/azure.json',
      type: 'json',
      format: 'json',
      dependencies: ['shared/beacon.json'],
      bytes: json(region(5, 'Azure Highlands', [0x102638, 0x2d687e, 0x83baba, 0x4a879c, 0xb9cdd5])),
    },
    {
      key: 'shared/beacon.json',
      type: 'json',
      format: 'json',
      bytes: json({ label: 'SHARED RELAY', color: 0x6ce1ca, radius: 34, satellites: 5 }),
    },
    { key: 'stream/terrain.bin', type: 'binary', format: 'bin', bytes: terrain },
    {
      key: 'unused/reserved.bin',
      type: 'binary',
      format: 'bin',
      bytes: Uint8Array.from({ length: 8192 }, (_, index) => (index * 29 + Math.floor(index / 255)) % 256),
    },
  ],
  { blockSize: 4096, alignment: 16, compression: 'none', domain: 'exojs-playground' },
);
const hash = createHash('sha256').update(bytes).digest('hex');
const path = `packs/content.${hash}.exopack`;
const destination = resolve(root, 'examples/assets', path);
const catalogPath = resolve(root, 'packages/exojs-demo-assets/catalog.json');
const catalogText = await readFile(catalogPath, 'utf8');
const catalog = JSON.parse(catalogText) as {
  entries: Array<{ key: string; path: string; type: string; category: string; provenance: string }>;
};
const existing = catalog.entries.find(entry => entry.key === 'exopackContent');
const entry = { key: 'exopackContent', type: 'binary', path, category: 'technical', provenance: 'exojs' };
const matchesEntry = existing !== undefined && Object.entries(entry).every(([key, value]) => existing[key as keyof typeof entry] === value);
const entryText = JSON.stringify(entry, null, 2)
  .split('\n')
  .map(line => `    ${line}`)
  .join('\n');
const nextCatalog =
  existing === undefined
    ? catalogText.replace('  "entries": [\n', `  "entries": [\n${entryText},\n`)
    : catalogText.replace(/ {4}\{\n {6}"key": "exopackContent",[\s\S]*?\n {4}\}/, entryText);

if (!matchesEntry && nextCatalog === catalogText) {
  throw new Error('Cannot locate the authored exopackContent catalog entry. Restore its canonical formatting before regeneration.');
}

const oldPath = existing?.path;
let obsolete: string | undefined;

if (
  !check &&
  oldPath !== undefined &&
  oldPath !== path &&
  /^packs\/content\.[a-f\d]{64}\.exopack$/u.test(oldPath) &&
  !catalog.entries.some(item => item.key !== entry.key && item.path === oldPath)
) {
  const oldFile = resolve(root, 'examples/assets', oldPath);
  const oldBytes = await readFile(oldFile);

  if (`packs/content.${createHash('sha256').update(oldBytes).digest('hex')}.exopack` !== oldPath) {
    throw new Error('The previous example fixture was modified outside its source recipe; preserve or restore it before regeneration.');
  }

  obsolete = oldFile;
}

let previous: Uint8Array | undefined;

try {
  previous = await readFile(destination);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
    throw error;
  }
}

const equal = previous !== undefined && previous.length === bytes.length && previous.every((byte, index) => byte === bytes[index]);

if (check) {
  if (!equal || !matchesEntry || nextCatalog !== catalogText) {
    throw new Error(
      'Native ExoPack example is stale. Run node --import tsx scripts/generate-exopack-example.ts and pnpm --filter @codexo/exojs-demo-assets generate.',
    );
  }
} else {
  await mkdir(dirname(destination), { recursive: true });

  if (!equal) {
    await writeFile(destination, bytes);
  }

  if (nextCatalog !== catalogText) {
    await writeFile(catalogPath, nextCatalog);
  }

  if (obsolete !== undefined) {
    await unlink(obsolete);
  }
}

console.log(`${check ? 'Verified' : 'Generated'} ${path} (${bytes.length} bytes)`);
