import { createHash } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { astcSolutions48 } from '#assets/factories/basis/native/etc1s/etc1sAstcTables';
import { bc7Solutions } from '#assets/factories/basis/native/etc1s/etc1sBc7Tables';
import { bc1Solutions5, bc1Solutions6 } from '#assets/factories/basis/native/etc1s/etc1sBcTables';

// SHA-256 of the little-endian packed entries (low | high << 8 | error << 16) of
// the pinned upstream tables, as previously embedded verbatim.
const upstreamDigests = {
  bc1Solutions5: '8410e5079fdb8a9ab2f4cd4904c4cb2ed075cf6a05912d864693fa9842b5d0ab',
  bc1Solutions6: 'e3c7063acc6e48c8299924593c5153c01348a9222c042a88e14ae3d06c9cbd13',
  bc7Solutions: '1198aef30a5328cfbd1a520afc64abb99a5a6b94e5d19bd187735b5f543fbdc5',
  astcSolutions48: '0a5f9a64428f6cbc04ddc8d4a102a1167dd7b9f5b6d9e4538d087566746bdd0b',
};

const digest = (table: Uint32Array): string => {
  const bytes = new Uint8Array(table.length * 4);
  const view = new DataView(bytes.buffer);
  table.forEach((entry, index) => view.setUint32(index * 4, entry, true));

  return createHash('sha256').update(bytes).digest('hex');
};

describe('native ETC1S solution tables rebuilt from endpoint pairs', () => {
  test.each([
    ['bc1Solutions5', bc1Solutions5],
    ['bc1Solutions6', bc1Solutions6],
    ['bc7Solutions', bc7Solutions],
    ['astcSolutions48', astcSolutions48],
  ] as const)('%s reproduces every upstream entry and is built once', (name, table) => {
    const first = table();
    expect(first).toHaveLength(15360);
    expect(digest(first)).toBe(upstreamDigests[name]);
    expect(table()).toBe(first);
  });
});
