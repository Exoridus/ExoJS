import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import { type BuildOptions, buildSync } from 'esbuild';

const dir = import.meta.dirname;
const root = resolve(dir, '../..');
const out = join(root, '.workspace', 'flow-lab');
mkdirSync(out, { recursive: true });
const options: BuildOptions = {
  bundle: true,
  write: false,
  format: 'esm',
  target: 'es2022',
  minify: true,
  tsconfigRaw: {},
  banner: { js: `/*! ${readFileSync(join(root, 'LICENSE'), 'utf8')} */` },
};

const adapter = buildSync({
  bundle: true,
  write: false,
  format: 'esm',
  minify: true,
  entryPoints: [join(dir, 'flow.ts')],
  external: ['@codexo/exojs'],
  tsconfigRaw: {},
}).outputFiles![0]!.contents;
console.log('Flow adapter (ExoJS external), minified / gzip bytes', adapter.length, gzipSync(adapter).length);
const audio = ['bell-heavy', 'glass-heavy', 'wood'].map(name =>
  readFileSync(join(root, `examples/assets/audio/sound-impact-${name}.ogg`)).toString('base64'),
);
const js = buildSync({ ...options, entryPoints: [join(dir, 'client.ts')], define: { __IMPACTS__: JSON.stringify(audio) } }).outputFiles![0]!
  .text;
const html = readFileSync(join(dir, 'index.html'), 'utf8').replace('/* bundle */', () => js);
const file = join(out, 'ExoJS-Night-Post.html');
writeFileSync(file, html);
console.log(file);
const bench = buildSync({ ...options, platform: 'node', entryPoints: [join(dir, 'benchmark.ts')] }).outputFiles![0]!.text;
writeFileSync(join(out, 'benchmark.mjs'), bench);
