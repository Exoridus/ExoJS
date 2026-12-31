/**
 * Deterministic verification of the coordinated release package matrix.
 *
 * Asserts - without publishing anything - that the release automation actually
 * handles every official package, in the right order, with coherent versions,
 * via the two-stage build-once pipeline:
 *
 *  1. Every lockstep package (`LOCKSTEP_PACKAGES`, Core + extensions) shares one
 *     lockstep version.
 *  2. Each extension's peerDependencies["@codexo/exojs"] is "<major>.<minor>.x".
 *  3. Every independent package stays off the lockstep version line.
 *  4. release.yml verifies and promotes qualified production outputs.
 *  5. PREPARE runs `release prepare` (packs the tarballs + Full ZIP) and
 *     uploads the artifacts.
 *  6. PUBLISH consumes those artifacts (`download-artifact` + `release:publish`)
 *     and never rebuilds.
 *  7. PUBLISH_ORDER equals the canonical `LOCKSTEP_PACKAGES` order (Core first),
 *     and `officialPackages()` (what `release prepare` actually packs) covers it exactly.
 *
 * Read-only: safe to run in dry-run/CI. Exits non-zero on any inconsistency.
 *
 * Usage: `pnpm verify:release-matrix`
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { EXTENSION_PACKAGES, INDEPENDENT_PACKAGES, LOCKSTEP_PACKAGES } from './release/lockstep-packages.ts';
import { PUBLISH_ORDER } from './release/manifest.ts';
import { officialPackages } from './release/prepare.ts';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

interface Pkg {
  name: string;
  version: string;
  peer?: string;
  repository?: unknown;
}

const readPkg = (relPath: string): Pkg => {
  const raw = JSON.parse(readFileSync(resolve(rootDir, relPath), 'utf8')) as {
    name: string;
    version: string;
    peerDependencies?: Record<string, string>;
    repository?: unknown;
  };

  return { name: raw.name, version: raw.version, peer: raw.peerDependencies?.['@codexo/exojs'], repository: raw.repository };
};

const problems: string[] = [];
const ok: string[] = [];

const core = readPkg('package.json');

// Every lockstep package (Core first) + the extension subset, derived from the
// single source of truth (scripts/release/lockstep-packages.ts).
const official = LOCKSTEP_PACKAGES.map(p => readPkg(p.dir === '.' ? 'package.json' : `${p.dir}/package.json`));
const extensions = EXTENSION_PACKAGES.map(p => readPkg(`${p.dir}/package.json`));

// 1. Lockstep version.
const versions = new Set(official.map(p => p.version));

if (versions.size !== 1) {
  problems.push(`Lockstep version mismatch: ${official.map(p => `${p.name}@${p.version}`).join(', ')}`);
} else {
  ok.push(`lockstep version v${[...versions][0]} across ${official.length} official packages`);
}

const version = core.version;
const [major, minor] = version.split('.');
const expectedPeer = `${major}.${minor}.x`;

// 2. Extension peer ranges.
for (const ext of extensions) {
  if (ext.peer !== expectedPeer) {
    problems.push(`${ext.name}: peer "@codexo/exojs" is "${ext.peer ?? '(missing)'}", expected "${expectedPeer}"`);
  } else {
    ok.push(`${ext.name} peer range "${expectedPeer}"`);
  }
}

// 2b. Provenance prerequisite: `npm publish --provenance` (the release publish
// flag) refuses to build the SLSA attestation without a `repository` field.
// A missing one aborts the coordinated publish MID-RUN, after earlier packages
// are already on the registry - exactly the v0.13.0 partial-publish incident.
for (const pkg of official) {
  if (pkg.repository == null) {
    problems.push(`${pkg.name}: missing "repository" field (required by \`npm publish --provenance\`).`);
  } else {
    ok.push(`${pkg.name} has a repository field (provenance-ready)`);
  }
}

// 3. Independently versioned published packages (build tooling, scaffolder).
// Each must be off the lockstep line AND out of the publish order, so the
// coordinated release neither bumps it nor publishes it by accident.
for (const independent of INDEPENDENT_PACKAGES) {
  const pkg = readPkg(`${independent.dir}/package.json`);

  if (pkg.version === version) {
    problems.push(`${pkg.name} is versioned independently (${independent.reason}), but matches the lockstep version ${version}.`);
  } else {
    ok.push(`${pkg.name} independently versioned (v${pkg.version} ≠ v${version})`);
  }

  if ((PUBLISH_ORDER as readonly string[]).includes(pkg.name)) {
    problems.push(`${pkg.name} is independently versioned and must not appear in PUBLISH_ORDER.`);
  }
}

// 4-7. release.yml two-stage build-once workflow checks.
const workflow = readFileSync(resolve(rootDir, '.github/workflows/release.yml'), 'utf8');

const requireInWorkflow = (needle: string, label: string): void => {
  if (workflow.includes(needle)) {
    ok.push(label);
  } else {
    problems.push(`release.yml is missing: ${label} (expected to contain \`${needle}\`)`);
  }
};

requireInWorkflow('node scripts/ci/trust.ts release', 'restore verified production outputs from trusted CI');
requireInWorkflow('pnpm release preflight', 'check the measured runtime before packaging');
requireInWorkflow('run: pnpm release prepare\n', 'pack tarballs and Full ZIP together from the qualified dist');
requireInWorkflow('artifact-ids: ${{ needs.prepare.outputs.bundle_id }}', 'pin publication to the prepared bundle');
requireInWorkflow('pnpm release qualify', 'qualify raw evidence against the prepared Core');
requireInWorkflow('pnpm release verify-bundle', 'bundle verifies all prepared output offline');
requireInWorkflow('name: release-artifacts', 'publication transfers prepared artifacts');
requireInWorkflow('pnpm release verify-publication', 'publication verifies prepared assets before the tag');
requireInWorkflow('pnpm release publish --execute', 'publication uses the ordered publisher');

const expectedOrder = LOCKSTEP_PACKAGES.map(p => p.name);

if (PUBLISH_ORDER.length === expectedOrder.length && PUBLISH_ORDER.every((name, i) => name === expectedOrder[i])) {
  ok.push(`PUBLISH_ORDER matches LOCKSTEP_PACKAGES (${expectedOrder.join(' → ')})`);
} else {
  problems.push(`PUBLISH_ORDER must equal ${expectedOrder.join(' → ')}, got ${PUBLISH_ORDER.join(' → ')}`);
}

const packed = officialPackages(rootDir);
const packedNames = packed.map(p => p.name);

if (packedNames.length === PUBLISH_ORDER.length && packedNames.every((name, i) => name === PUBLISH_ORDER[i])) {
  ok.push(`officialPackages() packs the lockstep set in PUBLISH_ORDER`);
} else {
  problems.push(`officialPackages() must pack ${PUBLISH_ORDER.join(' → ')}, got ${packedNames.join(' → ')}`);
}

for (const pkg of packed) {
  const manifestName = (JSON.parse(readFileSync(resolve(pkg.dir, 'package.json'), 'utf8')) as { name: string }).name;

  if (manifestName !== pkg.name) {
    problems.push(`officialPackages() maps ${pkg.name} to a directory whose package.json is "${manifestName}" (${pkg.dir}).`);
  }
}

// --- Report ---
if (problems.length > 0) {
  process.stderr.write('verify-release-matrix: FAILED\n');

  for (const p of problems) {
    process.stderr.write(`  ✗ ${p}\n`);
  }

  process.exit(1);
}

process.stdout.write(`verify-release-matrix: OK (v${version})\n`);

for (const line of ok) {
  process.stdout.write(`  ✓ ${line}\n`);
}
