/** Installed npm artifacts, strict declarations and real browser content workflows. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';

import { automatedBrowserOptions, CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../ci/browser-profiles.ts';
import { createConsumerProject, packPackage, run } from '../release/external-consumers.ts';
import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../source-hash.ts';

const { values } = parseArgs({
  options: {
    output: { type: 'string', default: '.workspace/exopack/installed-qualified' },
    reuse: { type: 'string' },
    keep: { type: 'boolean', default: false },
    cooked: { type: 'string' },
    chromium: { type: 'string' },
    headed: { type: 'boolean', default: false },
  },
});
const root = resolve(import.meta.dirname, '../..');
const buildSourceHash = hashSourceTree(coreSourceRoots(root));
assert.equal(
  readSourceStamp(join(root, 'dist')),
  buildSourceHash,
  'Build current production artifacts before installing qualification packages.',
);
const output = resolve(values.output);
mkdirSync(output, { recursive: true });
const checks: Array<{ name: string; ok: boolean; detail?: unknown }> = [];
const report: Record<string, unknown> = {
  status: 'running',
  node: process.version,
  nodeVersion: process.version,
  platform: process.platform,
  architecture: process.arch,
  headed: values.headed,
  buildSourceHash,
  harnessSha256: createHash('sha256')
    .update(readFileSync(import.meta.filename))
    .digest('hex'),
  fixtures: ['strict-paths.ts.fixture', 'runtime.mjs.fixture', 'browser.js.fixture'].map(name => ({
    name,
    sha256: createHash('sha256')
      .update(readFileSync(join(root, 'scripts/qualification/fixtures/exopack', name)))
      .digest('hex'),
  })),
  ...(values.cooked === undefined
    ? {}
    : {
        cookedSha256: createHash('sha256')
          .update(readFileSync(resolve(root, values.cooked)))
          .digest('hex'),
      }),
  checks,
};
let consumer = values.reuse;
let failed = false;

const command = (name: string, executable: string, args: string[], cwd: string): string => {
  const result = run(executable, args, cwd);
  writeFileSync(join(output, `${name}.log`), result.output);
  checks.push({ name, ok: result.code === 0 });
  assert.equal(result.code, 0, `${name}: ${result.output}`);

  return result.output;
};

const copy = (from: string, destination: string): void => {
  assert(consumer !== undefined);
  const target = join(consumer, destination);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(resolve(root, from), target, { recursive: true });
};

const write = (name: string, data: string | object): void => {
  assert(consumer !== undefined);
  const path = join(consumer, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
};

try {
  if (consumer === undefined) {
    const packages = ['.', 'packages/exojs-build', 'packages/exojs-cli', 'packages/create-exo-app'];
    const tarballs = packages.map(directory => packPackage(resolve(root, directory), output));
    report.tarballs = tarballs.map(path => ({
      name: path.split(sep).at(-1),
      bytes: statSync(path).size,
      sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    }));
    const installed = createConsumerProject(tarballs);
    consumer = installed.dir;

    if (!installed.install.ok) {
      command('npm-install', 'npm', ['install', '--no-audit', '--no-fund', '--no-save', ...tarballs], consumer);
    }

    checks.push({ name: 'actual npm tarball installation', ok: true });
  }

  const installedRoot = join(consumer, 'node_modules/@codexo/exojs');
  assert(realpathSync(installedRoot).startsWith(realpathSync(consumer) + sep));
  assert(!existsSync(join(installedRoot, 'src')));
  report.consumer = consumer;
  copy('test/fixtures/color-external/source.png', 'assets/textures/player.png');
  copy('examples/assets/audio/sound-ui-confirm.ogg', 'assets/audio/theme.ogg');
  copy('scripts/qualification/fixtures/exopack/strict-paths.ts.fixture', 'strict-paths.ts');
  copy('scripts/qualification/fixtures/exopack/runtime.mjs.fixture', 'runtime.mjs');
  copy('scripts/qualification/fixtures/exopack/browser.js.fixture', 'browser.js');

  if (values.cooked !== undefined) {
    copy(values.cooked, 'cooked-player.ktx2');
  }

  if (values.reuse !== undefined) {
    for (const path of ['.exo', '.private-nonces', 'extracted']) {
      rmSync(join(consumer, path), { recursive: true, force: true });
    }
  }

  command('runtime', process.execPath, ['runtime.mjs'], consumer);
  report.node = JSON.parse(readFileSync(join(consumer, 'node-results.json'), 'utf8')) as unknown;
  write('tsconfig.json', {
    compilerOptions: {
      target: 'ES2023',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      lib: ['ES2023', 'DOM', 'DOM.Iterable'],
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      allowArbitraryExtensions: true,
      types: [],
    },
    files: ['strict-paths.ts', '.exo/assets.d.ts'],
  });
  const tsc = resolve(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc');
  command('types-bundler', process.execPath, [tsc, '-p', 'tsconfig.json', '--extendedDiagnostics'], consumer);
  command(
    'types-nodenext',
    process.execPath,
    [tsc, '-p', 'tsconfig.json', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--extendedDiagnostics'],
    consumer,
  );
  const cli = join(consumer, 'node_modules/@codexo/exojs-cli/dist/exo.js');
  command('cli-types-check', process.execPath, [cli, 'assets', 'types', '--check', '--json'], consumer);
  const info = JSON.parse(readFileSync(join(consumer, 'public/runtime-info.json'), 'utf8')) as { single: string };
  const content = join(consumer, 'public', info.single);
  command('cli-inspect', process.execPath, [cli, 'assets', 'inspect', content, '--json'], consumer);
  command('cli-verify', process.execPath, [cli, 'assets', 'verify', content, '--json'], consumer);

  write('ordinary.json', { ordinary: true });
  write('ordinary.txt', 'ordinary raw text\n');
  write(
    'index.html',
    '<!doctype html><meta charset="utf-8"><title>ExoPack installed qualification</title><style>body{margin:0;background:#121823;color:#e5e9f2;font:16px system-ui}h1{font-size:20px;margin:20px}canvas{display:block;margin:20px;border:1px solid #3b5068}</style><h1 id="status">Running installed ExoPack workflows…</h1><script type="module" src="/browser.js"></script>',
  );
  cpSync(join(consumer, 'assets'), join(consumer, 'public/loose'), { recursive: true });
  const requireBuild = createRequire(join(root, 'packages/exojs-build/package.json'));
  const { build } = await import(pathToFileURL(requireBuild.resolve('vite')).href);
  const installedRequire = createRequire(join(consumer, 'package.json'));
  const { exojs } = await import(pathToFileURL(installedRequire.resolve('@codexo/exojs-build')).href);
  await build({
    root: consumer,
    configFile: false,
    plugins: exojs({ assets: { root: 'assets', types: { strict: true } } }),
    build: { target: 'esnext', outDir: 'web-dist', minify: true },
    logLevel: 'warn',
  });
  checks.push({ name: 'Vite builds the installed plugin and runtime', ok: true });
  const webRoot = join(consumer, 'web-dist');
  const etags = new Map<string, string>();
  const requests: Array<{ path: string; range: string | undefined; bytes: number }> = [];

  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      const path = resolve(webRoot, `.${pathname === '/' ? '/index.html' : pathname}`);

      if (relative(webRoot, path).startsWith('..') || !existsSync(path)) {
        response.writeHead(404).end();

        return;
      }

      const fileBytes = statSync(path).size;
      let tag = etags.get(path);

      if (tag === undefined) {
        const hash = createHash('sha256');

        for await (const chunk of createReadStream(path, { highWaterMark: 256 * 1024 })) {
          hash.update(chunk);
        }

        tag = `"${hash.digest('hex')}"`;
        etags.set(path, tag);
      }

      if (request.headers['if-match'] !== undefined && request.headers['if-match'] !== tag) {
        response.writeHead(412).end();

        return;
      }

      const range = request.headers.range;
      let start = 0;
      let end = fileBytes - 1;

      if (range !== undefined) {
        const match = /^bytes=(\d+)-(\d+)$/u.exec(range);

        if (match === null) {
          response.writeHead(416).end();

          return;
        }

        start = Number(match[1]);
        end = Number(match[2]);

        if (end < start || end >= fileBytes) {
          response.writeHead(416).end();

          return;
        }
      }

      const mime: Record<string, string> = {
        '.js': 'application/javascript',
        '.html': 'text/html',
        '.json': 'application/json',
        '.png': 'image/png',
        '.ogg': 'audio/ogg',
        '.wasm': 'application/wasm',
      };
      response.setHeader('content-type', mime[extname(path)] ?? 'application/octet-stream');
      response.setHeader('etag', tag);
      response.setHeader('accept-ranges', 'bytes');
      response.setHeader('cross-origin-opener-policy', 'same-origin');
      response.setHeader('cross-origin-embedder-policy', 'require-corp');
      response.setHeader('content-length', end - start + 1);

      if (range !== undefined) {
        response.setHeader('content-range', `bytes ${start}-${end}/${fileBytes}`);
      }

      response.statusCode = range === undefined ? 200 : 206;
      requests.push({ path: pathname, range, bytes: end - start + 1 });
      createReadStream(path, { start, end }).pipe(response);
    } catch {
      if (!response.destroyed) {
        response.writeHead(500).end();
      }
    }
  };

  const server = createServer((request, response) => {
    void serve(request, response);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address !== null && typeof address !== 'string');

  try {
    for (const backend of ['webgl2', 'webgpu'] as const) {
      const browser = await chromium.launch(
        automatedBrowserOptions('chromium', {
          channel: 'chromium',
          ...(values.chromium === undefined ? {} : { executablePath: resolve(values.chromium) }),
          headless: !values.headed,
          args: [...(backend === 'webgpu' ? CHROMIUM_WEBGPU_ARGS : CHROMIUM_WEBGL2_ARGS)],
        }),
      );

      try {
        const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`http://127.0.0.1:${address.port}/?backend=${backend}`);
        await page.waitForFunction(
          () => {
            const result = (globalThis as unknown as { exopackResult?: { status: string } }).exopackResult;

            return result !== undefined && result.status !== 'running';
          },
          undefined,
          { timeout: 120_000 },
        );
        let result = await page.evaluate(
          () => (globalThis as unknown as { exopackResult: { status: string; error?: string } }).exopackResult,
        );

        if (result.status === 'passed') {
          const encryption = [...readFileSync(join(consumer, '.private-content-key.bin'))];
          const publicKey = [...readFileSync(join(consumer, '.public-signing-key.bin'))];
          await page.evaluate(
            async ({ encryption, publicKey }) =>
              (globalThis as unknown as { exopackProtected: (key: number[], publicKey: number[]) => Promise<boolean> }).exopackProtected(
                encryption,
                publicKey,
              ),
            { encryption, publicKey },
          );
          result = await page.evaluate(() => (globalThis as unknown as { exopackResult: { status: string } }).exopackResult);
        }

        const screenshot = await page.screenshot({ path: join(output, `${backend}.png`), fullPage: true });
        const pixels = await page.evaluate(async png => {
          const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
          const target = document.createElement('canvas');
          target.width = bitmap.width;
          target.height = bitmap.height;
          const context = target.getContext('2d');

          if (context === null) {
            throw new Error('Screenshot pixel verification requires a 2D context.');
          }

          context.drawImage(bitmap, 0, 0);
          bitmap.close();
          const image = context.getImageData(0, 0, target.width, target.height);

          return [...document.querySelectorAll<HTMLCanvasElement>('canvas[data-exopack-role]')].map(canvas => {
            const bounds = canvas.getBoundingClientRect();
            const left = Math.max(0, Math.ceil(bounds.left + scrollX));
            const top = Math.max(0, Math.ceil(bounds.top + scrollY));
            const right = Math.min(image.width, Math.floor(bounds.right + scrollX));
            const bottom = Math.min(image.height, Math.floor(bounds.bottom + scrollY));
            let coloredPixels = 0;

            for (let y = top; y < bottom; y++) {
              for (let x = left; x < right; x++) {
                const offset = (y * image.width + x) * 4;
                const red = image.data[offset]!;
                const green = image.data[offset + 1]!;
                const blue = image.data[offset + 2]!;
                const maximum = Math.max(red, green, blue);

                if (maximum >= 100 && maximum - Math.min(red, green, blue) >= 70) {
                  coloredPixels++;
                }
              }
            }

            return { role: canvas.dataset.exopackRole, coloredPixels };
          });
        }, screenshot.toString('base64'));
        const requiredRoles = values.cooked === undefined ? ['production'] : ['production', 'cooked'];
        const rendered = requiredRoles.every(role => pixels.some(region => region.role === role && region.coloredPixels >= 500));
        const passed = result.status === 'passed' && errors.length === 0 && rendered;
        writeFileSync(
          join(output, `${backend}.json`),
          JSON.stringify(
            {
              ...result,
              status: passed ? 'passed' : 'failed',
              contentStatus: result.status,
              pixels,
              requiredRoles,
              errors,
              physicalGpu: false,
            },
            null,
            2,
          ),
        );
        checks.push({
          name: `Chromium ${backend} installed workflows`,
          ok: passed,
          detail: result.error ?? (rendered ? undefined : 'Expected rendered asset pixels are absent from the screenshot.'),
        });
        await page.evaluate(async () => (globalThis as unknown as { exopackCleanup?: () => Promise<void> }).exopackCleanup?.());
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error === undefined ? resolve() : reject(error))));
  }

  writeFileSync(join(output, 'http-requests.json'), JSON.stringify(requests, null, 2));
  failed = checks.some(check => !check.ok);
} catch (error) {
  failed = true;
  report.error = error instanceof Error ? error.stack : String(error);
} finally {
  if (hashSourceTree(coreSourceRoots(root)) !== buildSourceHash || readSourceStamp(join(root, 'dist')) !== buildSourceHash) {
    failed = true;
    report.sourceChanged = true;
  }

  report.status = failed ? 'failed' : 'passed';
  writeFileSync(join(output, 'installed.json'), JSON.stringify(report, null, 2));

  if (!values.keep && values.reuse === undefined && consumer !== undefined) {
    rmSync(consumer, { recursive: true, force: true });
  }

  console.log(`${String(report.status)}: ${output}`);
  process.exitCode = failed ? 1 : 0;
}
