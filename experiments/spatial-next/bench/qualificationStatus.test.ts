import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import { correctnessExitCode } from './qualificationStatus';

assert.equal(correctnessExitCode({ webgl2: { allPassed: true }, webgpu: { allPassed: true } }), 0);

for (const reports of [undefined, {}, { webgl2: { allPassed: true } }, { webgl2: { allPassed: true }, webgpu: { allPassed: false } }]) {
  assert.equal(correctnessExitCode(reports), 1);
}

const moduleUrl = new URL('./qualificationStatus.ts', import.meta.url).href;
const child = spawnSync(
  process.execPath,
  [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `import { correctnessExitCode } from ${JSON.stringify(moduleUrl)};
   process.exitCode = correctnessExitCode({ webgl2: { allPassed: false }, webgpu: { allPassed: true } });`,
  ],
  { encoding: 'utf8' },
);
assert.equal(child.status, 1, child.stderr);
console.log('PASS qualification exit status propagates failed backend checks');
