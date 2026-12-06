import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { verifyNativeBasisArtifacts } from './lib/native-basis-artifacts.ts';

const { values } = parseArgs({ options: { output: { type: 'string', default: '.workspace/native-basis-package' } } });
const output = resolve(values.output);
const workspace = resolve('.workspace');
const standalone = resolve('.workspace/native-basis-dist');

if (!output.startsWith(workspace + sep) || output === standalone || output.startsWith(standalone + sep)) {
  throw new Error('The review package must have its own directory below .workspace.');
}

const marker = resolve(output, 'native-basis-qualification.json');

if (existsSync(output) && !existsSync(marker)) {
  throw new Error('Refusing to overwrite a directory not owned by this qualification builder.');
}

if (process.env.EXOJS_SKIP_DIST_CHECK === '1') {
  throw new Error('The native review package requires a real distribution freshness check.');
}

execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { stdio: 'inherit' });
execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-native-basis-candidate.ts'], { stdio: 'inherit' });
mkdirSync(output, { recursive: true });
writeFileSync(
  marker,
  `${JSON.stringify({ productionDefaultChanged: false, publishable: false, artifactAuditPassed: false, status: 'building' }, null, 2)}\n`,
);
const destination = resolve(output, 'dist');
rmSync(destination, { recursive: true, force: true });
cpSync('dist', destination, { recursive: true });

for (const path of ['basis', 'esm/assets/factories/basis']) {
  const directory = resolve(destination, path);
  cpSync('.workspace/native-basis-dist/ktx2.worker.js', resolve(directory, 'ktx2.worker.js'));
  rmSync(resolve(directory, 'basis_transcoder.wasm'), { force: true });
  cpSync('.workspace/native-basis-dist/notices', resolve(directory, 'notices'), { recursive: true });
}

const audit = verifyNativeBasisArtifacts(destination, { javaScript: 'basis-workers' });
const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as Record<string, unknown>;
manifest.version = `${String(manifest.version)}-native-basis.0`;
manifest.private = true;
delete manifest.scripts;
delete manifest.devDependencies;
delete manifest.devEngines;
delete manifest.packageManager;
writeFileSync(resolve(output, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

for (const file of ['LICENSE', 'README.md', 'CHANGELOG.md']) {
  cpSync(file, resolve(output, file));
}

writeFileSync(
  marker,
  `${JSON.stringify(
    {
      productionDefaultChanged: false,
      publishable: false,
      artifactAuditPassed: true,
      status: 'artifact-audited; rendering qualification pending',
      method: 'Fresh ordinary engine build, same automatic worker URLs, native worker substituted only in this isolated package.',
      audit,
      sourceStamp: JSON.parse(readFileSync('dist/source-stamp.json', 'utf8')) as unknown,
      provenance: {
        commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0,
        nativeWorkerSha256: createHash('sha256')
          .update(readFileSync(resolve(standalone, 'ktx2.worker.js')))
          .digest('hex'),
        engineBundleSha256: createHash('sha256')
          .update(readFileSync(resolve(destination, 'exo.esm.js')))
          .digest('hex'),
        referenceWasmSha256: createHash('sha256').update(readFileSync('dist/basis/basis_transcoder.wasm')).digest('hex'),
      },
    },
    null,
    2,
  )}\n`,
);
console.info(`Private native Basis review package: ${output}`);
