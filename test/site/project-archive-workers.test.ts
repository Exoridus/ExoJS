// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

import ts from 'typescript';
import { afterEach, expect, it } from 'vitest';

import { exportProjectArchive, importProjectArchive } from '../../site/src/lib/project-archive';
import { createProject } from '../../site/src/lib/project-files';

const directories: string[] = [];
const buildPackageRoot = resolve('packages/exojs-build');
const buildPackage = JSON.parse(readFileSync(join(buildPackageRoot, 'package.json'), 'utf8')) as { version: string };
const viteClient = join(dirname(createRequire(import.meta.resolve('vitest/package.json')).resolve('vite/package.json')), 'client.d.ts');
// Reuse an authored Worker and its real dependency instead of maintaining an
// executable module in a string. The export checks own its two compiler contexts.
const workerSource = readFileSync(new URL('../../examples/tilemap/worker-streamed-terrain.worker.ts', import.meta.url), 'utf8');
const noiseSource = readFileSync(new URL('../../examples/shared/terrain-noise.ts', import.meta.url), 'utf8');

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const fixture = async (extension: 'ts' | 'js' = 'ts', sources: Record<string, string> = {}) => {
  const workerPath = `tilemap/worker-streamed-terrain.worker.${extension}`;
  const original = createProject({
    name: 'Worker export fixture',
    engine: { versionId: '0.20.0', packageVersion: '0.20.0', sourceSha: 'worker-export-test' },
    entryPath: 'src/main.ts',
    files: {
      'src/main.ts': {
        kind: 'text',
        content: `import source from '../tilemap/worker-streamed-terrain.worker.${extension}?worker';\nimport { value } from './shared';\nexport const workerSource: string = source;\nwindow.document.title = String(value);\n`,
      },
      [workerPath]: {
        kind: 'text',
        content:
          extension === 'js'
            ? ts.transpileModule(workerSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
                .outputText
            : workerSource,
      },
      'src/shared.ts': { kind: 'text', content: 'export const value = 7;\n' },
      'shared/terrain-noise.ts': { kind: 'text', content: noiseSource },
      ...Object.fromEntries(Object.entries(sources).map(([path, content]) => [path, { kind: 'text' as const, content }])),
    },
  });
  const archive = await exportProjectArchive(original, { packageVersions: { '@codexo/exojs-build': buildPackage.version } });
  const { unzipSync, strFromU8 } = await import('../../site/node_modules/fflate');
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  const workspace = resolve('.workspace');
  mkdirSync(workspace, { recursive: true });
  const directory = mkdtempSync(join(workspace, 'archive-worker-test-'));
  directories.push(directory);

  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, name)), { recursive: true });
    writeFileSync(join(directory, name), bytes);
  }

  // These are the real ambient declarations, copied into the fixture rather
  // than replaced with permissive modules or another checkout's node_modules.
  const viteTarget = join(directory, 'node_modules/vite');
  mkdirSync(join(viteTarget, 'types'), { recursive: true });
  copyFileSync(viteClient, join(viteTarget, 'client.d.ts'));
  cpSync(join(dirname(viteClient), 'types'), join(viteTarget, 'types'), { recursive: true });
  copyFileSync(join(dirname(viteClient), 'package.json'), join(viteTarget, 'package.json'));
  const buildTarget = join(directory, 'node_modules/@codexo/exojs-build');
  mkdirSync(buildTarget, { recursive: true });
  copyFileSync(join(buildPackageRoot, 'client.d.ts'), join(buildTarget, 'client.d.ts'));
  copyFileSync(join(buildPackageRoot, 'package.json'), join(buildTarget, 'package.json'));

  return { directory, archive, original, files, text: (name: string) => strFromU8(files[name]), workerPath };
};

const check = (directory: string, configName: string) => {
  const configPath = join(directory, configName);
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  expect(config.error, `The archive must contain ${configName}`).toBeUndefined();
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, directory, undefined, configPath);
  expect(parsed.errors).toEqual([]);
  const program = ts.createProgram(parsed.fileNames, parsed.options);

  return {
    files: program.getSourceFiles().map(file => resolve(file.fileName)),
    diagnostics: ts.getPreEmitDiagnostics(program).map(diagnostic => ({
      code: diagnostic.code,
      file: diagnostic.file ? resolve(diagnostic.file.fileName) : undefined,
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
    })),
  };
};

const boundaryCheck = (directory: string) =>
  spawnSync(process.execPath, [join(directory, 'check-worker-boundaries.mjs')], {
    cwd: directory,
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 2 * 1024 * 1024,
  });

it('exports separately checked Worker transfers and DOM sources with real ?worker ambient types and unchanged user files', async () => {
  const exported = await fixture();
  const main = check(exported.directory, 'tsconfig.json');
  expect(main.diagnostics).toEqual([]);
  expect(main.files).not.toContain(join(exported.directory, exported.workerPath));
  const worker = check(exported.directory, 'tsconfig.workers.json');
  expect(worker.diagnostics).toEqual([]);
  expect(worker.files).toContain(join(exported.directory, exported.workerPath));
  expect(worker.files).not.toContain(join(exported.directory, 'src/main.ts'));
  const guard = boundaryCheck(exported.directory);
  expect({ status: guard.status, stderr: guard.stderr }).toEqual({ status: 0, stderr: '' });
  const packageJson = JSON.parse(exported.text('package.json'));
  expect(packageJson.scripts.build).toContain('node check-worker-boundaries.mjs');
  expect(packageJson.scripts.build).toContain('tsc -p tsconfig.json');
  expect(packageJson.scripts.build).toContain('tsc -p tsconfig.workers.json');
  const restored = await importProjectArchive(exported.archive);
  expect(restored.files).toEqual(exported.original.files);
  expect(Object.keys(JSON.parse(exported.text('exo-playground.json')).project.files).sort()).toEqual(
    Object.keys(exported.original.files).sort(),
  );
}, 30_000);

it('reports invalid Worker values and Window access instead of suppressing Worker diagnostics', async () => {
  const exported = await fixture();
  writeFileSync(
    join(exported.directory, exported.workerPath),
    `${exported.text(exported.workerPath)}\nconst invalid: number = 'wrong';\nwindow.document.title = 'not available in a Worker';\n`,
  );
  const checked = check(exported.directory, 'tsconfig.workers.json');
  expect(checked.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: 2322, file: join(exported.directory, exported.workerPath) }),
      expect.objectContaining({ code: 2304, file: join(exported.directory, exported.workerPath) }),
    ]),
  );
}, 30_000);

it('includes project ambient declarations in the Worker program without pulling main-thread sources into it', async () => {
  const exported = await fixture('ts', {
    'types/project.d.ts': 'interface ProjectWorkerMessage { bytes: Uint8Array<ArrayBuffer> }\n',
    'tilemap/worker-streamed-terrain.worker.ts': `${workerSource}\nconst message: ProjectWorkerMessage = { bytes: new Uint8Array([7]) };\n`,
  });
  const checked = check(exported.directory, 'tsconfig.workers.json');
  expect(checked.diagnostics).toEqual([]);
  expect(checked.files).toContain(join(exported.directory, 'types/project.d.ts'));
  expect(checked.files).not.toContain(join(exported.directory, 'src/main.ts'));
  expect((await importProjectArchive(exported.archive)).files).toEqual(exported.original.files);
}, 30_000);

it('preserves opt-in JavaScript checking while keeping ordinary main-thread postMessage on Window types', async () => {
  const exported = await fixture('js');
  expect(check(exported.directory, 'tsconfig.workers.json').diagnostics).toEqual([]);
  const invalidSource = `${exported.text(exported.workerPath)}\n/** @type {number} */\nconst invalid = 'wrong';\n`;
  writeFileSync(join(exported.directory, exported.workerPath), invalidSource);
  expect(check(exported.directory, 'tsconfig.workers.json').diagnostics).toEqual([]);
  writeFileSync(join(exported.directory, exported.workerPath), `// @ts-check\n${invalidSource}`);
  expect(check(exported.directory, 'tsconfig.workers.json').diagnostics).toEqual(
    expect.arrayContaining([expect.objectContaining({ code: 2322, file: join(exported.directory, exported.workerPath) })]),
  );
  writeFileSync(join(exported.directory, 'src/main.ts'), `${exported.text('src/main.ts')}\nself.postMessage({}, [new ArrayBuffer(4)]);\n`);
  expect(check(exported.directory, 'tsconfig.json').diagnostics).toEqual(
    expect.arrayContaining([expect.objectContaining({ code: 2769, file: join(exported.directory, 'src/main.ts') })]),
  );
}, 30_000);

it('rejects direct and transitive import-type references that pull Worker entries back into the DOM graph', async () => {
  const exported = await fixture();
  writeFileSync(
    join(exported.directory, exported.workerPath),
    `${exported.text(exported.workerPath)}\nexport interface WorkerMessage { value: number }\n`,
  );

  for (const indirect of [false, true]) {
    if (indirect) {
      writeFileSync(
        join(exported.directory, 'src/forwarded.ts'),
        "export type { WorkerMessage } from '../tilemap/worker-streamed-terrain.worker';\n",
      );
    }

    writeFileSync(
      join(exported.directory, 'src/main.ts'),
      `${exported.text('src/main.ts')}\nimport type { WorkerMessage } from '${indirect ? './forwarded' : '../tilemap/worker-streamed-terrain.worker'}';\nexport const message: WorkerMessage = { value: 7 };\n`,
    );
    const result = boundaryCheck(exported.directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Worker files cannot be imported as ordinary modules');
    expect(result.stderr).toContain('worker-streamed-terrain.worker.ts');
  }
}, 30_000);
