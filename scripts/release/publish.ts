/**
 * Publish stage of the coordinated release.
 *
 * Consumes ONLY the artifacts recorded by `prepare` (it never builds or packs).
 * Guarantees, all enforced here and covered by `test/release/publish.test.ts`:
 *
 *   - Build-once: re-hashes every tarball and aborts on drift from the manifest.
 *   - Order: Core first, then the extensions, per PUBLISH_ORDER.
 *   - Direct latest: packages are published straight to `latest` (no staging tag).
 *     OIDC Trusted Publishing only mints tokens for `npm publish`, so the former
 *     two-phase staging→promote approach failed with E401 on `npm dist-tag add`.
 *   - Idempotent resume: a version already on the registry is skipped, not
 *     re-published, when its `dist.integrity` equals the prepared tarball's; a
 *     re-run completes a partially-finished release. Different bytes under the
 *     same version are a conflict that stops the chain: npm versions are
 *     immutable, and a resume must never pretend otherwise.
 *   - Not atomic: the registry publishes one package at a time, so a failure
 *     leaves a prefix published. The report names it and what remains.
 *   - No false success: any failed step yields `ok === false`.
 *   - Dry-run: every npm mutation carries `--dry-run`.
 */
import type { CommandResult, CommandRunner } from './command-runner.ts';
import { integrityOf, PUBLISH_ORDER, type ReleaseManifest, type TarballRecord, verifyManifestArtifacts } from './manifest.ts';

export interface PublishOptions {
  /** Append `--dry-run` to every npm mutation. */
  dryRun: boolean;
  /** dist-tag passed to `npm publish --tag`. Defaults to `latest`. */
  distTag: string;
  /** When true, query `npm view` to skip versions already on the registry. */
  checkExisting: boolean;
  /** Pass `--provenance` to `npm publish` (OIDC trusted publishing). */
  provenance: boolean;
}

export const defaultPublishOptions = (_version: string): PublishOptions => ({
  dryRun: true,
  distTag: 'latest',
  checkExisting: true,
  provenance: false,
});

export type PublishState = 'published' | 'already-published' | 'conflict' | 'failed' | 'not-attempted';

export type PublishFailureKind =
  | 'authentication'
  | 'permission'
  | 'missing-package'
  | 'version-exists'
  | 'network'
  | 'registry'
  | 'unknown';

export interface PackageOutcome {
  name: string;
  version: string;
  publish: PublishState;
  detail?: string;
  /** Why a failed publish failed and what recovers it. */
  failure?: { kind: PublishFailureKind; advice: string };
}

/**
 * The line of npm's output that says what went wrong. npm ends every failure
 * with a pointer to its debug log, which is useless in a CI log once the
 * runner is gone.
 */
export const npmErrorLine = (output: string): string => {
  const lines = output
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  const errors = lines.filter(
    line => /^npm (?:error|ERR!)/.test(line) && !/complete log of this run|for a full report see|^npm (?:error|ERR!)\s*$/i.test(line),
  );

  return (errors.find(line => !/ code /.test(line)) ?? errors[0] ?? lines.at(-1) ?? '').replace(/^npm (?:error|ERR!)\s*/, '');
};

/** Classifies npm's output for a failed publish of `name` and names the recovery. */
export const classifyPublishFailure = (output: string, name: string): { kind: PublishFailureKind; advice: string } => {
  if (/cannot publish over|previously published version/i.test(output)) {
    return {
      kind: 'version-exists',
      advice:
        'The version appeared on the registry meanwhile. Re-run: the resume compares its integrity and skips it only when the bytes match.',
    };
  }

  if (/ENEEDAUTH|E401|need auth|unauthori[sz]ed|OIDC|id-token/i.test(output)) {
    return {
      kind: 'authentication',
      advice:
        'npm received no credentials. Publish from the Release workflow, whose job grants id-token: write for Trusted Publishing; never add a long-lived token to make this pass.',
    };
  }

  if (/E403|forbidden/i.test(output)) {
    return {
      kind: 'permission',
      advice: `npm refused ${name}. Check its Trusted Publisher on npmjs.com: repository Exoridus/ExoJS, workflow release.yml, publish allowed.`,
    };
  }

  if (/E404|not found/i.test(output)) {
    return {
      kind: 'missing-package',
      advice: `${name} does not exist on the registry yet: pnpm release:bootstrap ${name}, then configure its Trusted Publisher.`,
    };
  }

  if (/ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket hang up|network/i.test(output)) {
    return { kind: 'network', advice: 'Transient network failure. Re-run the failed job; published versions are verified and skipped.' };
  }

  if (/E5\d\d|\b50[0-9]\b|Service Unavailable|Bad Gateway/i.test(output)) {
    return {
      kind: 'registry',
      advice: 'The registry failed. Re-run the failed job once npm is healthy; published versions are verified and skipped.',
    };
  }

  return { kind: 'unknown', advice: 'Read the full npm output before re-running.' };
};

export interface PublishReport {
  ok: boolean;
  dryRun: boolean;
  version: string;
  distTag: string;
  /** Set when the run aborted before touching the registry. */
  abortReason?: string;
  packages: PackageOutcome[];
}

const orderedPackages = (manifest: ReleaseManifest): TarballRecord[] =>
  [...manifest.packages].sort((a, b) => PUBLISH_ORDER.indexOf(a.name) - PUBLISH_ORDER.indexOf(b.name));

const isAlreadyPublished = (runner: CommandRunner, pkg: TarballRecord): boolean => {
  const result: CommandResult = runner.run({ command: 'npm', args: ['view', `${pkg.name}@${pkg.version}`, 'version'] });

  // `npm view` prints the version on stdout when it exists, errors otherwise.
  return result.code === 0 && result.stdout.trim() === pkg.version;
};

/** The `dist.integrity` the registry records for the version, or `undefined` when it cannot be read. */
const registryIntegrity = (runner: CommandRunner, pkg: TarballRecord): string | undefined => {
  const result = runner.run({ command: 'npm', args: ['view', `${pkg.name}@${pkg.version}`, 'dist.integrity'] });
  const integrity = result.stdout.trim();

  return result.code === 0 && integrity.startsWith('sha') ? integrity : undefined;
};

const publishTarball = (runner: CommandRunner, _pkg: TarballRecord, absoluteTarball: string, options: PublishOptions): CommandResult => {
  const args = ['publish', absoluteTarball, '--tag', options.distTag, '--access', 'public'];

  if (options.provenance) {
    args.push('--provenance');
  }

  if (options.dryRun) {
    args.push('--dry-run');
  }

  return runner.run({ command: 'npm', args });
};

/**
 * Runs the publish stage. Pure orchestration over the injected runner and a
 * resolver that maps a manifest-relative tarball path to its absolute location.
 */
export const publishRelease = (
  manifest: ReleaseManifest,
  options: PublishOptions,
  runner: CommandRunner,
  resolveArtifact: (relativeFile: string) => string,
): PublishReport => {
  const packages = orderedPackages(manifest);
  const outcomes: PackageOutcome[] = packages.map(pkg => ({
    name: pkg.name,
    version: pkg.version,
    publish: 'not-attempted',
  }));

  const report: PublishReport = {
    ok: false,
    dryRun: options.dryRun,
    version: manifest.version,
    distTag: options.distTag,
    packages: outcomes,
  };

  // ── Build-once guard ────────────────────────────────────────────────────
  // Re-hash the on-disk artifacts. Any drift means something rebuilt or
  // mutated the tarballs after `prepare` - refuse to publish.
  const drift = verifyManifestArtifacts(manifest, resolveArtifact);

  if (drift.length > 0) {
    report.abortReason = `artifact drift since prepare: ${drift.map(issue => `${issue.file} (${issue.reason})`).join(', ')}`;

    return report;
  }

  // ── Publish each package directly to the target dist-tag, in order ─────────
  // We publish straight to `latest` (the default distTag). The former two-phase
  // staging→promote approach is gone: OIDC only mints tokens for `npm publish`,
  // not for `npm dist-tag add`, so promotion failed with E401 under Trusted
  // Publishing. Direct publish is idempotent-resume-safe: a failed mid-run can
  // be restarted and `checkExisting` will skip already-published versions.
  for (let i = 0; i < packages.length; i++) {
    const pkg = packages[i];
    const outcome = outcomes[i];

    if (options.checkExisting && isAlreadyPublished(runner, pkg)) {
      const published = registryIntegrity(runner, pkg);
      const local = integrityOf(resolveArtifact(pkg.file));

      if (published === local) {
        outcome.publish = 'already-published';
        continue;
      }

      outcome.publish = 'conflict';
      outcome.detail =
        published === undefined
          ? 'the version is on the registry but its integrity could not be read, so it cannot be proven identical'
          : `the registry holds different bytes for this version (${published.slice(0, 22)}..., prepared ${local.slice(0, 22)}...)`;

      return report;
    }

    const result = publishTarball(runner, pkg, resolveArtifact(pkg.file), options);

    if (result.code !== 0) {
      const output = `${result.stderr}\n${result.stdout}`;

      outcome.publish = 'failed';
      outcome.detail = npmErrorLine(output);
      outcome.failure = classifyPublishFailure(output, pkg.name);

      // Stop the chain immediately - later packages are never attempted.
      return report;
    }

    outcome.publish = 'published';
  }

  report.ok = true;

  return report;
};

/** The publish outcome as Markdown, for the workflow run summary. */
export const renderPublishSummary = (report: PublishReport, revision: string): string => {
  const rows = report.packages.map(
    p => `| \`${p.name}\` | ${p.version} | ${p.publish} | ${(p.failure?.advice ?? p.detail ?? '').replaceAll('|', '\\|')} |`,
  );

  return [
    `### npm publish ${report.dryRun ? '(dry run) ' : ''}v${report.version} from ${revision}`,
    '',
    ...(report.abortReason ? [`Aborted before any registry call: ${report.abortReason}`, ''] : []),
    '| Package | Version | Result | Detail |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    report.ok
      ? 'Every package of the release is on the registry with the prepared bytes.'
      : 'npm publication is per package and not atomic. Re-run the failed jobs of this run: they reuse the prepared artifacts, skip every version whose integrity matches, and never publish different bytes under a published version.',
    '',
  ].join('\n');
};
