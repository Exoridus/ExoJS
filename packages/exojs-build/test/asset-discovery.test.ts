// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, test } from 'vitest';

import { resolveAssetConfig } from '../src/assetConfig';
import { discoverAssets } from '../src/assetDiscovery';

test('nested extensionless payloads use a safe binary representation format', () => {
  const project = mkdtempSync(join(tmpdir(), 'exopack-discovery-'));

  try {
    for (const key of ['data/LICENSE', 'data.v1/README', 'data/module.WASM', 'textures/tile.JXL']) {
      const file = join(project, 'assets', key);

      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'generic payload');
    }

    const discovery = discoverAssets(resolveAssetConfig({ assets: { root: 'assets' } }, project));

    expect(discovery.assets.map(asset => [asset.key, asset.format])).toEqual([
      ['data.v1/README', 'bin'],
      ['data/LICENSE', 'bin'],
      ['data/module.WASM', 'wasm'],
      ['textures/tile.JXL', 'jxl'],
    ]);
    expect(discovery.assets.find(asset => asset.key === 'textures/tile.JXL')?.type).toBe('texture');
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
