import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { runTypeScriptCompiler } from '@codexo/exojs-config/typescript/compiler';

const root = resolve(import.meta.dirname, '../..');
const output = join(root, '.workspace/network');
const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const core = manifest(root);
mkdirSync(output, { recursive: true });

for (const voice of [false, true]) {
  const dir = join(root, voice ? 'tools/voice-lab' : 'packages/exojs-server');
  const source = manifest(dir);
  const name = voice ? '@codexo/exojs-voice' : source.name;
  const stage = join(output, voice ? 'voice' : 'server');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(stage);
  const result = runTypeScriptCompiler(['-p', 'tsconfig.pack.json', '--outDir', stage], { cwd: dir });

  if (result.status !== 0) {
    throw new Error(`Cannot compile ${name}`);
  }

  for (const file of readdirSync(stage).filter(f => f.endsWith('.d.ts'))) {
    const path = join(stage, file);
    writeFileSync(path, readFileSync(path, 'utf8').replace(/(['"]\.\/?[^'"]+)\.ts(['"])/g, '$1.js$2'));
  }

  const entry = (stem: string) => ({ types: `./${stem}.d.ts`, import: `./${stem}.js` });
  const pkg = {
    name,
    version: core.version,
    type: 'module',
    license: core.license,
    sideEffects: false,
    description: voice ? 'Optional spatial voice and server-side media selection for ExoJS.' : source.description,
    exports: voice
      ? { '.': entry('VoiceSession'), './node': entry('node') }
      : { '.': entry('index'), './node': entry('node'), './client': entry('client') },
    dependencies: voice
      ? { 'mediasoup-client': source.dependencies['mediasoup-client'], '@types/ws': source.devDependencies['@types/ws'] }
      : source.dependencies,
    peerDependencies: {
      '@codexo/exojs': core.version,
      ...(voice ? { mediasoup: source.dependencies.mediasoup, ws: source.dependencies.ws } : {}),
    },
    ...(voice ? { peerDependenciesMeta: { mediasoup: { optional: true }, ws: { optional: true } } } : {}),
  };
  writeFileSync(join(stage, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  copyFileSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
  copyFileSync(join(dir, 'README.md'), join(stage, 'README.md'));

  if (!voice) {
    copyFileSync(join(dir, 'DEPLOYMENT.md'), join(stage, 'DEPLOYMENT.md'));
  }

  const [pack] = JSON.parse(
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', output], {
      cwd: stage,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    }),
  );
  const budget = voice ? 20000 : 26000;

  if (pack.size > budget) {
    throw new Error(`${name} exceeds tarball budget of ${budget} bytes`);
  }

  console.log(pack.filename, pack.size, 'bytes packed,', pack.unpackedSize, 'unpacked');
}

if (process.argv.includes('--verify')) {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { build } = await import('esbuild');
  const home = mkdtempSync(join(tmpdir(), 'exo-multiplayer-'));
  const npm = (args: string[], cwd: string) =>
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });

  try {
    const [base] = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--pack-destination', output], root));
    writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'rescue-consumer', type: 'module', private: true }));
    const peers = manifest(join(root, 'tools/voice-lab'));
    const archives = ['server', 'voice'].map(name => `codexo-exojs-${name}-${core.version}.tgz`);
    npm(
      [
        'install',
        '--no-fund',
        '--ignore-scripts',
        '--no-audit',
        join(output, base.filename),
        ...archives.map(file => join(output, file)),
        `mediasoup@${peers.dependencies.mediasoup}`,
        `ws@${peers.dependencies.ws}`,
        `@webgpu/types@${peers.devDependencies['@webgpu/types']}`,
        `@types/node@${peers.devDependencies['@types/node']}`,
      ],
      home,
    );
    const app = join(home, 'client.ts');
    writeFileSync(
      app,
      `import { SessionClient, connect } from '@codexo/exojs-server/client';
import { VoiceSession } from '@codexo/exojs-voice';
import { NetworkPrediction } from '@codexo/exojs/network';
export { SessionClient, connect, VoiceSession, NetworkPrediction };`,
    );
    const host = join(home, 'host.mts');
    writeFileSync(
      host,
      `import { DedicatedServer } from '@codexo/exojs-server';
import { listenWebSocket } from '@codexo/exojs-server/node';
import type { types as rtc } from 'mediasoup';
import { Forwarding, VoiceTickets, type VoiceAccess } from '@codexo/exojs-voice/node';
export const hostVoice = (router: rtc.Router, access: VoiceAccess) => new Forwarding(router, access);
if (!listenWebSocket || !Forwarding || !VoiceTickets) throw Error('Missing exports');
new DedicatedServer({authenticate:()=>undefined}).stop();`,
    );
    execFileSync(process.execPath, [host], { cwd: home });
    const result = runTypeScriptCompiler(['--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', app, host], { cwd: home });

    if (result.status !== 0) {
      throw new Error('Consumer typecheck failed');
    }

    const bundle = await build({
      entryPoints: [app],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      minify: true,
      write: false,
      metafile: true,
    });

    if (Object.keys(bundle.metafile.inputs).some(path => /node_modules\/(ws|mediasoup)\//.test(path))) {
      throw new Error('Server import in browser output');
    }

    console.log('External consumer', bundle.outputFiles[0]!.contents.length, 'minified browser bytes including Core and voice');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
