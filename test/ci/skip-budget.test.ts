// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let root: string;
const suite = (name: string, skipped: boolean): string =>
  `<testsuite name="${name}" tests="1" failures="0" errors="0" skipped="${Number(skipped)}">
    <testcase classname="a" name="check"><system-out>diagnostic</system-out>${skipped ? '<skipped/>' : ''}</testcase>
  </testsuite>`;
const report = (rows: string[]): string => `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="vitest tests" tests="${rows.length}" failures="0" errors="0">${rows.join('\n')}</testsuites>`;
const valid = report([suite('a.ts', false)]);
const write = (name: string, xml: string): void => writeFileSync(join(root, 'test-results', `${name}.junit.xml`), xml);
const check = (plan?: Record<string, boolean>) =>
  spawnSync(process.execPath, ['scripts/check-skipped-tests.ts', ...(plan ? ['--planned'] : [])], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, EXOJS_JUNIT_REPORTS: JSON.stringify(plan) },
  });

describe('JUnit skip budget CLI', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'exojs-budget-'));
    mkdirSync(join(root, 'scripts'));
    mkdirSync(join(root, 'test-results'));
    copyFileSync('scripts/check-skipped-tests.ts', join(root, 'scripts/check-skipped-tests.ts'));
    writeFileSync(join(root, 'scripts/skipped-tests-baseline.json'), JSON.stringify({ files: { 'a.ts': 1 } }));
  });

  afterEach(() => rmSync(root, { force: true, recursive: true }));

  it.each([
    '<testsuites tests="98">',
    valid.replace('</testsuite>', ''),
    valid.replace('tests="1"', 'tests="2"'),
    valid.replace('skipped="0"', 'skipped="NaN"'),
    valid.replace('skipped="0"', ''),
    valid.replace('</testcase>', '<skipped/></testcase>'),
    valid.replace('skipped="0"', 'skipped="1"'),
    valid + valid,
  ])('refuses incomplete or inconsistent evidence %#', xml => {
    write('unit', xml);
    expect(check()).toMatchObject({ status: 1, stderr: expect.stringContaining('unit.junit.xml') });
  });

  it('requires all and only the planned reports including secondary rows', () => {
    write('unit-perf', valid);
    const plan = { 'unit-perf': false, 'physics-perf': false };
    expect(check(plan)).toMatchObject({ status: 1, stderr: expect.stringContaining('physics-perf') });
    write('physics-perf', valid);
    expect(check(plan).status).toBe(0);
    write('probe', valid);
    expect(check(plan)).toMatchObject({ status: 1, stderr: expect.stringContaining('probe') });
  });

  it('accepts empty affected selections but refuses an empty full lane', () => {
    write('unit', report([]));
    expect(check({ unit: true }).status).toBe(0);
    expect(check({ unit: false }).status).toBe(1);
  });

  it('adds skips across projects and reports, including logged tests', () => {
    write('unit', report([suite('a.ts', true), suite('a.ts', false)]));
    expect(check().status).toBe(0);
    write('webgl', report([suite('a.ts', true)]));
    const result = check();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('2 skipped test(s), budget 1');
    expect(result.stderr).toContain('skipped: check');
  });

  it('fails closed on a malformed allowance', () => {
    write('unit', report([suite('a.ts', true)]));
    writeFileSync(join(root, 'scripts/skipped-tests-baseline.json'), JSON.stringify({ files: { 'a.ts': 'unlimited' } }));
    expect(check().status).toBe(1);
  });
});
