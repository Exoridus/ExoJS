/**
 * The release projection: what the cut to a version writes into the package
 * manifests, computed before anything is written.
 *
 * `release:cut` applies exactly this projection, `release:preflight` qualifies
 * it in a disposable worktree, and `release:plan` reports it. Sharing one
 * implementation is what lets the cut refuse a projection the preflight did not
 * qualify: both hash the same manifests ({@link ReleaseProjection.fingerprint}).
 *
 * `projectRelease` is pure over the manifest facts; `readProjectionInput` and
 * `applyProjection` are the only parts that touch the file system or Git.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { lineOf, planShimCut, shimForwarderChanged, shimPeerRange } from './legacy-shims.ts';
import { INDEPENDENT_PACKAGES, isEngineExtension, LEGACY_SHIMS, LOCKSTEP_PACKAGES, type PackageRole } from './lockstep-packages.ts';

export const CORE_NAME = '@codexo/exojs';

const EXACT_RELEASE = /^(\d+)\.(\d+)\.(\d+)$/;

export type ReleaseKind = 'current' | 'patch' | 'minor' | 'major';

/**
 * `error` is wrong whatever the target version and fails every check;
 * `required` must be resolved before the cut to this version and blocks it;
 * `warning` and `info` never block.
 */
export type FindingSeverity = 'error' | 'required' | 'warning' | 'info';

export interface Finding {
  readonly severity: FindingSeverity;
  /** Stable identifier for tooling and tests. */
  readonly code: string;
  readonly package?: string;
  readonly message: string;
  /** What resolves it. */
  readonly action?: string;
}

export interface ManifestFacts {
  readonly name: string;
  readonly dir: string;
  readonly role: PackageRole;
  readonly version: string;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly dependencies?: Readonly<Record<string, string>>;
}

export interface ShimFacts extends ManifestFacts {
  readonly line: string;
  /** Whether the forwarders differ from the ones tagged under the current version. */
  readonly forwarderChanged: boolean;
}

export interface ProjectionInput {
  readonly version: string;
  /** Core first, then the other lockstep packages in publish order. */
  readonly lockstep: readonly ManifestFacts[];
  readonly shims: readonly ShimFacts[];
  readonly independent: readonly ManifestFacts[];
}

export interface ProjectedPackage {
  readonly name: string;
  readonly dir: string;
  readonly role: PackageRole;
  readonly from: string;
  readonly to: string;
  /** Peer ranges the cut rewrites, by dependency name. */
  readonly peers: Readonly<Record<string, { readonly from: string; readonly to: string }>>;
  /** Whether the coordinated release publishes this package. */
  readonly publish: boolean;
  readonly reason: string;
}

export interface ReleaseProjection {
  readonly currentVersion: string;
  readonly version: string;
  readonly kind: ReleaseKind;
  /** Lockstep packages, then the legacy shims, in publish order. */
  readonly packages: readonly ProjectedPackage[];
  readonly findings: readonly Finding[];
  /** Hash of every manifest change the cut writes; equal projections have equal fingerprints. */
  readonly fingerprint: string;
}

const parse = (version: string): [number, number, number] | undefined => {
  const match = EXACT_RELEASE.exec(version);

  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
};

/** The next patch and minor version after `version`. */
export const nextVersions = (version: string): { patch: string; minor: string } => {
  const [major, minor, patch] = parse(version) ?? [0, 0, 0];

  return { patch: `${major}.${minor}.${patch + 1}`, minor: `${major}.${minor + 1}.0` };
};

const releaseKind = (from: [number, number, number], to: [number, number, number]): ReleaseKind | 'backwards' => {
  for (let index = 0; index < 3; index++) {
    if (to[index]! > from[index]!) {
      return (['major', 'minor', 'patch'] as const)[index]!;
    }

    if (to[index]! < from[index]!) {
      return 'backwards';
    }
  }

  return 'current';
};

const satisfiesOne = (version: [number, number, number], range: string): boolean | undefined => {
  if (range === '*' || range === 'x') {
    return true;
  }

  const line = /^(\d+)\.(\d+)\.x$/.exec(range);

  if (line) {
    return version[0] === Number(line[1]) && version[1] === Number(line[2]);
  }

  const major = /^(\d+)\.x$/.exec(range);

  if (major) {
    return version[0] === Number(major[1]);
  }

  const exact = parse(range);

  if (exact) {
    return exact.every((part, index) => part === version[index]);
  }

  const atLeast = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range);

  if (atLeast) {
    const bound = [Number(atLeast[1]), Number(atLeast[2] ?? 0), Number(atLeast[3] ?? 0)];

    return releaseKind(bound as [number, number, number], version) !== 'backwards';
  }

  return undefined;
};

/**
 * Whether `version` satisfies a peer range of the forms the release manifests
 * use (`M.m.x`, `M.x`, exact, `>=`, `*`, joined by `||`). `undefined` for any
 * other syntax: the caller reports it instead of guessing.
 */
export const satisfiesRange = (version: string, range: string): boolean | undefined => {
  const parsed = parse(version);

  if (!parsed) {
    return undefined;
  }

  let unknown = false;

  for (const alternative of range.split('||')) {
    const result = satisfiesOne(parsed, alternative.trim());

    if (result === true) {
      return true;
    }

    unknown ||= result === undefined;
  }

  return unknown ? undefined : false;
};

const fingerprintOf = (version: string, packages: readonly ProjectedPackage[]): string => {
  const hash = createHash('sha256');
  hash.update(version);

  for (const pkg of packages) {
    hash.update(`\0${pkg.name}\0${pkg.to}\0${pkg.publish ? 1 : 0}`);

    for (const [dep, { to }] of Object.entries(pkg.peers).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      hash.update(`\0${dep}=${to}`);
    }
  }

  return hash.digest('hex');
};

/**
 * What the cut to `input.version` writes, and what stands in its way.
 *
 * Lockstep packages move to the version; an engine extension's peers on any
 * lockstep package move to the version's `M.m.x`. A legacy shim follows
 * `planShimCut`. Independent packages are never rewritten, so their peer
 * ranges and workspace dependencies are checked against the projected
 * versions instead.
 */
export const projectRelease = (input: ProjectionInput): ReleaseProjection => {
  const findings: Finding[] = [];
  const core = input.lockstep.find(pkg => pkg.name === CORE_NAME);
  const currentVersion = core?.version ?? '0.0.0';
  const target = parse(input.version);
  const current = parse(currentVersion);
  let kind: ReleaseKind = 'current';

  if (!target) {
    findings.push({
      severity: 'error',
      code: 'version-invalid',
      message: `"${input.version}" is not a MAJOR.MINOR.PATCH release version`,
      action: 'Pass an exact version such as --version 0.22.0; the cut does not publish prereleases.',
    });
  } else if (!current) {
    findings.push({ severity: 'error', code: 'current-version-invalid', package: CORE_NAME, message: `Core carries "${currentVersion}"` });
  } else {
    const relation = releaseKind(current, target);

    if (relation === 'backwards') {
      findings.push({
        severity: 'error',
        code: 'version-backwards',
        message: `${input.version} is lower than the current version ${currentVersion}`,
      });
    } else {
      kind = relation;

      const expected = nextVersions(currentVersion);
      const skips =
        (kind === 'patch' && input.version !== expected.patch) ||
        (kind === 'minor' && input.version !== expected.minor) ||
        (kind === 'major' && (target[1] !== 0 || target[2] !== 0));

      if (skips) {
        findings.push({
          severity: 'warning',
          code: 'version-skips',
          message: `${currentVersion} -> ${input.version} skips a version (next ${kind}: ${kind === 'patch' ? expected.patch : expected.minor})`,
        });
      }
    }
  }

  const versions = new Map<string, string>();
  const packages: ProjectedPackage[] = [];
  const lockstepNames = new Set(input.lockstep.map(pkg => pkg.name));
  const peerRange = target ? `${target[0]}.${target[1]}.x` : '';

  for (const pkg of input.lockstep) {
    const peers: Record<string, { from: string; to: string }> = {};

    if (isEngineExtension(pkg)) {
      for (const [dep, range] of Object.entries(pkg.peerDependencies ?? {})) {
        if (lockstepNames.has(dep) && range !== peerRange) {
          peers[dep] = { from: range, to: peerRange };
        }
      }
    }

    versions.set(pkg.name, input.version);
    packages.push({
      name: pkg.name,
      dir: pkg.dir,
      role: pkg.role,
      from: pkg.version,
      to: input.version,
      peers,
      publish: true,
      reason: 'lockstep',
    });
  }

  const offLine: string[] = [];

  for (const shim of input.shims) {
    const decision = planShimCut({
      line: shim.line,
      currentVersion: shim.version,
      releaseVersion: input.version,
      forwarderChanged: shim.forwarderChanged,
    });
    const to = decision.action === 'set' ? decision.version : shim.version;
    const declared = shim.peerDependencies?.[CORE_NAME];
    const range = declared ?? shimPeerRange(shim.version);
    const peers: Record<string, { from: string; to: string }> =
      decision.action === 'set' && declared !== decision.peerRange
        ? { [CORE_NAME]: { from: declared ?? '(none)', to: decision.peerRange } }
        : {};

    versions.set(shim.name, to);
    packages.push({
      name: shim.name,
      dir: shim.dir,
      role: shim.role,
      from: shim.version,
      to,
      peers,
      publish: decision.action === 'set' || (shim.version === input.version && lineOf(shim.version) === shim.line),
      reason: decision.reason,
    });

    if (target && lineOf(input.version) !== shim.line && satisfiesRange(input.version, range) === false) {
      offLine.push(`${shim.name}@${shim.version} (${range})`);
    }
  }

  if (offLine.length > 0) {
    findings.push({
      severity: 'info',
      code: 'legacy-shim-off-line',
      message: `${offLine.length} legacy shim(s) stay on their line and their Core peer excludes ${input.version}, so no project can install them next to the release Core: ${offLine.join(', ')}`,
      action: 'Qualify them against a published Core on their own line, never against the release tarball.',
    });
  }

  for (const pkg of input.independent) {
    versions.set(pkg.name, pkg.version);
  }

  for (const pkg of input.independent) {
    const corePeer = pkg.peerDependencies?.[CORE_NAME];

    if (target && corePeer !== undefined) {
      const fits = satisfiesRange(input.version, corePeer);

      if (fits === false) {
        findings.push({
          severity: 'required',
          code: 'independent-peer-excludes-release',
          package: pkg.name,
          message: `peers on ${CORE_NAME} ${corePeer}, which excludes ${input.version}; the cut does not rewrite independent packages`,
          action: `Widen the peer (for example "${corePeer} || ${peerRange}") in a commit before the cut, then publish a new ${pkg.name} version after the release.`,
        });
      } else if (fits === undefined) {
        findings.push({
          severity: 'warning',
          code: 'peer-range-unreadable',
          package: pkg.name,
          message: `peer range "${corePeer}" on ${CORE_NAME} cannot be evaluated here`,
        });
      }
    }

    for (const [dep, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (!spec.startsWith('workspace:')) {
        continue;
      }

      const resolved = versions.get(dep);

      findings.push({
        severity: 'info',
        code: 'independent-workspace-dependency',
        package: pkg.name,
        message: `packs ${dep}@${resolved ?? '?'} for "${spec}"; publish it only once that version is on the registry`,
      });
    }
  }

  return { currentVersion, version: input.version, kind, packages, findings, fingerprint: fingerprintOf(input.version, packages) };
};

interface RawManifest {
  name: string;
  version: string;
  peerDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
}

const readManifest = (rootDir: string, dir: string): RawManifest =>
  JSON.parse(readFileSync(resolve(rootDir, dir, 'package.json'), 'utf8')) as RawManifest;

const facts = (rootDir: string, pkg: { name: string; dir: string; role: PackageRole }): ManifestFacts => {
  const manifest = readManifest(rootDir, pkg.dir);

  return {
    name: pkg.name,
    dir: pkg.dir,
    role: pkg.role,
    version: manifest.version,
    ...(manifest.peerDependencies ? { peerDependencies: manifest.peerDependencies } : {}),
    ...(manifest.dependencies ? { dependencies: manifest.dependencies } : {}),
  };
};

/**
 * Reads the manifests of `rootDir` for a projection to `version`. A shim's
 * forwarders are compared with its release tag only when the cut lands on the
 * shim's line, the one case where a change publishes it.
 */
export const readProjectionInput = (rootDir: string, version: string): ProjectionInput => ({
  version,
  lockstep: LOCKSTEP_PACKAGES.map(pkg => facts(rootDir, pkg)),
  shims: LEGACY_SHIMS.map(shim => {
    const manifest = facts(rootDir, shim);
    const onLine = lineOf(version) === shim.line && lineOf(manifest.version) === shim.line;

    return { ...manifest, line: shim.line, forwarderChanged: onLine && shimForwarderChanged(rootDir, shim.dir, manifest.version) };
  }),
  independent: INDEPENDENT_PACKAGES.map(pkg => facts(rootDir, pkg)),
});

/** Writes the projection into the manifests below `rootDir` and returns the files it changed. */
export const applyProjection = (rootDir: string, projection: ReleaseProjection): string[] => {
  const written: string[] = [];

  for (const pkg of projection.packages) {
    if (pkg.from === pkg.to && Object.keys(pkg.peers).length === 0) {
      continue;
    }

    const path = resolve(rootDir, pkg.dir, 'package.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as RawManifest & Record<string, unknown>;
    manifest.version = pkg.to;

    for (const [dep, { to }] of Object.entries(pkg.peers)) {
      manifest.peerDependencies = { ...manifest.peerDependencies, [dep]: to };
    }

    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    written.push(pkg.dir === '.' ? 'package.json' : `${pkg.dir}/package.json`);
  }

  return written;
};

/** Findings that block the cut to the projected version. */
export const blockingFindings = (findings: readonly Finding[]): Finding[] =>
  findings.filter(finding => finding.severity === 'error' || finding.severity === 'required');
