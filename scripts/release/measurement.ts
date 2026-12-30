import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { fingerprintProductionExecutable } from '../../packages/exojs-bench/src/shared/execution.ts';
import { readBenchmarkSession, validateUnifiedEvidence } from '../../packages/exojs-bench/src/unified/evidence.ts';
import { RELEASE_SCENARIOS } from '../../packages/exojs-bench/src/unified/plan.ts';
import { RELEASE_BENCHMARK_RESULT, renderReleaseBenchmark } from '../../packages/exojs-bench/src/unified/release-result.ts';
import { useProduction } from '../ci/trust.ts';
import { extractReleaseArchive } from './archive.ts';
import { benchmarkAssetNames, benchmarkEvidenceDraftTag, checkMeasuredRuntime } from './benchmark-evidence.ts';
import { resolveInvocation } from './command-runner.ts';

const digest = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');
const repository = 'Exoridus/ExoJS';

/** Never clobber an existing draft asset or upload the whole working directory. */
export const stageMeasurement = (root: string, file: string, version: string, revision: string): void => {
  const tag = benchmarkEvidenceDraftTag(version);
  const names = benchmarkAssetNames(version);
  const gh = (...args: string[]): string => execFileSync('gh', args, { encoding: 'utf8' }).trim();
  const temp = mkdtempSync(join(tmpdir(), 'exo-measurement-'));

  try {
    const source = join(temp, 'source');
    const archive = join(temp, names.archive);
    const sidecar = join(temp, names.checksum);
    mkdirSync(source);
    copyFileSync(file, join(source, 'benchmark.json'));

    for (const { evidence } of readBenchmarkSession(file).attempts) {
      if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(evidence.path) || evidence.path.split('/').some(part => part === '.' || part === '..')) {
        throw new Error('Unsafe evidence directory.');
      }

      const paths = ['attempt.json', 'result.json'];

      if (evidence.loadSha256) {
        paths.push('load.jsonl');
      }

      if (evidence.logSha256) {
        paths.push('command.log');
      }

      if (evidence.commandSha256) {
        paths.push('command.json');
      }

      const directory = join(source, evidence.path);
      mkdirSync(directory, { recursive: true });

      for (const name of paths) {
        copyFileSync(join(dirname(file), evidence.path, name), join(directory, name));
      }
    }

    execFileSync('tar', ['-czf', archive, '-C', source, '.']);
    const extracted = join(temp, 'check');
    extractReleaseArchive(archive, extracted);
    const document = join(extracted, 'benchmark.json');
    const session = readBenchmarkSession(document);
    const result = renderReleaseBenchmark(session, digest(document));
    checkMeasuredRuntime(root, version, revision, JSON.parse(result));
    writeFileSync(sidecar, `${digest(archive)}  ${names.archive}\n`);

    const query = [
      'api',
      '--paginate',
      `repos/${repository}/releases?per_page=100`,
      '--jq',
      `.[] | select(.tag_name == "${tag}") | .draft`,
    ];

    if (!gh(...query)) {
      gh(
        'release',
        'create',
        tag,
        '--repo',
        repository,
        '--draft',
        '--target',
        revision,
        '--title',
        `PRIVATE - benchmark evidence for v${version}`,
        '--notes',
        'Private raw measurement receipts. Never publish this draft.',
      );
    }

    if (gh(...query) !== 'true') {
      throw new Error('Expected exactly one separate unpublished evidence draft.');
    }

    const assets = gh(
      'api',
      '--paginate',
      `repos/${repository}/releases?per_page=100`,
      '--jq',
      `.[] | select(.tag_name == "${tag}" and .draft) | .assets`,
    );
    const existing = JSON.parse(assets) as Array<{ id: number; name: string; digest: string; state: string; size: number }>;

    for (const asset of existing) {
      if (
        [names.archive, names.checksum].includes(asset.name) &&
        asset.state === 'starter' &&
        asset.size === 0 &&
        !asset.digest &&
        Number.isSafeInteger(asset.id)
      ) {
        gh('api', '--method', 'DELETE', `repos/${repository}/releases/assets/${asset.id}`);
      }
    }

    const previous = existing.find(item => item.name === names.archive && item.state !== 'starter');

    if (previous) {
      // tar timestamps may differ. Compare the verified receipts on retry.
      const saved = join(temp, 'saved');
      gh('release', 'download', tag, '--repo', repository, '--pattern', names.archive, '--dir', saved);
      const old = join(saved, names.archive);

      if (previous.digest !== `sha256:${digest(old)}`) {
        throw new Error('Draft archive digest changed.');
      }

      const unpacked = join(temp, 'previous');
      extractReleaseArchive(old, unpacked);
      const receipt = join(unpacked, 'benchmark.json');

      if (renderReleaseBenchmark(readBenchmarkSession(receipt), digest(receipt)) !== result) {
        throw new Error('Different draft evidence.');
      }

      writeFileSync(sidecar, `${digest(old)}  ${names.archive}\n`);
    }

    const checksum = existing.find(item => item.name === names.checksum && item.state !== 'starter');

    if (checksum && checksum.digest !== `sha256:${digest(sidecar)}`) {
      throw new Error('Conflicting draft checksum.');
    }

    for (const path of [...(previous ? [] : [archive]), ...(checksum ? [] : [sidecar])]) {
      if (gh(...query) !== 'true') {
        throw new Error('Evidence draft unexpectedly changed visibility. Stop before uploading.');
      }

      gh('release', 'upload', tag, path, '--repo', repository);
    }

    writeFileSync(join(root, RELEASE_BENCHMARK_RESULT), result);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};

/** Explicit acquisition only. A compatible interrupted session stays on the measurement host. */
export const measure = (root: string, version: string, revision: string, acquire: boolean, stage: boolean): void => {
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Expected a stable version.');
  }

  useProduction('measure', repository);
  const output = resolve(root, '.release', 'measurements', revision, fingerprintProductionExecutable(root));
  const file = join(output, 'benchmark.json');

  if (existsSync(file) && validateUnifiedEvidence(readBenchmarkSession(file)).status === 'qualified') {
    // Even a no-op --complete rewrites updatedAt and invalidates the immutable draft.
    if (stage) {
      stageMeasurement(root, file, version, revision);
    } else {
      console.log('The saved benchmark is already qualified.');
    }

    return;
  }

  if (stage && !acquire) {
    throw new Error('No qualified measurement to stage. Acquisition requires --acquire.');
  }

  const args = existsSync(file)
    ? [`--complete=${file}`]
    : ['--monitor', '--runs=3', `--scenario=${RELEASE_SCENARIOS.join(',')}`, `--out=${output}`];

  if (!acquire) {
    args.push('--dry-run');
  }

  const command = resolveInvocation('pnpm', ['bench', ...args]);
  execFileSync(command.executable, command.argv, { stdio: 'inherit' });

  if (stage && acquire) {
    stageMeasurement(root, file, version, revision);
  }
};
