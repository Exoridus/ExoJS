/**
 * Ratchets how many tests a suite run is allowed to skip.
 *
 * A skipped test reports as neither pass nor fail, so it disappears from the
 * summary everyone reads. Every silent-skip defect found so far had the same
 * shape: a `runIf` guard on an environment condition that no lane satisfied, so
 * the test never ran anywhere while the run stayed green - the WeakRef
 * reclamation specs (no `--expose-gc`) and the production-stripping checks (no
 * `dist/` in the unit lane) both sat that way for their whole lifetime. A
 * dynamic `ctx.skip('WebGPU device lost mid-test - ...')` inside a test body is
 * the same class of blind spot, just runtime instead of `runIf` - it counts
 * here exactly like a statically-skipped test.
 *
 * The gate reads EVERY JUnit report under `test-results/*.junit.xml` - not
 * just the unit lane - and compares the summed skips per suite file against
 * `skipped-tests-baseline.json`. Each CI test suite (unit, webgl, webgl-build,
 * webgl-assets, webgl-core, webgpu, webgpu-media, firefox, audio, tilemap,
 * and the build job's `release-dist` project) writes its own JUnit file; a dedicated `skip-budget` CI job downloads all of
 * them into `test-results/` before running this script, so the budget is ONE
 * global number per suite file, not one per lane - a file's runtime skips in
 * the WebGPU lane and its static skips in the unit lane land in the same
 * ledger entry. A file that skips more than its budget fails, and so does a
 * file that skips at all without a recorded budget: a new conditional test has
 * to be a deliberate, reviewed entry.
 *
 * Unlike the typecheck ratchet this one is deliberately one-directional. Skip
 * counts here depend on the environment, not on the tree: the production-
 * stripping checks skip in the unit lane and run in the build lane, so a
 * contributor running only some lanes locally legitimately sees fewer skips
 * than the full CI aggregate records. Undershooting therefore prints a note
 * instead of failing - tightening the budget is a judgement call about
 * whether the lower count describes every lane or just the ones that ran.
 *
 * Outside the contract by design: Firefox WebGPU (informational; it reports its
 * own PASS / UNSUPPORTED HOST / FAIL through `pnpm qualify`), the bench lane,
 * and the verify jobs, none of which run a test suite whose skips could hide a
 * defect in the engine.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const BASELINE_PATH = resolve(REPO_ROOT, 'scripts', 'skipped-tests-baseline.json');
const BASELINE_REL = 'scripts/skipped-tests-baseline.json';
const UPDATE_COMMAND = 'pnpm test:skips:update-baseline';
const UPDATE_BASELINE = process.argv.includes('--update-baseline');
const DEFAULT_REPORT_DIR = 'test-results';
const DEFAULT_REPORT_GLOB = `${DEFAULT_REPORT_DIR}/*.junit.xml`;

const BASELINE_NOTE =
  "Per-file budget of skipped tests, measured as the SUM across every CI test lane (unit + webgl + webgl-build + webgl-assets + webgl-core + webgpu + webgpu-media + firefox + audio + tilemap + the build job), aggregated from each lane's own JUnit report — one global budget, not one per lane. Skipping more than the budget fails `pnpm test:skips`, and so does any skip in a file with no budget — a conditional test (including a runtime `ctx.skip(...)`) must be a reviewed entry, not a quiet default. Skipping fewer only prints a note, because the count depends on which lanes actually ran (a local partial run, or a local `dist/` that unskips the production-stripping checks). Run `pnpm test:skips:update-baseline` against a full set of lane reports to record a change.";

interface Baseline {
  note: string;
  files: Record<string, number>;
}

// A `never` return only ends control flow for the caller when the callee is a
// function declaration or a constant with an explicit type annotation.
type Abort = (message: string) => never;

const fail: Abort = message => {
  console.error(message);
  process.exit(1);
};

/**
 * Explicit report paths from the CLI, or every `*.junit.xml` under
 * `test-results/` sorted for determinism - one file per lane in CI (see the
 * `skip-budget` job), or whichever lanes a local run happened to produce.
 */
const reportPaths = (): string[] => {
  const explicit = process.argv.slice(2).filter(arg => !arg.startsWith('--'));

  if (explicit.length > 0) {
    return explicit.map(arg => resolve(REPO_ROOT, arg));
  }

  const dir = resolve(REPO_ROOT, DEFAULT_REPORT_DIR);

  try {
    return readdirSync(dir)
      .filter(name => name.endsWith('.junit.xml'))
      .sort()
      .map(name => resolve(dir, name));
  } catch {
    return [];
  }
};

const readBaseline = (): Baseline => {
  try {
    const parsed = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')) as Partial<Baseline>;

    if (
      !parsed.files ||
      typeof parsed.files !== 'object' ||
      Array.isArray(parsed.files) ||
      Object.values(parsed.files).some(value => !Number.isSafeInteger(value) || value < 0)
    ) {
      fail(`test:skips: invalid budgets in ${BASELINE_REL}`);
    }

    return { note: parsed.note ?? BASELINE_NOTE, files: parsed.files };
  } catch {
    return fail(`test:skips: cannot read ${BASELINE_REL}`);
  }
};

const writeBaseline = (files: Record<string, number>): void => {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));

  writeFileSync(BASELINE_PATH, `${JSON.stringify({ note: BASELINE_NOTE, files: sorted }, null, 2)}\n`, 'utf8');
};

/** Vitest writes one complete suite per file and one skipped element per skipped case.
 * Check both counts so truncation or a changed reporter cannot silently lower the budget.
 * This job deliberately runs without a dependency install.
 */
const readReport = (path: string, allowEmpty: boolean) => {
  const xml = readFileSync(path, 'utf8').trim();
  const invalid = (reason: string): never => fail(`test:skips: ${path}: ${reason}`);

  const count = (attributes: string, key: 'tests' | 'skipped'): number => {
    const value = Number(new RegExp(`(?:^|\\s)${key}="(\\d+)"`).exec(attributes)?.[1]);

    return Number.isSafeInteger(value) ? value : invalid(`missing or invalid ${key} count`);
  };

  const root = /^(?:<\?xml[^>]*>\s*)?<testsuites\s([^>]*)>([\s\S]*)<\/testsuites>$/.exec(xml);

  if (!root) {
    return invalid('incomplete Vitest JUnit report');
  }

  const total = count(root[1], 'tests');

  if (total === 0 && !allowEmpty) {
    return invalid('empty full test run');
  }

  const skips: Record<string, number> = Object.create(null);
  const names: Record<string, string[]> = Object.create(null);
  let observed = 0;
  let end = 0;
  const body = root[2];

  for (const match of body.matchAll(/<testsuite\s([^>]*)>([\s\S]*?)<\/testsuite>/g)) {
    const [, attributes, cases] = match;
    const file = /\bname="([^"]+)"/.exec(attributes)?.[1];

    if (!file || body.slice(end, match.index).trim() || /<testsuites?\b/.test(cases)) {
      return invalid('malformed suite');
    }

    end = match.index + match[0].length;
    const tests = count(attributes, 'tests');
    const skipped = count(attributes, 'skipped');
    const labels: string[] = [];
    let seen = 0;
    let offset = 0;

    for (const entry of cases.matchAll(/<testcase\s([^>]*)>([\s\S]*?)<\/testcase>/g)) {
      if (cases.slice(offset, entry.index).trim() || /<testcase\b/.test(entry[2])) {
        return invalid(`malformed case in ${file}`);
      }

      offset = entry.index + entry[0].length;
      seen++;

      if (/<skipped\b/.test(entry[2])) {
        labels.push(/\bname="([^"]*)"/.exec(entry[1])?.[1] ?? '(unnamed)');
      }
    }

    if (cases.slice(offset).trim() || seen !== tests || labels.length !== skipped) {
      return invalid(`inconsistent counts in ${file}`);
    }

    observed += seen;

    if (skipped > 0) {
      skips[file] = (skips[file] ?? 0) + skipped;
      (names[file] ??= []).push(...labels);
    }
  }

  if (body.slice(end).trim() || observed !== total) {
    return invalid('inconsistent suite inventory');
  }

  return { skips, names };
};

/** Only an affected selection can legitimately emit an empty report on CI. */
const plannedReports = (paths: readonly string[]): Map<string, boolean> | undefined => {
  if (!process.argv.includes('--planned')) {
    return undefined;
  }

  const expected = JSON.parse(process.env.EXOJS_JUNIT_REPORTS || 'null') as Record<string, boolean> | null;

  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) {
    return fail('test:skips: missing JUnit plan');
  }

  const planned = new Map<string, boolean>();

  for (const [id, allowEmpty] of Object.entries(expected)) {
    if (!/^[\w-]+$/.test(id) || typeof allowEmpty !== 'boolean') {
      fail('test:skips: invalid JUnit plan');
    }

    planned.set(resolve(REPO_ROOT, DEFAULT_REPORT_DIR, `${id}.junit.xml`), allowEmpty);
  }

  for (const path of planned.keys()) {
    if (!paths.includes(path)) {
      fail(`test:skips: missing planned report ${path}`);
    }
  }

  for (const path of paths) {
    if (!planned.has(path)) {
      fail(`test:skips: unexpected report ${path}`);
    }
  }

  return planned;
};

const mergeSkips = (perFile: ReadonlyArray<Record<string, number>>): Record<string, number> => {
  const merged: Record<string, number> = Object.create(null);

  for (const skips of perFile) {
    for (const [name, count] of Object.entries(skips)) {
      merged[name] = (merged[name] ?? 0) + count;
    }
  }

  return merged;
};

const paths = reportPaths();

if (paths.length === 0) {
  fail(
    `test:skips: no JUnit reports found (looked for ${DEFAULT_REPORT_GLOB}). Run one or more lanes with ` +
      `\`--reporter=junit --outputFile.junit=./${DEFAULT_REPORT_DIR}/<lane>.junit.xml\` first, or pass explicit report paths.`,
  );
}

const planned = plannedReports(paths);
const perFileSkips = paths.map(path => readReport(path, planned?.get(path) ?? true));

const actual = mergeSkips(perFileSkips.map(report => report.skips));
const skippedNames = perFileSkips.reduce<Record<string, string[]>>((merged, report) => {
  for (const [file, names] of Object.entries(report.names)) {
    (merged[file] ??= []).push(...names);
  }

  return merged;
}, Object.create(null));

if (UPDATE_BASELINE) {
  writeBaseline(actual);

  const total = Object.values(actual).reduce((sum, count) => sum + count, 0);

  console.log(
    `test:skips: baseline written to ${BASELINE_REL} — ${total} skipped test(s) across ${Object.keys(actual).length} file(s), ` +
      `aggregated from ${paths.length} JUnit report(s). Commit it.`,
  );
  process.exit(0);
}

const baseline = readBaseline();
const regressions: Array<{ file: string; budget: number; actual: number }> = [];
const improvements: Array<{ file: string; budget: number; actual: number }> = [];

for (const [file, count] of Object.entries(actual)) {
  const budget = Object.hasOwn(baseline.files, file) ? baseline.files[file] : 0;

  if (count > budget) {
    regressions.push({ file, budget, actual: count });
  }
}

for (const [file, budget] of Object.entries(baseline.files)) {
  const count = actual[file] ?? 0;

  if (count < budget) {
    improvements.push({ file, budget, actual: count });
  }
}

if (regressions.length > 0) {
  for (const { file, budget, actual: count } of regressions.sort((a, b) => a.file.localeCompare(b.file))) {
    const reason = budget === 0 ? 'no recorded budget' : `budget ${budget}`;

    console.error(`  ${file}: ${count} skipped test(s), ${reason}.`);

    for (const name of [...new Set(skippedNames[file] ?? [])].slice(0, 5)) {
      console.error(`    skipped: ${name}`);
    }
  }

  fail(
    `test:skips: ${regressions.length} file(s) skip more tests than recorded in ${BASELINE_REL}. ` +
      `A skipped test verifies nothing — make it run, or record the budget with \`${UPDATE_COMMAND}\` and say why in review.`,
  );
}

for (const { file, budget, actual: count } of improvements.sort((a, b) => a.file.localeCompare(b.file))) {
  console.log(
    `  ${file}: ${count} skipped test(s), budget ${budget} — fewer than recorded (environment-dependent; tighten with \`${UPDATE_COMMAND}\` if this is the CI lane).`,
  );
}

const total = Object.values(actual).reduce((sum, count) => sum + count, 0);

console.log(
  `test:skips: ${total} skipped test(s) across ${Object.keys(actual).length} file(s), aggregated from ${paths.length} JUnit report(s), all within budget.`,
);
