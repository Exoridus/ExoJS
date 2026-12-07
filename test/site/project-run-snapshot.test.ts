// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { type ProjectRunSnapshot, sameProjectRunSnapshot } from '../../site/src/lib/project-run-snapshot';

const project = (): ProjectRunSnapshot => ({
  entryPath: 'src/main.ts',
  files: {
    'src/main.ts': { kind: 'text', content: 'export const count = 1;' },
    'public/image.png': { kind: 'asset', blob: new Blob(['image'], { type: 'image/png' }) },
  },
});

describe('Playground run snapshots', () => {
  it('keeps a run valid when persistence clones unchanged source files and asset Blobs', async () => {
    const beforeSave = project();
    const saved = structuredClone(beforeSave);
    expect(saved.files).not.toBe(beforeSave.files);
    expect(saved.files['public/image.png']).not.toBe(beforeSave.files['public/image.png']);
    await expect(sameProjectRunSnapshot(beforeSave, saved)).resolves.toBe(true);
  });

  it('invalidates a run for changed text, entrypoints, and added or removed paths', async () => {
    const snapshot = project();
    await expect(
      sameProjectRunSnapshot(snapshot, {
        ...snapshot,
        files: { ...snapshot.files, 'src/main.ts': { kind: 'text', content: 'export const count = 2;' } },
      }),
    ).resolves.toBe(false);
    await expect(sameProjectRunSnapshot(snapshot, { ...snapshot, entryPath: 'other.ts' })).resolves.toBe(false);
    await expect(
      sameProjectRunSnapshot(snapshot, { ...snapshot, files: { ...snapshot.files, 'new.ts': { kind: 'text', content: '' } } }),
    ).resolves.toBe(false);
    await expect(sameProjectRunSnapshot(snapshot, { ...snapshot, files: { 'src/main.ts': snapshot.files['src/main.ts'] } })).resolves.toBe(
      false,
    );
  });

  it('invalidates changed asset bytes even when size and media type match', async () => {
    const snapshot = project();
    await expect(
      sameProjectRunSnapshot(snapshot, {
        ...snapshot,
        files: { ...snapshot.files, 'public/image.png': { kind: 'asset', blob: new Blob(['other'], { type: 'image/png' }) } },
      }),
    ).resolves.toBe(false);
  });

  it('includes asset media types and text-versus-asset changes in the run identity', async () => {
    const snapshot = project();
    await expect(
      sameProjectRunSnapshot(snapshot, {
        ...snapshot,
        files: { ...snapshot.files, 'public/image.png': { kind: 'asset', blob: new Blob(['image'], { type: 'text/plain' }) } },
      }),
    ).resolves.toBe(false);
    await expect(
      sameProjectRunSnapshot(snapshot, {
        ...snapshot,
        files: { ...snapshot.files, 'public/image.png': { kind: 'text', content: 'image' } },
      }),
    ).resolves.toBe(false);
  });
});
