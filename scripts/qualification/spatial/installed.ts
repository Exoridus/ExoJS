/** Spatial installed-package identity, declaration, dimensionality and lifecycle smoke. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { createConsumerProject, packPackage, run } from '../../release/external-consumers.ts';
import { SPATIAL_INSTALLED_RUNTIME as runtime, SPATIAL_INSTALLED_TYPES as source } from './consumer-fixtures.ts';

const { values } = parseArgs({ options: { output: { type: 'string' }, candidate: { type: 'string', default: process.cwd() } } });
assert(values.output !== undefined, 'Provide --output <new evidence directory>.');
const root = resolve(values.candidate);
const output = resolve(values.output);
assert(!existsSync(output), 'Choose a new evidence directory; previous attempts are preserved.');
mkdirSync(output, { recursive: true });
const report: Record<string, unknown> = { status: 'running', checks: [] };
let consumer: string | null = null;

try {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
  report['head'] = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const tarball = packPackage(root, output);
  report['tarball'] = { path: tarball, sha256: createHash('sha256').update(readFileSync(tarball)).digest('hex') };
  const installed = createConsumerProject([tarball]);
  consumer = installed.dir;
  const checks: Array<{ name: string; ok: boolean; detail?: string }> = [installed.install];
  report['checks'] = checks;
  assert(installed.install.ok, installed.install.detail);
  writeFileSync(join(consumer, 'consumer.ts'), source);
  writeFileSync(join(output, 'consumer.ts.txt'), source);
  writeFileSync(join(consumer, 'runtime.mjs'), runtime);
  writeFileSync(join(output, 'runtime.mjs.txt'), runtime);
  const tsc = resolve(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc');

  for (const resolution of ['Bundler', 'NodeNext'] as const) {
    const config = {
      compilerOptions: {
        target: 'ES2023',
        module: resolution === 'Bundler' ? 'ESNext' : 'NodeNext',
        moduleResolution: resolution,
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        lib: ['ES2023', 'DOM', 'DOM.Iterable'],
        types: [],
      },
      files: ['consumer.ts'],
    };
    writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify(config));
    const result = run(process.execPath, [tsc, '-p', 'tsconfig.json'], consumer);
    writeFileSync(join(output, `types-${resolution}.log`), result.output);
    checks.push({
      name: `installed declarations (${resolution}, strict, skipLibCheck=false)`,
      ok: result.code === 0,
      detail: result.output,
    });
  }

  const executed = run(process.execPath, ['runtime.mjs'], consumer);
  checks.push({ name: 'installed ESM runtime and lifecycle', ok: executed.code === 0, detail: executed.output });
  writeFileSync(join(output, 'runtime.log'), executed.output);
  report['status'] = checks.every(check => check.ok) ? 'passed' : 'failed';
} catch (error) {
  report['status'] = 'failed';
  report['error'] = error instanceof Error ? error.message : String(error);
} finally {
  if (consumer !== null) {
    rmSync(consumer, { recursive: true, force: true });
  }

  writeFileSync(join(output, 'installed.json'), JSON.stringify(report, null, 2));

  if (report['status'] !== 'passed') {
    process.exitCode = 1;
  }

  console.log(`${String(report['status'])}: ${output}`);
}
