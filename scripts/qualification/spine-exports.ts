import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { buildInfo } from '@codexo/exojs';
import { Texture } from '@codexo/exojs/rendering';
import { parseSpineAtlas } from '@codexo/exojs/skeleton/spine';
import { build } from 'esbuild';
import { type Browser, chromium, type Page } from 'playwright';

import { browserProfile } from '../ci/browser-profiles.ts';
import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../source-hash.ts';
import type { SpineBrowserHarness } from './spine-browser.ts';
import { loadSpineCase, sampleSpineCase, type SpineCase } from './spine-case.ts';

const { values } = parseArgs({
  options: {
    assets: { type: 'string' },
    out: { type: 'string', default: '.workspace/visual-review/current/spine' },
    download: { type: 'boolean', default: false },
    backend: { type: 'string', default: 'both' },
    'conversion-only': { type: 'boolean', default: false },
    'executable-path': { type: 'string' },
    'expected-head': { type: 'string' },
  },
});

if (!values.assets || !['webgl2', 'webgpu', 'both'].includes(values.backend)) {
  throw new Error(
    'Usage: node scripts/qualification/spine-exports.ts --assets <external-directory> [--download] [--backend webgl2|webgpu|both] [--conversion-only] [--out <directory>]',
  );
}

const repo = resolve(import.meta.dirname, '../..');
const assets = resolve(values.assets);
const out = resolve(repo, values.out);
const manifestFile = join(import.meta.dirname, 'spine-corpus.json');
const sha256 = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as {
  readonly repository: string;
  readonly purpose: string;
  readonly files: ReadonlyArray<{ path: string; upstreamPath: string; upstreamCommit: string; sha256: string; bytes: number }>;
  readonly cases: readonly SpineCase[];
};
const sourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
const sourceDirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: repo, encoding: 'utf8' }).trim() !== '';
const expectedHead = values['expected-head'] ?? process.env['EXOJS_QUALIFICATION_HEAD'];

if (expectedHead !== undefined && sourceHead !== expectedHead) {
  throw new Error(`Qualification checkout is ${sourceHead}, expected ${expectedHead}.`);
}

if (expectedHead !== undefined && sourceDirty) {
  throw new Error('Exact-head qualification requires a clean tracked working tree.');
}

const sourceHash = hashSourceTree(coreSourceRoots(repo));
const builtSourceHash = readSourceStamp(join(repo, 'dist'));

if (sourceHash !== builtSourceHash) {
  throw new Error('Core dist does not match the current source tree. Run pnpm build before qualifying Spine exports.');
}

const report = {
  sourceHead,
  sourceDirty,
  sourceHash,
  builtSourceHash,
  buildInfo,
  manifestSha256: sha256(readFileSync(manifestFile)),
  startedAt: new Date().toISOString(),
  coverage:
    'Native conversion, finite setup/animation poses, animation events, and requested real browser rendering. Unsupported features remain listed; this is not an official-runtime fidelity comparison.',
  conversionOnly: values['conversion-only'],
  files: manifest.files,
  conversions: [] as Array<Record<string, unknown>>,
  browsers: [] as Array<Record<string, unknown>>,
  failures: [] as Array<{ scope: string; error: string }>,
  completed: false,
};

mkdirSync(out, { recursive: true });

const saveReport = (): void => {
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
};

const fail = (scope: string, error: unknown): void => {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);

  report.failures.push({ scope, error: message });
  console.error(`[spine] FAIL ${scope}: ${message}`);
  saveReport();
};

const prepareAssets = async (): Promise<void> => {
  if (values.download) {
    mkdirSync(assets, { recursive: true });

    const destination = realpathSync(assets);

    if (destination === repo || destination.startsWith(`${repo}${sep}`)) {
      throw new Error('Evaluation assets must be downloaded outside the repository.');
    }
  }

  for (const file of manifest.files) {
    const path = join(assets, file.path);

    if (!existsSync(path) && values.download) {
      const url = `https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/${file.upstreamCommit}/${file.upstreamPath}`;
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });

      if (!response.ok) {
        throw new Error(`Download ${file.path}: HTTP ${response.status}`);
      }

      const bytes = new Uint8Array(await response.arrayBuffer());

      if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) {
        throw new Error(`Downloaded fixture ${file.path} does not match its pinned SHA-256 and size.`);
      }

      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }

    if (!existsSync(path)) {
      throw new Error(`Missing evaluation fixture ${file.path}; provide the corpus or add --download.`);
    }

    const bytes = readFileSync(path);

    if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) {
      throw new Error(`Evaluation fixture ${file.path} does not match its pinned SHA-256 and size.`);
    }
  }

  console.log(`[spine] Verified ${manifest.files.length} pinned external files.`);
};

const convertCases = (): void => {
  for (const fixture of manifest.cases) {
    const pages: Record<string, Texture> = {};

    try {
      const json: unknown = JSON.parse(readFileSync(join(assets, fixture.json), 'utf8'));
      const atlasText = readFileSync(join(assets, fixture.atlas), 'utf8');

      for (const page of parseSpineAtlas(atlasText).pages) {
        pages[page] = new Texture();
      }

      const { data, warnings, attachments } = loadSpineCase(json, atlasText, pages);
      const sampled = sampleSpineCase(data, fixture.skin);

      report.conversions.push({ fixture, status: warnings.length > 0 ? 'PASS_WITH_WARNINGS' : 'PASS', warnings, attachments, ...sampled });
      console.log(`[spine] Converted ${fixture.id}: ${sampled.animations.length} clips, ${warnings.length} unsupported-feature warnings.`);
    } catch (error) {
      fail(`conversion/${fixture.id}`, error);
    } finally {
      for (const texture of Object.values(pages)) {
        texture.destroy();
      }

      saveReport();
    }
  }
};

const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"><title>Spine native export qualification</title><style>html,body{margin:0;background:#161e2a}canvas{display:block}</style><script type="importmap">{"imports":{"@codexo/exojs":"/runtime/index.js","@codexo/exojs/rendering":"/runtime/rendering/public.js","@codexo/exojs/platform":"/runtime/platform/index.js","@codexo/exojs/skeleton":"/runtime/skeleton/index.js","@codexo/exojs/skeleton/spine":"/runtime/skeleton/spine.js"}}</script></head><body><script type="module" src="/browser.js"></script></body></html>`;

const openCase = async (page: Page, origin: string, fixture: SpineCase, backend: 'webgl2' | 'webgpu') => {
  await page.goto(origin, { waitUntil: 'load' });
  await page.waitForFunction(() => window.spineQualification !== undefined);

  return page.evaluate(
    async ({ fixture, backend }) => {
      const harness: SpineBrowserHarness = window.spineQualification;

      harness.active = await harness.create(fixture, backend);

      return harness.active.metadata;
    },
    { fixture, backend },
  );
};

const runBrowserCase = async (browser: Browser, origin: string, fixture: SpineCase, backend: 'webgl2' | 'webgpu'): Promise<void> => {
  const directory = join(out, backend, fixture.id);

  mkdirSync(directory, { recursive: true });

  const context = await browser.newContext({ viewport: { width: 800, height: 700 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const pageErrors: string[] = [];

  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') {
      pageErrors.push(message.text());
    }
  });

  try {
    const metadata = await openCase(page, origin, fixture, backend);

    await page.locator('canvas[data-spine]').screenshot({ path: join(directory, 'setup.png') });

    const clips = await page.evaluate(() => window.spineQualification.active!.sweep());
    const motion = clips.find(clip => clip.name === fixture.motion);

    if (motion === undefined) {
      throw new Error(`The capture clip ${fixture.motion} is not present.`);
    }

    const midpoint = await page.evaluate(({ animation, time }) => window.spineQualification.active!.sample(animation, time), {
      animation: fixture.motion,
      time: motion.duration / 2,
    });

    if (midpoint.visiblePixels < 64 || motion.distinctImages < 2) {
      throw new Error('The representative animation did not produce visible changing frames.');
    }

    await page.locator('canvas[data-spine]').screenshot({ path: join(directory, 'motion-midpoint.png') });

    const end = await page.evaluate(({ animation, time }) => window.spineQualification.active!.sample(animation, time), {
      animation: fixture.motion,
      time: motion.duration,
    });

    await page.locator('canvas[data-spine]').screenshot({ path: join(directory, 'motion-end.png') });
    await page.evaluate(() => window.spineQualification.active!.destroy());

    if (pageErrors.length > 0) {
      throw new Error(pageErrors.join('\n'));
    }

    report.browsers.push({
      ...metadata,
      browserVersion: browser.version(),
      status: metadata.warnings.length > 0 ? 'PASS_WITH_WARNINGS' : 'PASS',
      clips,
      midpoint,
      end,
    });
  } finally {
    await context.close();
  }

  const videoContext = await browser.newContext({
    viewport: { width: 800, height: 700 },
    deviceScaleFactor: 1,
    recordVideo: { dir: directory, size: { width: 800, height: 700 } },
  });
  const videoPage = await videoContext.newPage();
  const video = videoPage.video()!;

  try {
    await openCase(videoPage, origin, fixture, backend);

    const motion = await videoPage.evaluate(animation => window.spineQualification.active!.motion(animation, 3), fixture.motion);

    writeFileSync(
      join(directory, 'captures.json'),
      `${JSON.stringify({ fixture, backend, sourceHead, sourceHash, motion, stills: 'setup and exact midpoint/end simulation times; video is a wall-clock observation' }, null, 2)}\n`,
    );
    await videoPage.evaluate(() => window.spineQualification.active!.destroy());
  } finally {
    await videoContext.close();
  }

  renameSync(await video.path(), join(directory, 'motion.webm'));
  console.log(`[spine] Rendered ${backend}/${fixture.id}: setup, every clip, stills, and motion.`);
  saveReport();
};

const renderCases = async (): Promise<void> => {
  const temporary = mkdtempSync(join(tmpdir(), 'exojs-spine-browser-'));
  const bundle = join(temporary, 'browser.js');

  await build({
    entryPoints: [join(import.meta.dirname, 'spine-browser.ts')],
    outfile: bundle,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['@codexo/exojs', '@codexo/exojs/*'],
    logLevel: 'warning',
  });

  const allowedAssets = new Set(manifest.files.map(file => file.path));
  const server = createServer((request, response) => {
    try {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;

      if (path === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(html);

        return;
      }

      const asset = path.startsWith('/assets/') ? decodeURIComponent(path.slice(8)) : '';
      const runtime = path.startsWith('/runtime/') ? decodeURIComponent(path.slice(9)) : '';
      const safeRuntime = runtime !== '' && !runtime.split('/').includes('..') && runtime.endsWith('.js');
      const file =
        path === '/browser.js'
          ? bundle
          : allowedAssets.has(asset)
            ? join(assets, asset)
            : safeRuntime
              ? join(repo, 'dist/esm', runtime)
              : null;

      if (file === null || !existsSync(file)) {
        response.writeHead(404);
        response.end();

        return;
      }

      const mime: Record<string, string> = {
        '.js': 'text/javascript',
        '.json': 'application/json',
        '.png': 'image/png',
        '.atlas': 'text/plain',
      };

      response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(readFileSync(file));
    } catch (error) {
      response.writeHead(500);
      response.end(String(error));
    }
  });

  try {
    await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));

    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const backends: ReadonlyArray<'webgl2' | 'webgpu'> =
      values.backend === 'both' ? ['webgl2', 'webgpu'] : [values.backend as 'webgl2' | 'webgpu'];

    for (const backend of backends) {
      let browser: Browser | null = null;

      try {
        const profile = browserProfile(backend === 'webgl2' ? 'chromium-webgl2' : 'chromium-webgpu', process.env);

        browser = await chromium.launch({
          ...profile.launchOptions,
          args: [...(profile.launchOptions.args ?? [])],
          headless: profile.headless,
          ...(values['executable-path'] ? { executablePath: values['executable-path'] } : {}),
        });

        for (const fixture of manifest.cases) {
          try {
            await runBrowserCase(browser, origin, fixture, backend);
          } catch (error) {
            fail(`${backend}/${fixture.id}`, error);
          }
        }
      } catch (error) {
        fail(`${backend}/browser`, error);
      } finally {
        await browser?.close();
      }
    }
  } finally {
    await new Promise<void>((done, reject) => server.close(error => (error ? reject(error) : done())));
    rmSync(temporary, { recursive: true, force: true });
  }
};

try {
  await prepareAssets();
  convertCases();

  if (!values['conversion-only']) {
    await renderCases();
  }

  if (hashSourceTree(coreSourceRoots(repo)) !== sourceHash || readSourceStamp(join(repo, 'dist')) !== builtSourceHash) {
    throw new Error('Runtime sources or built output changed during qualification.');
  }

  report.completed = report.failures.length === 0;
} catch (error) {
  fail('qualification', error);
} finally {
  saveReport();
}

process.exitCode = report.completed ? 0 : 1;
console.log(
  `[spine] ${report.completed ? 'PASS' : 'FAIL'}: ${report.conversions.length} conversion cases, ${report.browsers.length} browser cases, ${report.failures.length} failures. Report: ${join(out, 'report.json')}`,
);
