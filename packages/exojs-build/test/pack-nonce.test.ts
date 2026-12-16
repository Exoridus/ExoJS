// @vitest-environment node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { FileNonceSequence } from '../src/FileNonceSequence';

const run = promisify(execFile);
const material = Uint8Array.from({ length: 32 }, (_value, index) => index + 1);
const fingerprint = createHash('sha256').update(material).digest('hex');
const nonceNumber = (nonce: Uint8Array): bigint => BigInt(`0x${Buffer.from(nonce).toString('hex')}`);

let work: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'exopack-nonce-'));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

test('a simulated unsupported host fails before nonce-ledger mutation', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;

  try {
    // Exercise the real early guard; this does not qualify Windows durability.
    Object.defineProperty(process, 'platform', { value: 'win32' });
    expect(() => new FileNonceSequence(work, material)).toThrow(/Linux filesystem durability/);
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }

  expect(Object.getOwnPropertyDescriptor(process, 'platform')).toEqual(descriptor);
  expect(await readdir(work)).toEqual([]);
});

describe.skipIf(process.platform !== 'linux')('durable ExoPack nonce allocation', () => {
  test('requires explicit initialization and never reinitializes existing state', async () => {
    const sequence = new FileNonceSequence(work, material);

    await expect(sequence.next()).rejects.toThrow();
    await sequence.initialize();
    await expect(sequence.initialize()).rejects.toThrow();
    expect(nonceNumber(await sequence.next())).toBe(0n);
    expect(nonceNumber(await sequence.next())).toBe(1n);
  });

  test('persists reservations before exposure and burns interrupted reservations', async () => {
    const first = new FileNonceSequence(work, material);

    await first.initialize();

    const used = nonceNumber(await first.next());
    const persisted = JSON.parse(await readFile(join(work, `${fingerprint}.nonce`), 'utf8')) as { next: string };
    const next = new FileNonceSequence(work, material);

    expect(BigInt(persisted.next)).toBeGreaterThan(used);
    expect(nonceNumber(await next.next())).toBe(BigInt(persisted.next));
  });

  test('concurrent instances sharing an actual key never allocate the same nonce', async () => {
    await new FileNonceSequence(work, material).initialize();

    const writers = Array.from({ length: 8 }, () => new FileNonceSequence(work, material));
    const results = await Promise.all(
      writers.flatMap(writer => Array.from({ length: 40 }, async () => Buffer.from(await writer.next()).toString('hex'))),
    );

    expect(new Set(results).size).toBe(320);
    expect((await readdir(work)).some(name => name.endsWith('.lock') || name.endsWith('.tmp'))).toBe(false);
  });

  test('separate processes coordinate through the shared ledger', async () => {
    await new FileNonceSequence(work, material).initialize();

    const moduleUrl = new URL('../src/FileNonceSequence.ts', import.meta.url).href;
    const source = `import { FileNonceSequence } from ${JSON.stringify(moduleUrl)};
const sequence = new FileNonceSequence(process.argv[1], Uint8Array.from({ length: 32 }, (_, index) => index + 1));
const values = [];
for (let index = 0; index < 40; index++) values.push(Buffer.from(await sequence.next()).toString('hex'));
process.stdout.write(JSON.stringify(values));`;
    const results = await Promise.all(
      Array.from({ length: 3 }, async () => {
        const result = await run(process.execPath, ['--input-type=module', '-e', source, work]);

        return JSON.parse(result.stdout) as string[];
      }),
    );

    expect(new Set(results.flat()).size).toBe(120);
  });

  test('only one concurrent initialization succeeds', async () => {
    const outcomes = await Promise.allSettled(Array.from({ length: 4 }, async () => new FileNonceSequence(work, material).initialize()));

    expect(outcomes.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(nonceNumber(await new FileNonceSequence(work, material).next())).toBe(0n);
  });

  test.each(['missing', 'invalid-json', 'wrong-key', 'fractional', 'oversized'])(
    'fails closed on %s state without resetting it',
    async failure => {
      const sequence = new FileNonceSequence(work, material);
      const statePath = join(work, `${fingerprint}.nonce`);

      await sequence.initialize();

      if (failure === 'missing') {
        await unlink(statePath);
      } else {
        const data =
          failure === 'invalid-json'
            ? '{broken'
            : failure === 'oversized'
              ? 'x'.repeat(513)
              : JSON.stringify({
                  version: 1,
                  keyFingerprint: failure === 'wrong-key' ? '0'.repeat(64) : fingerprint,
                  next: failure === 'fractional' ? '1.5' : '0',
                });

        await writeFile(statePath, data);
      }

      await expect(new FileNonceSequence(work, material).next()).rejects.toThrow();
      await expect(new FileNonceSequence(work, material).initialize()).rejects.toThrow();
    },
  );

  test('rejects a symlink substituted for nonce state', async () => {
    const statePath = join(work, `${fingerprint}.nonce`);
    const target = join(work, 'other-state');

    await new FileNonceSequence(work, material).initialize();
    await writeFile(target, await readFile(statePath));
    await unlink(statePath);
    await symlink(target, statePath);

    await expect(new FileNonceSequence(work, material).next()).rejects.toThrow();
  });

  test('never wraps the 96-bit counter', async () => {
    const maximum = 1n << 96n;

    await new FileNonceSequence(work, material).initialize();
    await writeFile(
      join(work, `${fingerprint}.nonce`),
      JSON.stringify({ version: 1, keyFingerprint: fingerprint, next: (maximum - 1n).toString() }),
    );

    const sequence = new FileNonceSequence(work, material);

    expect(nonceNumber(await sequence.next())).toBe(maximum - 1n);
    await expect(sequence.next()).rejects.toThrow(/exhausted/);
  });

  test('rejects a non-AES-256 key before touching the filesystem', () => {
    expect(() => new FileNonceSequence(work, new Uint8Array(16))).toThrow(/32-byte/);
  });

  test('reports unsupported host durability before creating any state', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;

    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      expect(() => new FileNonceSequence(work, material)).toThrow(/Linux filesystem durability/);
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }

    expect(await readdir(work)).toEqual([]);
  });
});
