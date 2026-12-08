/**
 * Atomic release-cut: bumps every lockstep package, commits, and tags in one
 * step so `main` can never have a bumped-but-untagged version.
 *
 *   pnpm release:cut --version 0.15.0
 *
 * Pre-conditions (verified before any mutation):
 *   - Working tree is clean.
 *   - CHANGELOG.md has an `## [Unreleased]` section (or one already dated for
 *     the target version, for a re-cut).
 *   - No git tag vVERSION already exists.
 *   - The release projection (`projection.ts`) has no blocking finding.
 *   - A passing `release:preflight` report qualifies exactly this projection at
 *     the current claim head (`evidence.ts`).
 *   - Parity evidence for Chromium and Firefox was measured on the claim head
 *     (the published matrix claims the release, so it must describe it).
 *
 * What it does:
 *   1. Dates `## [Unreleased]` as `## [VERSION] - <today>`, leaving an empty
 *      `Unreleased` above it.
 *   2. Writes the projection: lockstep versions, the extensions' peer ranges,
 *      and the legacy shims `planShimCut` sets.
 *   3. Runs `pnpm verify:lockstep` and `pnpm verify:release-matrix` as a gate.
 *   4. Stages the manifests, changelog and parity evidence and commits.
 *   5. Creates an annotated git tag `vVERSION`.
 *
 * If the packages are already at the target version (e.g. bumped manually earlier),
 * the projection writes nothing and only the claim is committed and tagged.
 *
 * After this script succeeds, push both:
 *   git push && git push origin refs/tags/vVERSION
 */

import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readBenchmarkEvidence } from './benchmark-evidence.ts';
import { CHANGELOG_PATH, dateChangelogFile, hasCuttableChangelog, UNRELEASED_HEADING } from './changelog.ts';
import { claimChain, preflightMismatch, preflightReportPath, readPreflightReport, resolveClaimHead } from './evidence.ts';
import { generateChangelog } from './generate-changelog.ts';
import {
  EVIDENCE_PATH,
  type EvidenceDocument,
  GUARANTEED_BROWSERS,
  readEvidence,
  staleEvidenceReasons,
  stampRelease,
  writeEvidence,
} from './parity-evidence.ts';
import { applyProjection, blockingFindings, projectRelease, readProjectionInput } from './projection.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const log = (msg: string): void => {
  process.stdout.write(`${msg}\n`);
};

// A `never` return only ends control flow for the caller when the callee is a
// function declaration or a constant with an explicit type annotation.
type Abort = (msg: string) => never;

const die: Abort = msg => {
  process.stderr.write(`\n✗ ${msg}\n`);
  process.exit(1);
};

const parseVersionArg = (argv: string[]): string => {
  const idx = argv.indexOf('--version');
  const version = idx !== -1 ? argv[idx + 1] : undefined;

  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
    die('Missing or invalid --version. Usage: pnpm release:cut --version 0.15.0');
  }

  return version;
};

const run = (cmd: string, opts: { cwd?: string } = {}): void => {
  // `.husky/pre-commit` refuses a commit made directly on `main` or `next` -
  // correct for a human typing `git commit`, but this script's own commits
  // (the version bump, the parity claim) are the documented exception: they
  // run on `main` by design (RELEASING.md), not by mistake.
  execSync(cmd, { stdio: 'inherit', cwd: opts.cwd ?? repoRoot, env: { ...process.env, ALLOW_MAIN_COMMIT: '1' } });
};

// ── Pre-flight checks ──────────────────────────────────────────────────────

const assertCleanTree = (): void => {
  // `git diff`, not `git diff-index`: see the same reasoning in `run.ts`. The build
  // rewrites generated files with unchanged content, which `diff-index` reports as
  // a modified tree from the stat cache alone.
  try {
    execSync('git diff --quiet HEAD --', { stdio: 'pipe', cwd: repoRoot });
  } catch {
    die('Working tree is dirty. Commit or stash changes before cutting a release.');
  }
};

const assertChangelogSection = (version: string): void => {
  const changelog = readFileSync(resolve(repoRoot, CHANGELOG_PATH), 'utf8');

  if (hasCuttableChangelog(changelog, version)) {
    return;
  }

  die(
    `CHANGELOG.md has neither an "${UNRELEASED_HEADING}" section nor a dated one for [${version}].
` + `Collect the release notes under "${UNRELEASED_HEADING}"; this script dates them.`,
  );
};

const assertTagAbsent = (version: string): void => {
  const tag = `v${version}`;

  try {
    execSync(`git rev-parse --verify refs/tags/${tag}`, { stdio: 'pipe', cwd: repoRoot });
    die(`Tag ${tag} already exists. Delete it first if you need to re-cut.`);
  } catch {
    // tag absent - good
  }
};

/**
 * The published parity matrix must describe the commit being released - it is
 * linked from the deployment and troubleshooting guides, and the release states
 * it holds as of this version.
 *
 * Compared against the resolved evidence head as it stands right now, before
 * this script creates its own bump commit, because that is the tree the
 * measurement ran against.
 *
 * Deliberately not a CI browser lane: the run is bound to the moment the claim
 * gets published, not to every push.
 */
const assertEvidenceFresh = (doc: EvidenceDocument): void => {
  const chain = claimChain(repoRoot);
  const head = chain.at(-1)!.slice(0, 9);
  const stale = staleEvidenceReasons(doc, chain);

  if (stale.length > 0) {
    die(
      `Parity evidence is not current for HEAD (${head}):\n${stale
        .map(line => `  - ${line}`)
        .join('\n')}\n\nThe matrix is published from ${EVIDENCE_PATH} and the release claims it holds as of this version.\n` +
        `Re-measure, commit the result, then re-run release:cut:\n` +
        `  pnpm test:parity\n` +
        `  pnpm test:parity:firefox`,
    );
  }
};

// ── Main ───────────────────────────────────────────────────────────────────

const version = parseVersionArg(process.argv.slice(2));
const tag = `v${version}`;

log(`\n→ release:cut ${tag}`);
log('');

log('  checking pre-conditions…');
assertCleanTree();

log('\n→ filling the changelog from the squash commits since the last release…');

const generated = generateChangelog(repoRoot, { write: true });

log(
  generated.rendered.length > 0
    ? `  ✓ ${generated.entries} entr${generated.entries === 1 ? 'y' : 'ies'} since ${generated.since} added to ${CHANGELOG_PATH} - review the wording, then re-run the cut`
    : `  ✓ every entry since ${generated.since} is already in ${CHANGELOG_PATH}`,
);

if (generated.rendered.length > 0) {
  die('CHANGELOG.md was updated from the squash commits. Review and commit it, then run the cut again.');
}

assertChangelogSection(version);
assertTagAbsent(version);

const evidence = readEvidence(repoRoot);

assertEvidenceFresh(evidence);

const projection = projectRelease(readProjectionInput(repoRoot, version));
const blockers = blockingFindings(projection.findings);

if (blockers.length > 0) {
  die(
    `The release projection has ${blockers.length} blocking finding(s):\n${blockers
      .map(
        finding =>
          `  - ${finding.package ? `${finding.package}: ` : ''}${finding.message}${finding.action ? `\n    -> ${finding.action}` : ''}`,
      )
      .join('\n')}\n\npnpm release:plan --version ${version} lists everything the release still needs.`,
  );
}

const claimHead = resolveClaimHead(repoRoot);
const preflightPath = preflightReportPath(repoRoot, version);
const preflightReport = readPreflightReport(preflightPath);
const preflightProblem = preflightMismatch(preflightReport, { version, claimHead, fingerprint: projection.fingerprint });

if (preflightProblem !== undefined) {
  die(
    `The cut needs a passing preflight of exactly what it releases: ${preflightProblem}.\n` +
      `  pnpm release:preflight --version ${version}\n` +
      `Report: ${preflightPath}`,
  );
}

const benchmarkIndex = process.argv.indexOf('--benchmark-evidence');
const benchmarkPath = benchmarkIndex === -1 ? preflightReport?.benchmark?.path : process.argv[benchmarkIndex + 1];

if (benchmarkIndex !== -1 && (!benchmarkPath || benchmarkPath.startsWith('--'))) {
  die('--benchmark-evidence requires a benchmark.json path.');
}

if (benchmarkPath !== undefined) {
  const checked = await readBenchmarkEvidence({
    rootDir: repoRoot,
    revision: claimHead,
    version: projection.currentVersion,
    path: benchmarkPath,
  });

  if (
    checked.status !== 'qualified' ||
    (preflightReport?.benchmark !== undefined && checked.documentSha256 !== preflightReport.benchmark.documentSha256)
  ) {
    die(
      `The candidate benchmark evidence required by this cut is missing, changed or unqualified: ${checked.blockers.join('; ') || 'document digest differs'}. Use pnpm bench --qualify and pass --benchmark-evidence PATH. No acquisition is started by the cut.`,
    );
  }

  log(`  ✓ candidate benchmark evidence ${checked.documentSha256}; final-tag production ESM must qualify separately before publication`);
}

log(
  `  ✓ tree clean, changelog section present, tag absent, parity evidence current (${GUARANTEED_BROWSERS.join(' + ')}), preflight qualified ${claimHead.slice(0, 9)}`,
);

log('\n→ dating the changelog section…');

const datedChangelog = dateChangelogFile(resolve(repoRoot, CHANGELOG_PATH), version);

log(datedChangelog ? `  ✓ [Unreleased] is now [${version}]` : `  ✓ already dated for ${version}`);

log('\n→ stamping the release onto the parity evidence…');
writeEvidence(repoRoot, stampRelease(evidence, version));
log(`  ✓ ${EVIDENCE_PATH} now claims ${version}`);

log('\n→ writing the release projection…');

for (const pkg of projection.packages) {
  const peers = Object.entries(pkg.peers).map(([dep, range]) => `${dep} ${range.to}`);

  log(
    pkg.from === pkg.to && peers.length === 0
      ? `  ${pkg.name} stays at ${pkg.from}${pkg.publish ? '' : ` (${pkg.reason})`}`
      : `  ${pkg.name} → ${pkg.to}${peers.length ? ` (peer ${peers.join(', ')})` : ''}`,
  );
}

const manifests = applyProjection(repoRoot, projection);
const bumped = manifests.length > 0;

if (bumped) {
  log('\n→ verifying lockstep + release-matrix…');

  try {
    run('pnpm verify:lockstep');
    run('pnpm verify:release-matrix');
  } catch {
    die('Verification failed after bump. Fix the errors and re-run release:cut.');
  }

  log('\n→ committing version bump…');
  run(`git add ${manifests.join(' ')} ${EVIDENCE_PATH} ${CHANGELOG_PATH}`);
  run(`git commit -m "chore(release): bump to ${version}"`);
  log(`  ✓ committed`);
} else {
  // The evidence stamp above already dirtied the tree, so it still needs a
  // commit of its own - otherwise the tag would point at a tree whose matrix
  // does not name the release it is published under.
  log('  all packages already at target version — committing the evidence stamp only');
  run(`git add ${EVIDENCE_PATH} ${CHANGELOG_PATH}`);
  run(`git commit -m "chore(release): claim parity for ${version}"`);
}

log(`\n→ creating annotated tag ${tag}…`);
run(`git tag -a ${tag} -m "ExoJS ${tag}"`);
log(`  ✓ tag created`);

log(`
✓ release:cut complete.

Next steps:
  1. git push && git push origin refs/tags/${tag}
  2. Watch the Release CI workflow on GitHub.
  3. Verify: npm view @codexo/exojs version  (should show ${version})
`);
