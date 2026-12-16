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
import { manifestFingerprint, type PublicationBenchmark, requiresBenchmarkEvidence } from './benchmark-evidence.ts';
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
  /** Revalidated by the publication entrypoint against the final tag and packed executable. */
  benchmark?: PublicationBenchmark;
}

export const defaultPublishOptions = (_version: string): PublishOptions => ({
  dryRun: true,
  distTag: 'latest',
  checkExisting: true,
  provenance: false,
});

export type PublishState = 'published' | 'already-published' | 'conflict' | 'failed' | 'not-attempted';

export type PublishFailureKind = 'authentication' | 'permission' | 'not-found' | 'version-exists' | 'network' | 'registry' | 'unknown';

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
  const code = /npm (?:error|ERR!) code (E[A-Z0-9]+)/.exec(output)?.[1] ?? '';
  const advice = {
    'version-exists':
      'The version appeared on the registry meanwhile. Re-run: the resume compares its integrity and skips it only when the bytes match.',
    authentication:
      'npm could not authenticate. Read the full error and verify the Release workflow identity, its Trusted Publisher configuration and id-token: write permission; never add a long-lived token to make this pass.',
    permission: `npm refused ${name}. Check its Trusted Publisher on npmjs.com: repository Exoridus/ExoJS, workflow release.yml, publish allowed.`,
    'not-found': `npm returned not found for ${name}; this alone does not establish that the package name is absent. Read the full error, verify the package-name state on the configured registry, and check its Trusted Publisher and permissions. Only after confirming the whole name is absent and obtaining maintainer approval, use pnpm release:bootstrap ${name}.`,
    network: 'Transient network failure. Re-run the failed job; published versions are verified and skipped.',
    registry: 'The registry failed. Re-run the failed job once npm is healthy; published versions are verified and skipped.',
    unknown: 'Read the full npm output before re-running.',
  } satisfies Record<PublishFailureKind, string>;
  const kind: PublishFailureKind = /cannot publish over|previously published version/i.test(output)
    ? 'version-exists'
    : code === 'ENEEDAUTH' || code === 'E401'
      ? 'authentication'
      : code === 'E403'
        ? 'permission'
        : code === 'E404'
          ? 'not-found'
          : /^E(?:TIMEDOUT|CONNRESET|CONNREFUSED|AI_AGAIN|NOTFOUND|PIPE)$/.test(code)
            ? 'network'
            : /^E5\d\d$/.test(code)
              ? 'registry'
              : code === '' && /socket hang up|network request .* failed/i.test(output)
                ? 'network'
                : 'unknown';

  return { kind, advice: advice[kind] };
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

export type RegistryValue =
  | { readonly state: 'found'; readonly value: string }
  | { readonly state: 'missing' }
  | { readonly state: 'unknown'; readonly detail: string };

/** A failed registry read is not proof that a package or version is absent. */
export const readRegistryField = (runner: CommandRunner, spec: string, field: string): RegistryValue => {
  const result = runner.run({ command: 'npm', args: ['view', spec, field] });
  const output = `${result.stderr}\n${result.stdout}`;

  if (result.code === 0 && result.stdout.trim() !== '') {
    return { state: 'found', value: result.stdout.trim() };
  }

  if (result.code !== 0 && /^(?:npm (?:error|ERR!) code )?(?:E404|ETARGET)\b/m.test(output)) {
    return { state: 'missing' };
  }

  return { state: 'unknown', detail: npmErrorLine(output) || `npm view ${spec} ${field} returned no value` };
};

/**
 * The `dist.integrity` the registry records for the version, or `undefined`
 * when it cannot be read. Read up to three times: right after a publish, one
 * registry edge may already answer the version while another fails the
 * metadata.
 */
export const registryIntegrity = (runner: CommandRunner, pkg: { readonly name: string; readonly version: string }): string | undefined => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = runner.run({ command: 'npm', args: ['view', `${pkg.name}@${pkg.version}`, 'dist.integrity'] });
    const integrity = result.stdout.trim();

    if (result.code === 0 && integrity.startsWith('sha')) {
      return integrity;
    }
  }

  return undefined;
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
    report.abortReason = `artifact drift since prepare: ${drift.map(issue => `${issue.file} (${issue.reason})${issue.actual ? `: ${issue.actual}` : ''}`).join(', ')}`;

    return report;
  }

  if (!options.dryRun && !options.checkExisting) {
    report.abortReason =
      'Registry identity checks cannot be disabled for a real publication. --no-check-existing is a package dry-run option only.';

    return report;
  }

  if (!options.dryRun && requiresBenchmarkEvidence(manifest.version)) {
    const benchmark = options.benchmark;

    if (
      benchmark?.status !== 'qualified' ||
      benchmark.manifestSha256 !== manifestFingerprint(manifest) ||
      benchmark.evidence.status !== 'qualified' ||
      benchmark.releaseRevision !== manifest.revision ||
      !/^[a-f0-9]{40}$/.test(benchmark.evidence.runtimeRevision ?? '') ||
      !/^[a-f0-9]{64}$/.test(benchmark.evidence.documentSha256 ?? '') ||
      !/^[a-f0-9]{64}$/.test(benchmark.evidence.executableFingerprint ?? '')
    ) {
      report.abortReason = 'v0.22+ publication requires verified hardware evidence matching this prepared executable and release revision.';

      return report;
    }
  }

  // Read every target's state before the first write. A known conflict or an
  // unreadable later package must not cause an avoidable partial publication.
  // Reuse these accepted reads below; no extra registry round trip is added.
  for (let i = 0; i < packages.length; i++) {
    const pkg = packages[i];
    const outcome = outcomes[i];

    const existing = options.checkExisting
      ? readRegistryField(runner, `${pkg.name}@${pkg.version}`, 'version')
      : { state: 'missing' as const };

    if (existing.state === 'unknown' || (existing.state === 'found' && existing.value !== pkg.version)) {
      outcome.publish = 'failed';
      outcome.detail = existing.state === 'unknown' ? existing.detail : `registry returned unexpected version ${existing.value}`;
      outcome.failure = {
        kind: 'registry',
        advice: 'Registry state is unknown. Nothing was published in this invocation; retry the read before publishing.',
      };

      return report;
    }

    if (existing.state === 'found') {
      const published = registryIntegrity(runner, pkg);
      const local = integrityOf(resolveArtifact(pkg.file));

      if (published === local) {
        outcome.publish = 'already-published';
        continue;
      }

      if (published === undefined) {
        // Unproven is not identical, but it is not a conflict either: a later re-run can still read it.
        outcome.publish = 'failed';
        outcome.detail = 'the version is on the registry but its integrity could not be read, so it cannot be proven identical';
        outcome.failure = {
          kind: 'registry',
          advice: 'Re-run once npm answers dist.integrity again; no publication was attempted in this invocation.',
        };

        return report;
      }

      outcome.publish = 'conflict';
      outcome.detail = `the registry holds different bytes for this version (${published.slice(0, 22)}..., prepared ${local.slice(0, 22)}...)`;

      return report;
    }
  }

  // Publish straight to latest in dependency order. A race or registry failure
  // after the snapshot remains a real partial-publication failure; preserve it
  // and stop, then compare registry integrity again on an explicit retry.
  for (let i = 0; i < packages.length; i++) {
    const pkg = packages[i];
    const outcome = outcomes[i];

    if (outcome.publish === 'already-published') {
      continue;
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
      ? report.dryRun
        ? 'Dry run completed. No package was published; an existing version was accepted only after its integrity matched.'
        : 'Every package of the release is on the registry with the prepared bytes.'
      : 'npm publication is per package and not atomic. Re-run the failed jobs of this run: they reuse the prepared artifacts, skip every version whose integrity matches, and never publish different bytes under a published version.',
    '',
  ].join('\n');
};
