import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { extractReleaseArchive, MAX_RELEASE_ARCHIVE_BYTES } from '../../scripts/release/archive';
import {
  benchmarkAssetNames,
  downloadApprovedBenchmarkEvidence,
  qualifyPublicationBenchmark,
} from '../../scripts/release/benchmark-evidence';
import { createRecordingRunner, fail, ok } from '../../scripts/release/command-runner';
import { LOCKSTEP_PACKAGES } from '../../scripts/release/lockstep-packages';
import { PUBLISH_ORDER, type ReleaseManifest, sha256File } from '../../scripts/release/manifest';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'exo-benchmark-assets-test-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const entry = (name: string, contents = '', type = '0'): Buffer => {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write('0000644\0', 100);
  header.write('0000000\0', 108);
  header.write('0000000\0', 116);
  const data = Buffer.from(contents);
  header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124);
  header.write('00000000000\0', 136);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write('ustar\0', 257);
  header.write('00', 263);
  const sum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);

  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
};

const archive = (...entries: Buffer[]): Buffer => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

const writeArchive = (contents: Buffer): string => {
  const path = join(dir, 'input.tar.gz');
  writeFileSync(path, contents);

  return path;
};

describe('bounded release evidence extraction', () => {
  it('extracts regular files and directories without carrying archive permissions', () => {
    const source = writeArchive(
      archive(entry('./', '', '5'), entry('./raw/', '', '5'), entry('./benchmark.json', '{}'), entry('./raw/cell.json', 'samples')),
    );
    const output = join(dir, 'output');
    extractReleaseArchive(source, output);
    expect(readFileSync(join(output, 'raw/cell.json'), 'utf8')).toBe('samples');
  });

  it.each(['../outside', '/absolute', 'C:/drive', 'raw/../../outside', 'raw\\outside', '.. /outside', 'raw/../outside'])(
    'rejects unsafe path %s and removes partial extraction',
    name => {
      const source = writeArchive(archive(entry('first.json', '{}'), entry(name, 'unsafe')));
      const output = join(dir, 'output');
      expect(() => extractReleaseArchive(source, output)).toThrow('Unsafe archive path');
      expect(existsSync(output)).toBe(false);
    },
  );

  it.each(['1', '2', '3', '4', '6', 'S'])('rejects archive links, devices and sparse entry type %s', type => {
    const source = writeArchive(archive(entry('unsafe', '', type)));
    const output = join(dir, 'output');
    expect(() => extractReleaseArchive(source, output)).toThrow('only regular files and directories');
    expect(existsSync(output)).toBe(false);
  });

  it('rejects duplicate paths after normalizing relative prefixes', () => {
    expect(() => extractReleaseArchive(writeArchive(archive(entry('./same', 'a'), entry('same', 'b'))), join(dir, 'output'))).toThrow(
      'duplicated',
    );
  });

  it('validates paths supplied by GNU long-name and PAX headers', () => {
    const pax = '19 path=../outside\n';

    for (const metadata of [entry('long', '../outside\0', 'L'), entry('extended', pax, 'x')]) {
      expect(() => extractReleaseArchive(writeArchive(archive(metadata, entry('safe', 'bad'))), join(dir, 'output'))).toThrow();
      expect(existsSync(join(dir, 'output'))).toBe(false);
    }
  });

  it('rejects checksum corruption and a truncated tar before leaving partial files', () => {
    const broken = entry('benchmark.json', '{}');
    broken[0] = 90;
    expect(() => extractReleaseArchive(writeArchive(archive(broken)), join(dir, 'output'))).toThrow('checksum');
    expect(() => extractReleaseArchive(writeArchive(gzipSync(entry('benchmark.json', '{}'))), join(dir, 'output'))).toThrow('terminator');
    expect(existsSync(join(dir, 'output'))).toBe(false);
  });

  it('bounds compressed input before reading or creating an extraction directory', () => {
    const path = writeArchive(Buffer.alloc(1));
    truncateSync(path, MAX_RELEASE_ARCHIVE_BYTES + 1);
    expect(() => extractReleaseArchive(path, join(dir, 'output'))).toThrow('256 MiB');
    expect(existsSync(join(dir, 'output'))).toBe(false);
  });
});

describe('approved draft-release evidence assets', () => {
  const names = benchmarkAssetNames('0.22.0');

  it('downloads only the fixed assets, verifies their digest and provides explicit cleanup', () => {
    const payload = archive(entry('benchmark.json', '{}'));
    const runner = createRecordingRunner(invocation => {
      if (invocation.args[1] === 'view') {
        return ok('42|true');
      }

      const output = invocation.args.at(-1)!;
      writeFileSync(join(output, names.archive), payload);
      writeFileSync(join(output, names.checksum), `${createHash('sha256').update(payload).digest('hex')}  ${names.archive}\n`);

      return ok();
    });
    const result = downloadApprovedBenchmarkEvidence(runner, dir, '0.22.0');
    expect(readFileSync(result.path, 'utf8')).toBe('{}');
    expect(runner.invocations[0]?.args).toEqual([
      'release',
      'view',
      'benchmark-evidence-v0.22.0',
      '--json',
      'databaseId,isDraft',
      '--jq',
      '[.databaseId, .isDraft] | join("|")',
    ]);
    expect(runner.invocations[1]?.args.slice(0, 7)).toEqual([
      'release',
      'download',
      'benchmark-evidence-v0.22.0',
      '--pattern',
      names.archive,
      '--pattern',
      names.checksum,
    ]);
    result.cleanup();
    expect(existsSync(dirname(result.path))).toBe(false);
  });

  it('refuses to download from an evidence draft that is no longer private', () => {
    const runner = createRecordingRunner(() => ok('42|false'));
    expect(() => downloadApprovedBenchmarkEvidence(runner, dir, '0.22.0')).toThrow('separate unpublished draft');
    expect(runner.invocations).toHaveLength(1);
  });

  it('rejects a replaced private draft after download and removes the receipts', () => {
    let identity = '42|true';
    let downloadDir = '';
    const runner = createRecordingRunner(invocation => {
      if (invocation.args[1] === 'view') {
        return ok(identity);
      }

      downloadDir = invocation.args.at(-1)!;
      const payload = archive(entry('benchmark.json', '{}'));
      writeFileSync(join(downloadDir, names.archive), payload);
      writeFileSync(join(downloadDir, names.checksum), `${createHash('sha256').update(payload).digest('hex')}  ${names.archive}\n`);
      identity = '43|true';

      return ok();
    });
    expect(() => downloadApprovedBenchmarkEvidence(runner, dir, '0.22.0')).toThrow('same separate unpublished draft');
    expect(existsSync(downloadDir)).toBe(false);
  });

  it('cleans up partial downloads while preserving the actionable original error', () => {
    let downloadDir = '';
    const runner = createRecordingRunner(invocation => {
      if (invocation.args[1] === 'view') {
        return ok('42|true');
      }

      downloadDir = invocation.args.at(-1)!;
      writeFileSync(join(downloadDir, names.archive), 'partial download');

      return fail('HTTP 503 registry transport unavailable');
    });
    expect(() => downloadApprovedBenchmarkEvidence(runner, dir, '0.22.0')).toThrow('HTTP 503');
    expect(existsSync(downloadDir)).toBe(false);
  });

  it('refuses mismatched approval sidecars before extracting anything', () => {
    let downloadDir = '';
    const runner = createRecordingRunner(invocation => {
      if (invocation.args[1] === 'view') {
        return ok('42|true');
      }

      downloadDir = invocation.args.at(-1)!;
      writeFileSync(join(downloadDir, names.archive), archive(entry('benchmark.json', '{}')));
      writeFileSync(join(downloadDir, names.checksum), `${'0'.repeat(64)}  ${names.archive}\n`);

      return ok();
    });
    expect(() => downloadApprovedBenchmarkEvidence(runner, dir, '0.22.0')).toThrow('do not match');
    expect(existsSync(downloadDir)).toBe(false);
  });
});

describe('prepared publication identity', () => {
  const fixture = () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '--quiet');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.22.0' }));
    git('add', 'package.json');
    git('-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit', '--quiet', '--no-verify', '-m', 'fixture');
    const revision = git('rev-parse', 'HEAD');
    const tree = git('rev-parse', 'HEAD^{tree}');
    const manifest: ReleaseManifest = {
      version: '0.22.0',
      revision,
      shortRevision: revision.slice(0, 7),
      tag: 'v0.22.0',
      generatedAt: '2026-12-08T00:00:00.000Z',
      publishOrder: [...PUBLISH_ORDER],
      packages: LOCKSTEP_PACKAGES.map(pkg => {
        const file = `${pkg.name.replace('@', '').replace('/', '-')}-0.22.0.tgz`;
        writeFileSync(join(dir, file), archive(entry('package/dist/esm/index.js', 'export {};')));

        return { name: pkg.name, version: '0.22.0', file, ...sha256File(join(dir, file)) };
      }),
    };
    const receipt = {
      engineVersion: '0.22.0',
      execution: { source: { commit: revision }, runtime: { revision, tree, fingerprintSha256: 'f'.repeat(64) } },
    };
    const path = join(dir, 'benchmark.json');
    writeFileSync(path, JSON.stringify(receipt));
    // This injected validator tests the release integration contract. It is not physical hardware evidence.
    const validator = {
      readBenchmarkSession: () => receipt,
      validateUnifiedEvidence: () => ({ status: 'qualified' as const, blockers: [] as string[], missingCellIds: [] as string[] }),
    };

    const results = join(dir, 'packages/exojs-bench/results');
    mkdirSync(results, { recursive: true });
    const resultPath = join(results, 'release.json');
    writeFileSync(resultPath, '{}');
    git('add', resultPath);
    git('-c', 'user.name=t', '-c', 'user.email=t@invalid', 'commit', '--quiet', '-m', 'benchmark update');
    const releaseRevision = git('rev-parse', 'HEAD');
    manifest.revision = releaseRevision;
    manifest.shortRevision = releaseRevision.slice(0, 7);

    return { revision, git, manifest, resultPath, validator, options: { rootDir: dir, stagingDir: dir, manifest, path } };
  };

  it('qualifies the measured artifact across a result-only commit without publishing a tag', async () => {
    const { options, validator, revision, git } = fixture();
    const result = await qualifyPublicationBenchmark(
      options,
      validator,
      root => {
        expect(readFileSync(join(root, 'dist/esm/index.js'), 'utf8')).toBe('export {};');

        return 'f'.repeat(64);
      },
      () => '{}',
    );
    expect(git('tag')).toBe('');
    expect(result).toMatchObject({
      status: 'qualified',
      releaseRevision: options.manifest.revision,
      evidence: { runtimeRevision: revision },
    });
    expect(result.manifestSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('rejects different executable bytes and a modified canonical result', async () => {
    const { options, validator, resultPath } = fixture();
    writeFileSync(resultPath, '{"altered":true}');
    const result = await qualifyPublicationBenchmark(
      options,
      validator,
      () => 'b'.repeat(64),
      () => '{}',
    );
    expect(result.status).toBe('blocked');
    expect(result.blockers.join(' ')).toContain('prepared Core tarball do not match');
    expect(result.blockers.join(' ')).toContain('committed benchmark results differ');
  });
});
