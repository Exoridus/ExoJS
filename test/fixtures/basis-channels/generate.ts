import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ktx = process.argv[2] ?? 'ktx';
const fixtures = [
  ['r', 'R8_UNORM', 'linear', [49], [174]],
  ['rg', 'R8G8_UNORM', 'linear', [51, 194], [174, 85]],
  ['rgb-data', 'R8G8B8_UNORM', 'linear', [126, 181, 235], [191, 142, 223]],
  ['rgb-color', 'R8G8B8_SRGB', 'srgb', [125, 69, 219], [47, 158, 103]],
  ['rgba', 'R8G8B8A8_SRGB', 'srgb', [100, 195, 68, 124], [201, 74, 182, 203]],
] as const;
const temp = mkdtempSync(join(tmpdir(), 'exojs-ktx-channels-'));
const raw = join(temp, 'pixels.raw');

try {
  for (const [name, format, transfer, left, right] of fixtures) {
    const bytes = Buffer.from(Array.from({ length: 32 }, (_, index) => (index % 8 < 4 ? left : right)).flat());
    writeFileSync(raw, bytes);

    for (const mode of ['etc1s', 'uastc']) {
      const output = fileURLToPath(new URL(`${mode}-${name}.ktx2`, import.meta.url));
      const encode = mode === 'etc1s' ? 'basis-lz' : 'uastc';
      const primaries = transfer === 'linear' ? 'none' : 'bt709';
      const supercompression = mode === 'uastc' && name === 'rg' ? ['--zstd', '9'] : [];
      execFileSync(
        ktx,
        [
          'create',
          '--raw',
          '--width',
          '8',
          '--height',
          '4',
          '--format',
          format,
          '--assign-tf',
          transfer,
          '--assign-primaries',
          primaries,
          '--encode',
          encode,
          ...supercompression,
          raw,
          output,
        ],
        { stdio: 'inherit' },
      );

      if (mode === 'uastc' && name === 'rg') {
        // KTX 4.4.2 promotes R8G8 input to the RGB DFD. The block already stores R and G in
        // their ordinary positions. Tag their logical occupation without changing compressed bytes.
        const container = readFileSync(output);
        const channelType = container.readUInt32LE(48) + 31;

        if (container[channelType] !== 0) {
          throw new Error('Expected the encoder to tag its R8G8 input as UASTC_RGB.');
        }

        container[channelType] = 6;
        writeFileSync(output, container);
      }

      execFileSync(ktx, ['validate', '--gltf-basisu', output], { stdio: 'inherit' });
      console.log(`${mode}-${name}: Khronos glTF validator passed`);
    }
  }
} finally {
  unlinkSync(raw);
  rmdirSync(temp);
}
