import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { build } from 'esbuild';

import { runtimeEntries } from '../lib/runtime-entries.ts';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '34157' },
    host: { type: 'string', default: '127.0.0.1' },
    corpus: { type: 'string', default: 'test/fixtures/basis-native/corpus' },
    'build-only': { type: 'boolean', default: false },
  },
});
const port = Number(values.port);

if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Use an unprivileged TCP port from 1024..65535.');
}

if (!existsSync('dist/esm/index.js') || !existsSync('dist/basis/ktx2.worker.js')) {
  throw new Error('Build the engine first: pnpm build.');
}

execFileSync(process.execPath, ['--import', 'tsx', 'scripts/build-native-basis-package.ts'], { stdio: 'inherit' });
const output = resolve('.workspace/native-basis-lab');
const reference = resolve(output, 'reference');
await build({
  entryPoints: ['src/assets/factories/basis/ktx2.worker.ts'],
  outfile: resolve(reference, 'ktx2.worker.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  external: ['fs'],
  logOverride: { 'commonjs-variable-in-esm': 'silent' },
});
cpSync('src/assets/factories/basis/basis_transcoder.wasm', resolve(reference, 'basis_transcoder.wasm'));
await build({
  entryPoints: ['test/qualification/native-basis/lab.ts'],
  outfile: resolve(output, 'lab.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  conditions: ['@codexo/exojs-source'],
  define: { __DEV__: 'false' },
  plugins: [
    {
      name: 'built-exojs',
      setup(builder) {
        builder.onResolve({ filter: /^@codexo\/exojs(?:\/|$)/ }, ({ path }) => {
          const entry = runtimeEntries.find(item => item.name === path)?.import;

          if (!entry) {
            throw new Error(`Unknown runtime import ${path}`);
          }

          return { path: entry.replace('./dist/', '/engine/'), external: true };
        });
        builder.onResolve({ filter: /^#assets\/factories\/BasisKtx2Runtime$/ }, () => ({
          path: '/engine/esm/assets/factories/BasisKtx2Runtime.js',
          external: true,
        }));
      },
    },
  ],
});
await build({
  entryPoints: ['test/qualification/native-basis/sourceMips.worker.ts'],
  outfile: resolve(output, 'source-mips.worker.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
});

if (!values['build-only']) {
  const mounts = [
    ['/candidate/', resolve('.workspace/native-basis-dist')],
    ['/reference/', reference],
    ['/engine/', resolve('.workspace/native-basis-package/dist')],
    ['/corpus/', resolve(values.corpus)],
  ];
  const mime: Record<string, string> = {
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.html': 'text/html',
    '.css': 'text/css',
    '.json': 'application/json',
    '.wasm': 'application/wasm',
  };
  const server = createServer((request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      let file: string | undefined;

      if (path === '/' || path === '/index.html') {
        file = resolve('test/qualification/native-basis/index.html');
      } else if (path === '/lab.css') {
        file = resolve('test/qualification/native-basis/lab.css');
      } else if (path === '/lab.js') {
        file = resolve(output, 'lab.js');
      } else if (path === '/source-mips.worker.js') {
        file = resolve(output, 'source-mips.worker.js');
      } else if (path === '/qualification.json') {
        file = resolve('.workspace/native-basis-package/native-basis-qualification.json');
      } else {
        for (const [prefix, directory] of mounts) {
          if (path.startsWith(prefix)) {
            const candidate = resolve(directory, path.slice(prefix.length));

            if (candidate.startsWith(directory + sep)) {
              file = candidate;
            }

            break;
          }
        }
      }

      if (file === undefined || !existsSync(file) || !statSync(file).isFile()) {
        response.writeHead(404).end('Not found');

        return;
      }

      const referencePolicy = path.startsWith('/reference/') ? " 'wasm-unsafe-eval'" : '';
      response.setHeader(
        'Content-Security-Policy',
        `default-src 'self'; script-src 'self'${referencePolicy}; worker-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'`,
      );
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Content-Type', mime[extname(file)] ?? 'application/octet-stream');
      response.end(readFileSync(file));
    } catch (error) {
      response.writeHead(500).end(error instanceof Error ? error.message : String(error));
    }
  });
  server.listen(port, values.host, () => {
    console.info(`ExoJS native Texture Transcoding Lab: http://${values.host}:${port}`);
  });
}
