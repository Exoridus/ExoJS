import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { build } from 'esbuild';

const source = import.meta.dirname;
const out = join(source, '../../.workspace/devtools');
const demo = join(out, 'demo');
const common = { absWorkingDir: source, bundle: true, target: 'es2022', tsconfig: join(source, 'tsconfig.json') };
mkdirSync(demo, { recursive: true });
await build({
  ...common,
  entryPoints: ['demo.ts'],
  outdir: demo,
  format: 'esm',
  conditions: ['@codexo/exojs-source', '@codexo/exojs-spatial-source'],
  loader: { '.frag': 'text', '.vert': 'text', '.wgsl': 'text' },
  define: {
    __DEV__: 'true',
    __VERSION__: JSON.stringify(JSON.parse(readFileSync(join(source, '../../package.json'), 'utf8')).version),
    __REVISION__: '"local"',
  },
  plugins: [
    {
      name: 'inline-workers',
      setup(b) {
        b.onResolve({ filter: /\?(worker(&url)?|worklet)$/ }, args => ({ path: join(args.resolveDir, args.path), namespace: 'inline' }));
        b.onLoad({ filter: /.*/, namespace: 'inline' }, async args => {
          const js = await build({
            ...common,
            entryPoints: [args.path.split('?')[0]!],
            write: false,
            format: 'iife',
            conditions: ['@codexo/exojs-source'],
          });
          const text = js.outputFiles[0]!.text;

          return {
            loader: 'text',
            contents: args.path.endsWith('&url') ? `data:text/javascript;charset=utf-8,${encodeURIComponent(text)}` : text,
          };
        });
      },
    },
  ],
});

for (const name of ['index.html', 'panel.css', 'demo.css']) {
  copyFileSync(join(source, name), join(demo, name));
}

for (const browser of ['chrome', 'firefox']) {
  const dir = join(out, browser);
  await build({ ...common, entryPoints: ['devtools.ts', 'content.ts', 'background.ts', 'panel.ts'], outdir: dir, format: 'iife' });

  for (const file of ['panel.css', 'panel.html', 'devtools.html', 'mark.svg']) {
    copyFileSync(join(source, file), join(dir, file));
  }

  const manifest = {
    manifest_version: 3,
    name: 'ExoJS Inspector',
    version: '0.1.0',
    description: 'Inspect an opted-in local ExoJS development scene.',
    devtools_page: 'devtools.html',
    content_scripts: [{ matches: ['http://127.0.0.1/*', 'http://localhost/*'], js: ['content.js'], run_at: 'document_idle' }],
    ...(browser === 'chrome'
      ? { background: { service_worker: 'background.js' } }
      : {
          background: { scripts: ['background.js'] },
          browser_specific_settings: {
            gecko: { id: 'inspector-dev@exojs.local', strict_min_version: '140.0', data_collection_permissions: { required: ['none'] } },
          },
        }),
  };
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

console.log('Extension folders', out);

if (process.argv.includes('--serve')) {
  const files = new Map(['index.html', 'panel.css', 'demo.css', 'demo.js'].map(name => [`/${name}`, readFileSync(join(demo, name))]));
  createServer((req, res) => {
    const path = req.url?.split('?')[0] || '/';
    const file = files.get(path === '/' ? '/index.html' : path);

    if (!file || req.headers.host !== '127.0.0.1:8177') {
      res.writeHead(404).end();

      return;
    }

    res.setHeader(
      'content-type',
      path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8',
    );
    res.setHeader('cache-control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
    res.end(file);
  }).listen(8177, '127.0.0.1', () => console.log('http://127.0.0.1:8177/'));
}
