/**
 * Validates every published benchmark profile under
 * `packages/exojs-bench/results/`.
 *
 * The published comparison pages are generated from these files, so a number in
 * one of them is a public claim about how ExoJS performs against other
 * libraries. The only thing standing between that claim and a plausible-looking
 * number somebody typed is this gate: a profile has to carry a schema version
 * this repository understands, enough separate runs behind every number to
 * support a ratio, a provenance block per run complete enough that a reader
 * could reproduce it, arms that were actually installed, one engine version
 * across every stamp, and a signature that recomputes from the file's own
 * contents.
 *
 * The signature is what makes a hand-edited value fail. It is not an
 * authenticity proof - anyone holding the repository can recompute it - but it
 * cannot be produced by editing a file, only by running the harness, which is
 * the property the gate needs: every published number reaches the file through
 * a measurement.
 *
 * An empty directory passes. A profile is measured on one machine and committed
 * deliberately; having none is a state, not a defect.
 *
 * Run with no arguments to check the committed directory, or pass a directory
 * to check somewhere else.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  isProfileSlug,
  RELEASE_PROFILE_SCHEMA_VERSION,
  SUPPORTED_BENCH_PROFILE_SCHEMA_VERSIONS,
} from '../packages/exojs-bench/src/profile/schema.ts';
import { computeProfileSignature, PROFILE_SIGNATURE_ALGORITHM } from '../packages/exojs-bench/src/profile/signature.ts';
import { scenariosFor } from '../packages/exojs-bench/src/suite/catalog.ts';
import { readReleaseBenchmark } from '../packages/exojs-bench/src/unified/release-result.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..');

/** Where the committed profiles live. */
const RESULTS_DIR = join(REPO_ROOT, 'packages', 'exojs-bench', 'results');

/** Version an arm carries when its manifest could not be resolved during the run. */
const NOT_INSTALLED = 'not-installed';

/**
 * Packages released in lockstep with the engine, whose arm version must equal the
 * profile's. Physics is measured as the `@codexo/exojs/physics/2d` subpath of Core;
 * profiles recorded before it moved into Core name the retired package.
 */
const LOCKSTEP_ARMS = new Set(['@codexo/exojs', '@codexo/exojs/physics', '@codexo/exojs/physics/2d', '@codexo/exojs-physics']);

/**
 * Separate harness runs a published profile must pool.
 *
 * Two runs of identical code on one idle machine move a cell's median far
 * enough to reverse which arm it favours, so a ratio drawn from one run is not
 * a measurement of the libraries. Three is the smallest number that yields a
 * median rather than a midpoint and lets a cell's verdict be confirmed against
 * every run independently.
 */
const MINIMUM_RUNS = 3;

/** A record with unknown field types, the shape every check reads its subject as. */
type Fields = Record<string, unknown>;

const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** True for a value that is present and carries content - the bar every provenance field has to clear. */
const isFilled = (value: unknown): boolean => {
  if (typeof value === 'string') {
    return value.trim().length > 0;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value);
  }

  if (Array.isArray(value)) {
    return value.length > 0;
  }

  return typeof value === 'boolean' || isRecord(value);
};

/** Report every named field of `subject` that is missing or empty. */
const missingFields = (subject: unknown, fields: readonly string[], where: string): string[] => {
  if (!isRecord(subject)) {
    return [`${where} is missing`];
  }

  return fields.filter(field => !isFilled(subject[field])).map(field => `${where}.${field} is missing or empty`);
};

// `flags` is deliberately absent: a browser that takes no launch arguments
// records an empty set, and demanding content there would push a run into
// claiming flags it never passed.
/** First schema version whose rendering stamps record the clock their session read on. */
const RENDERING_CLOCK_SINCE = 7;

const RENDERING_STAMP_FIELDS = [
  'backend',
  'adapter',
  'browser',
  'browserVersion',
  'os',
  'platformVersion',
  'prerelease',
  'headless',
  'software',
  'engineVersion',
  'timestamp',
] as const;

/** How a stamp may say its pre-release status was established. */
const PRERELEASE_SOURCES = new Set(['detected', 'declared', 'assumed-stable']);

/**
 * How a stamp may say its platform version was established.
 *
 * `undetermined` is deliberately absent. It is a legitimate state for a run
 * artifact, but a published profile's file name carries the version, so a file
 * whose stamps establish none is claiming a version nothing behind it supports.
 */
const PLATFORM_VERSION_SOURCES = new Set(['detected', 'declared']);

/** Major versions a stamp or profile may claim; wider than any shipping platform, narrow enough to catch a typo or a whole version string. */
const PLATFORM_MAJOR_RANGE = { minimum: 1, maximum: 99 };

const isPlausibleMajor = (value: unknown): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= PLATFORM_MAJOR_RANGE.minimum && value <= PLATFORM_MAJOR_RANGE.maximum;

/**
 * The platform version behind the file name has to name a version, say how it
 * was arrived at, and rest on something a reader can check.
 */
const checkPlatformVersion = (stamp: unknown, where: string, problems: string[]): void => {
  if (!isRecord(stamp)) {
    return;
  }

  const version = stamp['platformVersion'];

  if (!isRecord(version)) {
    return;
  }

  if (!isPlausibleMajor(version['major'])) {
    problems.push(
      `${where}.platformVersion.major is ${JSON.stringify(version['major'])}, which is not a plausible operating-system major version (${String(PLATFORM_MAJOR_RANGE.minimum)} to ${String(PLATFORM_MAJOR_RANGE.maximum)})`,
    );
  }

  if (typeof version['source'] !== 'string' || !PLATFORM_VERSION_SOURCES.has(version['source'])) {
    problems.push(
      `${where}.platformVersion.source is ${JSON.stringify(version['source'])}, which does not say how the version was established (expected one of ${[...PLATFORM_VERSION_SOURCES].join(', ')})`,
    );
  }

  if (typeof version['evidence'] !== 'string' || version['evidence'].trim().length === 0) {
    problems.push(
      `${where}.platformVersion.evidence is missing or empty, so the version in the file name rests on nothing a reader can check`,
    );
  }
};

/** A pre-release stamp is only worth anything if it says how it was arrived at; a bare boolean would let an unestablished status read as a stable platform. */
const checkPrereleaseShape = (prerelease: unknown, where: string, problems: string[]): void => {
  if (!isRecord(prerelease)) {
    return;
  }

  if (typeof prerelease['value'] !== 'boolean') {
    problems.push(`${where}.value is missing or is not a boolean`);
  }

  if (typeof prerelease['source'] !== 'string' || !PRERELEASE_SOURCES.has(prerelease['source'])) {
    problems.push(
      `${where}.source is ${JSON.stringify(prerelease['source'])}, which does not say how the status was established (expected one of ${[...PRERELEASE_SOURCES].join(', ')})`,
    );
  }

  if (typeof prerelease['evidence'] !== 'string' || prerelease['evidence'].trim().length === 0) {
    problems.push(`${where}.evidence is missing or empty, so the status rests on nothing a reader can check`);
  }
};

/**
 * The rendering-stamp fields a presence check cannot express.
 *
 * `flags` is legitimately empty under a browser that takes no launch arguments,
 * so it is checked for being a list rather than for content; `prerelease` and
 * `platformVersion` each carry a value that only means something together with
 * the source and evidence beside it.
 */
const checkRenderingStampShape = (stamp: unknown, where: string, problems: string[]): void => {
  if (!isRecord(stamp)) {
    return;
  }

  if (!Array.isArray(stamp['flags'])) {
    problems.push(`${where}.flags is missing or is not a list of launch flags`);
  }

  checkPrereleaseShape(stamp['prerelease'], `${where}.prerelease`, problems);
  checkPlatformVersion(stamp, where, problems);
};

const PHYSICS_STAMP_FIELDS = [
  'browser',
  'browserVersion',
  'host',
  'prerelease',
  'fixedDelta',
  'clock',
  'caveats',
  'engineVersion',
  'timestamp',
] as const;
const HOST_FIELDS = ['cpu', 'cpuCount', 'os', 'platformVersion', 'arch'] as const;
const PROFILE_FIELDS = ['slug', 'gpu', 'os', 'browser', 'platform', 'engineVersion', 'measuredAt', 'runs'] as const;
const PLATFORM_FIELDS = ['name', 'version', 'versionSource', 'prerelease'] as const;

/** Fields every published row of a version 7 document carries; see {@link ROW_FIELDS_SINCE}. */
const ROW_FIELDS = ['archetype', 'category', 'count', 'loadId', 'unit', 'primary', 'cells'] as const;

/** Fields every published cell of a version 7 document carries. */
const CELL_FIELDS = ['competitor', 'referenceMs', 'competitorMs', 'verdict', 'timer'] as const;

/**
 * First schema version whose rows state their load and whose cells state what
 * the clock established about them.
 *
 * Checked rather than assumed: the fields are produced by the aggregation stage,
 * and a stage that silently stopped emitting one would publish a document whose
 * loads the page cannot tell apart and whose comparisons carry no timer
 * qualification - which reads exactly like a document that was never meant to.
 */
const ROW_FIELDS_SINCE = 7;

/**
 * Cells the `reference` plan selects for one domain, as `archetype/loadId`.
 */
const referencePlanOf = (domain: 'rendering' | 'physics'): ReadonlySet<string> =>
  new Set(
    scenariosFor(domain).flatMap(scenario =>
      scenario.loads.filter(load => load.reference).map(load => `${scenario.scenarioId}/${load.loadId}`),
    ),
  );

/**
 * A published profile has to be a `reference` run. The `full` suite adds the
 * development rungs and the ExoJS-internal probes, whose competitor arms render
 * some other scene - publishing them would put a comparison on the page that was
 * never one. Nothing else in this gate can tell the two suites apart: both carry
 * the same shape, the same provenance and a signature that recomputes, because
 * both were measured rather than typed.
 *
 * Only the extra rows fail. A profile may hold fewer cells than the plan - an arm
 * that refused a scenario leaves a gap, and that is a measurement outcome.
 */
const checkReferencePlan = (domain: 'rendering' | 'physics', section: unknown, where: string, problems: string[]): void => {
  const rows = isRecord(section) ? section['rows'] : undefined;

  if (!Array.isArray(rows)) {
    return;
  }

  const plan = referencePlanOf(domain);

  for (const [index, row] of rows.entries()) {
    if (!isRecord(row)) {
      continue;
    }

    const archetype = row['archetype'];
    const loadId = row['loadId'];

    if (typeof archetype !== 'string' || typeof loadId !== 'string') {
      continue;
    }

    if (!plan.has(`${archetype}/${loadId}`)) {
      problems.push(
        `${where}.rows[${String(index)}] publishes '${archetype}/${loadId}', which the reference plan does not select - this looks like a 'full' run`,
      );
    }
  }
};

/** Every row and cell of one published section carries the fields its schema version promises. */
const checkModelRows = (section: unknown, where: string, problems: string[]): void => {
  const rows = isRecord(section) ? section['rows'] : undefined;

  if (!Array.isArray(rows)) {
    problems.push(`${where}.rows is missing`);

    return;
  }

  for (const [index, row] of rows.entries()) {
    problems.push(...missingFields(row, [...ROW_FIELDS], `${where}.rows[${String(index)}]`));

    const cells = isRecord(row) ? row['cells'] : undefined;

    if (!Array.isArray(cells)) {
      continue;
    }

    for (const [cellIndex, cell] of cells.entries()) {
      problems.push(...missingFields(cell, [...CELL_FIELDS], `${where}.rows[${String(index)}].cells[${String(cellIndex)}]`));
    }
  }
};

/**
 * The operating system the file name claims.
 *
 * The slug is checked against it rather than merely alongside it: the name is
 * the only thing that decides which file a re-measurement overwrites, so a
 * profile whose declared platform and file name disagree would publish one
 * machine's numbers under another platform's heading.
 */
const checkProfilePlatform = (platform: unknown, os: unknown, problems: string[]): void => {
  if (!isRecord(platform)) {
    return;
  }

  problems.push(...missingFields(platform, [...PLATFORM_FIELDS], 'profile.platform'));

  if (!isPlausibleMajor(platform['version'])) {
    problems.push(
      `profile.platform.version is ${JSON.stringify(platform['version'])}, which is not a plausible operating-system major version (${String(PLATFORM_MAJOR_RANGE.minimum)} to ${String(PLATFORM_MAJOR_RANGE.maximum)})`,
    );
  }

  if (typeof platform['versionSource'] !== 'string' || !PLATFORM_VERSION_SOURCES.has(platform['versionSource'])) {
    problems.push(
      `profile.platform.versionSource is ${JSON.stringify(platform['versionSource'])}, which does not say how the version was established (expected one of ${[...PLATFORM_VERSION_SOURCES].join(', ')})`,
    );
  }

  if (typeof platform['prerelease'] !== 'boolean') {
    problems.push('profile.platform.prerelease is missing or is not a boolean');
  }

  const expected = `${String(platform['name'])}-${String(platform['version'])}${platform['prerelease'] === true ? '-beta' : ''}`;

  if (typeof os === 'string' && os !== expected) {
    problems.push(
      `profile.os '${os}' does not spell out profile.platform ('${expected}'), so the file name claims a platform the document does not describe`,
    );
  }
};

/** Collect the arm entries of one domain, reporting any that has no usable version behind it. */
const checkLibraries = (domain: Fields, where: string, problems: string[]): Fields[] => {
  const libraries = domain['libraries'];

  if (!Array.isArray(libraries) || libraries.length === 0) {
    problems.push(`${where}.libraries is missing or empty`);

    return [];
  }

  const entries = libraries.filter(isRecord);

  for (const [index, library] of entries.entries()) {
    problems.push(...missingFields(library, ['name', 'version'], `${where}.libraries[${String(index)}]`));

    if (library['version'] === NOT_INSTALLED) {
      problems.push(`${where}.libraries[${String(index)}] (${String(library['name'])}) was not installed when the run was measured`);
    }
  }

  return entries;
};

const hex = (value: unknown, digits: number): boolean => typeof value === 'string' && value.length === digits && /^[a-f0-9]+$/.test(value);

const bounded = (value: unknown, min: number, max: number): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

const checkRelease = (document: Fields, profile: Fields, problems: string[]): void => {
  const qualification = document['qualification'];

  if (!isRecord(qualification)) {
    problems.push('qualification is missing from the release profile');

    return;
  }

  const tag = qualification['tag'];
  const execution = qualification['execution'];
  const source = isRecord(execution) ? execution['source'] : undefined;
  const runtime = isRecord(execution) ? execution['runtime'] : undefined;

  if (typeof tag !== 'string' || !/^v\d+\.\d+\.\d+$/.test(tag) || tag !== `v${String(profile['engineVersion'])}`) {
    problems.push('qualification.tag does not identify the measured release version');
  }

  if (
    !isRecord(source) ||
    !hex(source['commit'], 40) ||
    !hex(source['tree'], 40) ||
    source['dirty'] !== false ||
    !hex(source['trackedDiffSha256'], 64) ||
    !hex(source['workspaceLockSha256'], 64) ||
    !String(profile['slug']).endsWith(`-${String(tag).replaceAll('.', '-')}-${String(source['commit']).slice(0, 12)}`)
  ) {
    problems.push('qualification execution lacks a clean source identity matching the profile slug');
  }

  if (
    !isRecord(runtime) ||
    runtime['kind'] !== 'production-esm' ||
    !hex(runtime['fingerprintSha256'], 64) ||
    !hex(runtime['workloadSha256'], 64)
  ) {
    problems.push('qualification execution lacks a production ESM fingerprint');
  }

  problems.push(...missingFields(qualification, ['gpu', 'driver', 'power'], 'qualification'));
  const policy = qualification['loadPolicy'];
  const idle = isRecord(policy) ? policy['idle'] : undefined;

  if (
    !isRecord(policy) ||
    !bounded(policy['stabilityMs'], 10_000, 120_000) ||
    !bounded(policy['retries'], 0, 2) ||
    !isRecord(idle) ||
    !bounded(idle['cpu'], 0, 30) ||
    !bounded(idle['gpu'], 0, 30) ||
    (policy['idleTimeoutMs'] !== null && !bounded(policy['idleTimeoutMs'], 1000, 2_147_483_647)) ||
    policy['measurement'] !== 'coverage-only'
  ) {
    problems.push('qualification has an invalid load policy');
  }

  const protocols = qualification['protocols'];
  const evidence = qualification['evidence'];

  if (
    !isRecord(protocols) ||
    !hex(protocols['rendering'], 16) ||
    !hex(protocols['physics'], 16) ||
    !hex(protocols['competitive'], 64) ||
    !Array.isArray(evidence) ||
    evidence.length !== Number(profile['runs']) * 3 ||
    !evidence.every(entry => isRecord(entry) && hex(entry['resultSha256'], 64) && hex(entry['loadSha256'], 64)) ||
    !bounded(qualification['contaminatedAttempts'], 0, Number(profile['runs']) * 6)
  ) {
    problems.push('qualification lacks complete protocols or per-attempt evidence');
  }

  if (!isRecord(document['rendering']) || !isRecord(document['physics'])) {
    problems.push('a release profile requires both rendering and physics evidence');
  }
};

/** Every problem one profile has, including its integrity digest and file identity. */
export const validateBenchProfile = (document: unknown, path: string): string[] => {
  const problems: string[] = [];

  if (!isRecord(document)) {
    return ['is not a JSON object'];
  }

  const version = document['schemaVersion'];

  if (typeof version !== 'number' || !SUPPORTED_BENCH_PROFILE_SCHEMA_VERSIONS.includes(version)) {
    // Every check below reads fields whose meaning is defined by the schema
    // version, so an unknown one stops here rather than reporting the fields it
    // cannot interpret as missing.
    return [
      `has schema version ${JSON.stringify(version)}, which this repository does not understand (supported: ${SUPPORTED_BENCH_PROFILE_SCHEMA_VERSIONS.join(', ')})`,
    ];
  }

  const profile = document['profile'];

  problems.push(...missingFields(profile, [...PROFILE_FIELDS], 'profile'));

  if (version === RELEASE_PROFILE_SCHEMA_VERSION && isRecord(profile)) {
    checkRelease(document, profile, problems);
  } else if (document['qualification'] !== undefined) {
    problems.push('qualification requires the release profile schema');
  }

  checkProfilePlatform(isRecord(profile) ? profile['platform'] : undefined, isRecord(profile) ? profile['os'] : undefined, problems);

  const slug = isRecord(profile) ? profile['slug'] : undefined;

  if (typeof slug === 'string' && !isProfileSlug(slug)) {
    problems.push(`profile.slug '${slug}' is not a lowercase hyphenated slug`);
  }

  if (typeof slug === 'string' && slug !== basename(path, extname(path))) {
    problems.push(`profile.slug '${slug}' does not match the file name, so a re-measurement of that machine would not overwrite this file`);
  }

  const declaredRuns = isRecord(profile) ? profile['runs'] : undefined;

  if (typeof declaredRuns === 'number' && (!Number.isInteger(declaredRuns) || declaredRuns < MINIMUM_RUNS)) {
    problems.push(
      `pools ${String(declaredRuns)} run(s), but a published profile needs at least ${String(MINIMUM_RUNS)}: a ratio drawn from fewer cannot be told apart from the harness's own run-to-run noise`,
    );
  }

  /** Every domain declares the same run count as the profile, or its numbers speak for a different amount of evidence. */
  const checkRunCount = (runs: unknown, where: string): unknown[] => {
    if (!Array.isArray(runs) || runs.length === 0) {
      problems.push(`${where} is missing or empty`);

      return [];
    }

    if (typeof declaredRuns === 'number' && runs.length !== declaredRuns) {
      problems.push(`${where} holds ${String(runs.length)} run(s) but profile.runs declares ${String(declaredRuns)}`);
    }

    return runs;
  };

  const rendering = document['rendering'];
  const physics = document['physics'];

  if (rendering === undefined && physics === undefined) {
    problems.push('carries neither a rendering nor a physics domain');
  }

  const engineVersions = new Set<string>();
  const armVersions: Fields[] = [];

  if (rendering !== undefined) {
    if (!isRecord(rendering)) {
      problems.push('rendering is not an object');
    } else {
      for (const [run, entry] of checkRunCount(rendering['runs'], 'rendering.runs').entries()) {
        const stamps = isRecord(entry) ? entry['provenance'] : undefined;

        if (!Array.isArray(stamps) || stamps.length === 0) {
          problems.push(`rendering.runs[${String(run)}].provenance is missing or empty`);

          continue;
        }

        for (const [index, stamp] of stamps.entries()) {
          const where = `rendering.runs[${String(run)}].provenance[${String(index)}]`;

          problems.push(...missingFields(stamp, [...RENDERING_STAMP_FIELDS], where));
          checkRenderingStampShape(stamp, where, problems);

          if (
            version === RELEASE_PROFILE_SCHEMA_VERSION &&
            isRecord(stamp) &&
            (stamp['software'] !== false ||
              stamp['browser'] !== 'chromium' ||
              !isRecord(stamp['clock']) ||
              stamp['clock']['crossOriginIsolated'] !== true)
          ) {
            problems.push(`${where} does not identify hardware Chromium rendering with an isolated clock`);
          }

          if (version >= RENDERING_CLOCK_SINCE && isRecord(stamp) && !('clock' in stamp)) {
            problems.push(`${where}.clock is missing, so nothing states what the page's clock resolved to`);
          }

          if (isRecord(stamp) && typeof stamp['engineVersion'] === 'string') {
            engineVersions.add(stamp['engineVersion']);
          }
        }
      }

      if (!Array.isArray(rendering['backends']) || rendering['backends'].length === 0) {
        problems.push('rendering.backends is missing or empty');
      } else if (version >= ROW_FIELDS_SINCE) {
        for (const [index, block] of rendering['backends'].entries()) {
          const sections = isRecord(block) ? block['sections'] : undefined;

          for (const [sectionIndex, section] of (Array.isArray(sections) ? sections : []).entries()) {
            const sectionWhere = `rendering.backends[${String(index)}].sections[${String(sectionIndex)}]`;

            checkModelRows(section, sectionWhere, problems);
            checkReferencePlan('rendering', section, sectionWhere, problems);
          }
        }
      }

      armVersions.push(...checkLibraries(rendering, 'rendering', problems));
    }
  }

  if (physics !== undefined) {
    if (!isRecord(physics)) {
      problems.push('physics is not an object');
    } else {
      for (const [run, stamp] of checkRunCount(physics['runs'], 'physics.runs').entries()) {
        problems.push(...missingFields(stamp, [...PHYSICS_STAMP_FIELDS], `physics.runs[${String(run)}]`));

        if (isRecord(stamp)) {
          problems.push(...missingFields(stamp['host'], [...HOST_FIELDS], `physics.runs[${String(run)}].host`));
          checkPlatformVersion(stamp['host'], `physics.runs[${String(run)}].host`, problems);
          checkPrereleaseShape(stamp['prerelease'], `physics.runs[${String(run)}].prerelease`, problems);

          if (typeof stamp['engineVersion'] === 'string') {
            engineVersions.add(stamp['engineVersion']);
          }
        }
      }

      if (!isRecord(physics['section'])) {
        problems.push('physics.section is missing');
      } else if (version >= ROW_FIELDS_SINCE) {
        checkModelRows(physics['section'], 'physics.section', problems);
        checkReferencePlan('physics', physics['section'], 'physics.section', problems);
      }

      armVersions.push(...checkLibraries(physics, 'physics', problems));
    }
  }

  const declared = isRecord(profile) ? profile['engineVersion'] : undefined;

  if (engineVersions.size > 1) {
    problems.push(`stamps disagree on the engine version (${[...engineVersions].sort().join(', ')})`);
  } else if (typeof declared === 'string' && engineVersions.size === 1 && !engineVersions.has(declared)) {
    problems.push(`profile.engineVersion '${declared}' is not the version the stamps carry (${[...engineVersions][0]!})`);
  }

  for (const arm of armVersions) {
    const name = arm['name'];

    if (typeof name === 'string' && LOCKSTEP_ARMS.has(name) && typeof declared === 'string' && arm['version'] !== declared) {
      problems.push(`arm '${name}' is at ${String(arm['version'])} but the profile declares engine version ${declared}`);
    }
  }

  const signature = document['signature'];

  if (!isRecord(signature) || signature['algorithm'] !== PROFILE_SIGNATURE_ALGORITHM || typeof signature['value'] !== 'string') {
    problems.push('has no harness signature');
  } else if (signature['value'] !== computeProfileSignature(document)) {
    problems.push(
      'does not match its harness signature: its contents were changed after the run that wrote it, or were never written by bench:compare',
    );
  }

  return problems;
};

const checkProfile = (path: string): string[] => {
  try {
    return validateBenchProfile(JSON.parse(readFileSync(path, 'utf8')), path);
  } catch (error: unknown) {
    return [`is not valid JSON (${error instanceof Error ? error.message : String(error)})`];
  }
};

const main = (): void => {
  const directory = resolve(process.argv[2] ?? RESULTS_DIR);
  const entries =
    statSync(directory, { throwIfNoEntry: false })?.isDirectory() === true
      ? readdirSync(directory)
          .filter(name => name.endsWith('.json'))
          .sort()
      : [];
  let failed = 0;

  for (const name of entries) {
    const path = join(directory, name);
    let problems: readonly string[];

    if (name === 'release.json') {
      try {
        readReleaseBenchmark(JSON.parse(readFileSync(path, 'utf8')) as unknown);
        problems = [];
      } catch (error) {
        problems = [String(error)];
      }
    } else {
      problems = checkProfile(path);
    }

    if (problems.length === 0) {
      console.log(`verify-bench-results: ${name} OK`);

      continue;
    }

    failed++;

    for (const problem of problems) {
      console.error(`verify-bench-results: ${name} ${problem}`);
    }
  }

  if (failed > 0) {
    console.error(`verify-bench-results: ${String(failed)} of ${String(entries.length)} profile(s) rejected.`);
    process.exitCode = 1;
  } else {
    console.log(`verify-bench-results: ${String(entries.length)} profile(s) checked, all valid.`);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
