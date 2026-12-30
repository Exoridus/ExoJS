import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  comparePackageSurfaces,
  extractPackageDeclarations,
  readPackageSurface,
  recordClockMigration,
  recordExoARetirement,
  recordShaderMigration,
} from './ci/package-surface.ts';
import { createExecRunner } from './release/command-runner.ts';
import { LOCKSTEP_PACKAGES } from './release/lockstep-packages.ts';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);

for (let index = 0; index < args.length; index += 2) {
  if (
    !['--baseline', '--candidate', '--baseline-ref', '--output'].includes(args[index]) ||
    !args[index + 1] ||
    args[index + 1].startsWith('--')
  ) {
    throw new Error(
      'Usage: node --import tsx scripts/verify-package-surface.ts [--baseline-ref vX.Y.Z | --baseline DIR --candidate DIR] [--output FILE]',
    );
  }
}

const option = (name: string): string | undefined => {
  const index = args.indexOf(name);

  return index < 0 ? undefined : args[index + 1];
};

const output = resolve(option('--output') ?? join(root, '.workspace/reports/package-surface.json'));
const git = (...argv: string[]): string => execFileSync('git', argv, { cwd: root, encoding: 'utf8' }).trim();
const runner = createExecRunner({ logDirectory: join(root, '.workspace/logs') });
const reports: Array<{
  package: string;
  baselineVersion: string;
  baselineFingerprint: string;
  candidateFingerprint: string;
  tarballIntegrity?: string;
  tarballSha256?: string;
  findings: ReturnType<typeof comparePackageSurfaces>;
}> = [];

const compare = (baseline: string, candidate: string, evidence: { tarballIntegrity?: string; tarballSha256?: string } = {}): void => {
  const previous = readPackageSurface(baseline, candidate);
  const current = readPackageSurface(candidate);
  const findings = comparePackageSurfaces(previous, current, evidence.tarballSha256);
  recordClockMigration(evidence.tarballSha256, findings);
  recordShaderMigration(evidence.tarballSha256, current, findings);
  recordExoARetirement(evidence.tarballSha256, current, findings);
  reports.push({
    package: current.name,
    baselineVersion: previous.version,
    baselineFingerprint: previous.fingerprint,
    candidateFingerprint: current.fingerprint,
    ...evidence,
    findings,
  });
};

mkdirSync(join(root, '.workspace'), { recursive: true });
const workspace = mkdtempSync(join(root, '.workspace/api-baseline-'));
let baselineRef: string | undefined;
let baselineRevision: string | undefined;
let failure: string | undefined;

try {
  if (option('--baseline')) {
    compare(resolve(option('--baseline')!), resolve(option('--candidate') ?? root));
  } else {
    baselineRef = option('--baseline-ref');

    if (!baselineRef) {
      // Tags determine the release baseline; npm's mutable latest tag does not.
      const tags = git('ls-remote', '--tags', '--refs', 'origin')
        .split('\n')
        .map(line => /refs\/tags\/(v(\d+)\.(\d+)\.(\d+))$/.exec(line))
        .filter(match => match !== null)
        .map(match => ({ tag: match[1], version: match.slice(2).map(Number) }))
        .sort((a, b) => b.version[0] - a.version[0] || b.version[1] - a.version[1] || b.version[2] - a.version[2]);
      baselineRef = tags[0]?.tag;
    }

    if (!baselineRef || !/^v\d+\.\d+\.\d+$/.test(baselineRef)) {
      throw new Error('Expected a published stable release tag (--baseline-ref vX.Y.Z).');
    }

    git('fetch', '--no-tags', '--depth=1', 'origin', `refs/tags/${baselineRef}`);
    baselineRevision = git('rev-parse', 'FETCH_HEAD^{commit}');

    const prepared: Array<{ baseline: string; candidate: string; tarballIntegrity: string; tarballSha256: string }> = [];

    for (const pkg of LOCKSTEP_PACKAGES) {
      const path = pkg.dir === '.' ? 'package.json' : `${pkg.dir}/package.json`;
      const manifest = JSON.parse(git('show', `${baselineRevision}:${path}`)) as { name: string; version: string };

      if (manifest.name !== pkg.name || typeof manifest.version !== 'string' || !manifest.version) {
        throw new Error(`Release baseline package identity differs from the package matrix: ${pkg.name}.`);
      }

      const directory = join(workspace, pkg.name.replace(/[@/]/g, '-'));
      mkdirSync(directory, { recursive: true });
      const packed = runner.run({
        command: 'npm',
        args: ['pack', `${manifest.name}@${manifest.version}`, '--ignore-scripts', '--json', '--pack-destination', directory],
        cwd: workspace,
      });

      if (packed.code !== 0) {
        throw new Error(`Cannot read registry baseline ${manifest.name}@${manifest.version}: ${packed.stderr || packed.stdout}`);
      }

      // npm emits either a list or a package-name keyed receipt.
      const receipts = JSON.parse(packed.stdout) as Record<string, { name: string; version: string; filename: string; integrity: string }>;
      const record = Object.values(receipts)[0];

      if (!record || record.filename.includes('/') || record.filename.includes('\\')) {
        throw new Error('Invalid npm pack receipt.');
      }

      if (record.name !== manifest.name || record.version !== manifest.version) {
        throw new Error(`Registry receipt differs from the requested ${manifest.name}@${manifest.version}.`);
      }

      const archive = readFileSync(join(directory, record.filename));
      const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`;

      if (integrity !== record.integrity) {
        throw new Error(`Registry tarball integrity mismatch for ${manifest.name}.`);
      }

      const extracted = join(workspace, 'node_modules', pkg.name);
      extractPackageDeclarations(archive, extracted, manifest);
      prepared.push({
        baseline: extracted,
        candidate: resolve(root, pkg.dir),
        tarballIntegrity: integrity,
        tarballSha256: createHash('sha256').update(archive).digest('hex'),
      });
    }

    for (const entry of prepared) {
      compare(entry.baseline, entry.candidate, { tarballIntegrity: entry.tarballIntegrity, tarballSha256: entry.tarballSha256 });
    }
  }
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

const breaking = reports.flatMap(report => report.findings.filter(finding => finding.classification === 'breaking'));
const unapproved = breaking.filter(finding => !finding.approvedMigration);
const review = reports.flatMap(report => report.findings.filter(finding => finding.classification === 'review'));
const status = failure
  ? 'unavailable'
  : unapproved.length
    ? 'breaking'
    : breaking.length
      ? 'approved-breaking'
      : review.length
        ? 'review'
        : 'compatible-observed-surface';
const result = {
  schemaVersion: 1,
  revision: git('rev-parse', 'HEAD'),
  tree: git('rev-parse', 'HEAD^{tree}'),
  dirty: git('status', '--porcelain', '--untracked-files=normal') !== '',
  baselineRef,
  baselineRevision,
  status,
  failure,
  packages: reports,
  limitations: [
    'This is a compiler-resolved surface comparison, not a proof of behavioral or complete TypeScript assignability compatibility.',
    'Signature, generic-bound and peer-range changes require semantic review and existing consumer tests. Unapproved removals fail this check.',
    'Independent packages require a separately selected published baseline; the automatic release-tag comparison covers lockstep packages.',
  ],
};
mkdirSync(resolve(output, '..'), { recursive: true });
writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
const escape = (text: string): string =>
  text
    .replaceAll('|', '\\|')
    .replaceAll('`', "'")
    .replace(/[\r\n]/g, ' ');
const markdown = [
  '## Package surface comparison',
  '',
  `Status: **${status}**. Baseline: ${baselineRef ?? 'explicit directory'}.`,
  '',
  ...(failure ? [`Baseline or inspection failed: ${escape(failure)}`, ''] : []),
  '| Package | Finding | Public path | Explanation |',
  '| --- | --- | --- | --- |',
  ...reports.flatMap(report =>
    report.findings.map(finding => {
      const migration = finding.approvedMigration ? ` Approved migration: ${escape(finding.approvedMigration)}` : '';

      return `| ${report.package} | ${finding.classification} | ${escape(finding.path)} | ${escape(finding.detail)}${migration} |`;
    }),
  ),
  '',
  `${reports.length} package(s) inspected; ${breaking.length} proven surface removal(s) (${unapproved.length} unapproved); ${review.length} change(s) require semantic review.`,
  '',
  ...result.limitations.map(detail => `- ${detail}`),
  '',
  `Full machine-readable report: ${output}`,
  '',
].join('\n');
writeFileSync(`${output.replace(/\.json$/, '')}.md`, markdown);

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
}

console.log(markdown);

if (failure || unapproved.length > 0) {
  process.exitCode = 1;
}
