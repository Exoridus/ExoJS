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
const assets = join(root, 'packages/exojs-assets');
const catalog = JSON.parse(readFileSync(join(assets, 'catalog.json'), 'utf8')) as {
  sourceRoot: string;
  entries: Array<{ key: string; path: string; type: string; provenance: string }>;
};
const audio = ['impactBellHeavy', 'impactGlassHeavy', 'impactWood'].map(key => {
  const entry = catalog.entries.find(item => item.key === key && item.type === 'sound');

  if (entry?.provenance !== 'kenney-impact-sounds') {
    throw new Error(`Missing CC0 impact ${key}`);
  }

  return readFileSync(resolve(assets, catalog.sourceRoot, entry.path)).toString('base64');
});
const js = buildSync({ ...options, entryPoints: [join(dir, 'client.ts')], define: { __IMPACTS__: JSON.stringify(audio) } }).outputFiles![0]!
  .text;
const html = readFileSync(join(dir, 'index.html'), 'utf8').replace('/* bundle */', () => js);
const file = join(out, 'ExoJS-Night-Post.html');
writeFileSync(file, html);
console.log(file);
const bench = buildSync({ ...options, platform: 'node', entryPoints: [join(dir, 'benchmark.ts')] }).outputFiles![0]!.text;
writeFileSync(join(out, 'benchmark.mjs'), bench);
