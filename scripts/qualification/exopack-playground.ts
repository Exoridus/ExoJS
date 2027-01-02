/**
 * Real native example through the unmodified Playground preview document.
 * Requires pnpm build, pnpm --filter @codexo/exojs-assets build and
 * node --import tsx scripts/generate-examples.ts. Then run:
 * node --import tsx scripts/qualification/exopack-playground.ts
 * Optional: --browser-executable /path/to/chromium --output /path/to/evidence
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, type Page } from 'playwright';

import { automatedBrowserOptions, CHROMIUM_WEBGL2_ARGS } from '../ci/browser-profiles.ts';
import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../source-hash.ts';

const { values } = parseArgs({
  options: {
    'browser-executable': { type: 'string' },
    output: { type: 'string', default: '.workspace/exopack-playground' },
    serve: { type: 'boolean', default: false },
  },
});
const root = process.cwd();
const buildSourceHash = hashSourceTree(coreSourceRoots(root));
assert.equal(
  readSourceStamp(join(root, 'dist')),
  buildSourceHash,
  'Build current production artifacts before recording the native example.',
);
const output = resolve(values.output);
assert(output.startsWith(resolve('.workspace') + sep), 'Keep browser evidence in its own directory below .workspace.');
mkdirSync(output, { recursive: true });
const mappings = [
  ['/vendor/exojs/esm/', resolve('dist/esm')],
  ['/vendor/exojs-assets/esm/', resolve('packages/exojs-assets/dist')],
  ['/vendor/exojs-assets/media/', resolve('packages/exojs-assets/media')],
  ['/examples/', resolve('examples')],
  ['/', resolve('site/public')],
] as const;
const contentTypes: Readonly<Record<string, string>> = {
  '.js': 'text/javascript',
  '.html': 'text/html',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const requests: Array<{ path: string; range: string | null; status: number; bytes: number }> = [];
const errors: string[] = [];
const checks: string[] = [];
const observations: unknown[] = [];
const required = [
  'dist/esm/index.js',
  'dist/esm/assets/exopack/index.js',
  'packages/exojs-assets/dist/index.js',
  'examples/shared/runtime.js',
  'examples/application-scenes/native-exopack.js',
];

for (const file of required) {
  assert(existsSync(file), `Build required artifact: ${file}`);
}

const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  scope:
    'Actual native example and Playground preview document using built packages. Chromium software WebGL2 functional and visual evidence; no physical GPU or timing qualification.',
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  buildSourceHash,
  artifacts: Object.fromEntries(required.map(file => [file, createHash('sha256').update(readFileSync(file)).digest('hex')])),
  checks,
  observations,
  requests,
  errors,
};
const save = (): void => writeFileSync(join(output, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  const mapping = mappings.find(([prefix]) => path.startsWith(prefix));
  assert(mapping !== undefined);
  const [prefix, directory] = mapping;
  const file = resolve(directory, path.slice(prefix.length));

  if (!file.startsWith(directory + sep) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end();

    return;
  }

  const size = statSync(file).size;
  const range = request.headers.range;
  const parts = range === undefined ? null : /^bytes=(\d+)-(\d+)$/u.exec(range);
  const start = parts === null ? 0 : Number(parts[1]);
  const end = parts === null ? size - 1 : Number(parts[2]);

  if (range !== undefined && (parts === null || start > end || end >= size)) {
    response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();

    return;
  }

  const status = range === undefined ? 200 : 206;
  const bytes = end - start + 1;
  requests.push({ path, range: range ?? null, status, bytes });
  response.writeHead(status, {
    'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream',
    'Content-Length': bytes,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    ...(range === undefined ? {} : { 'Content-Range': `bytes ${start}-${end}/${size}` }),
  });

  if (request.method === 'HEAD') {
    response.end();
  } else {
    createReadStream(file, { start, end }).pipe(response);
  }
});
await new Promise<void>(resolveListening => server.listen(0, '127.0.0.1', resolveListening));
const address = server.address();
assert(address !== null && typeof address !== 'string');
const url = `http://127.0.0.1:${address.port}/preview.html?renderer=webgl2&no-cache=qualification`;
console.log(`ExoPack native preview: ${url}`);

// Every operation below reaches the actual example's native controls or its
// diagnostic state. No substitute scene or modified engine is bundled here.
const hook = 'window.__EXO_EXOPACK__';
const state = async (page: Page): Promise<Record<string, unknown>> =>
  page.evaluate(`(() => {
  const {app,scene} = ${hook};
  return {mounted:scene.mounted, mountBlocks:scene.mountBlocks, count:scene.pack.count,
    stats:scene.pack.stats, amber:scene.regions.Amber !== null, azure:scene.regions.Azure !== null,
    shared:scene.regions.Amber !== null && scene.regions.Azure !== null && scene.regions.Amber.relay === scene.regions.Azure.relay,
    claims:app.loader.inspect().find(row=>row.aliases.includes('shared/beacon.json'))?.claims ?? 0,
    slice:scene.slice?.length ?? 0, sliceReads:scene.sliceReads, sliceOffset:scene.sliceOffset,
    resources:app.loader.inspect().map(row=>({aliases:row.aliases,claims:row.claims})), backend:app.backend.backendType};
})()`);

const clickAction = async (page: Page, action: string): Promise<void> => {
  const point = await page.evaluate(
    ({ actionName }) => {
      const bridge = (
        window as unknown as {
          __EXO_EXOPACK__: {
            app: { width: number; height: number; canvas: HTMLCanvasElement };
            scene: { panel: { actions: Record<string, { getBounds(): { x: number; y: number; width: number; height: number } }> } };
          };
        }
      ).__EXO_EXOPACK__;
      const bounds = bridge.scene.panel.actions[actionName].getBounds();
      const canvas = bridge.app.canvas.getBoundingClientRect();

      return {
        x: canvas.x + ((bounds.x + bounds.width / 2) * canvas.width) / bridge.app.width,
        y: canvas.y + ((bounds.y + bounds.height / 2) * canvas.height) / bridge.app.height,
      };
    },
    { actionName: action },
  );
  await page.mouse.click(point.x, point.y);
};

if (values.serve) {
  console.log(
    'Load /preview.html, then inject import("/examples/application-scenes/native-exopack.js") after __EXO_PROJECT_PREVIEW_READY__.',
  );
} else {
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let page: Page | undefined;
  let video: ReturnType<Page['video']> = null;

  try {
    browser = await chromium.launch(
      automatedBrowserOptions('chromium', {
        headless: true,
        args: [...CHROMIUM_WEBGL2_ARGS],
        ...(values['browser-executable'] === undefined ? {} : { executablePath: values['browser-executable'] }),
      }),
    );
    page = await browser.newPage({
      viewport: { width: 1280, height: 820 },
      deviceScaleFactor: 1,
      recordVideo: { dir: output, size: { width: 1280, height: 820 } },
    });
    video = page.video();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.evaluate('window.__EXO_PROJECT_PREVIEW_READY__');
    await page.evaluate('import("/examples/application-scenes/native-exopack.js")');
    await page.waitForFunction(`${hook}?.scene.regions.Amber !== null && ${hook}?.scene.panel !== undefined`);
    const initial = await state(page);
    observations.push({ phase: 'initial', ...initial });
    assert.equal(initial.mountBlocks, 0);
    assert.equal(initial.count, 5);
    assert.equal(initial.amber, true);
    assert.equal(initial.azure, false);
    assert.equal(initial.claims, 1);
    checks.push('Mount loads zero payload blocks; only the explicitly requested Amber scope is resident.');
    await page.screenshot({ path: join(output, 'initial.png') });

    await page.evaluate(`${hook}.scene.panel.set('region', 'Azure')`);
    await clickAction(page, 'Load region');
    await page.waitForFunction(`${hook}.scene.regions.Azure !== null && !${hook}.scene.busy`);
    const shared = await state(page);
    observations.push({ phase: 'shared', ...shared });
    assert.equal(shared.shared, true);
    assert.equal(shared.claims, 2);
    checks.push('A native button loads Azure; two independent scopes hold one shared relay object.');

    await page.evaluate(`${hook}.scene.panel.set('mounted', false)`);
    await page.waitForFunction(`!${hook}.scene.mounted && !${hook}.scene.busy`);
    const unmounted = await state(page);
    assert.equal(unmounted.amber, true);
    assert.equal(unmounted.azure, true);
    assert.equal(unmounted.claims, 2);
    observations.push({ phase: 'unmounted', ...unmounted });
    checks.push('Unmount preserves both regions and their two legitimate relay claims.');
    await clickAction(page, 'Read next block');
    await page.waitForFunction(`${hook}.scene.sliceReads === 1 && !${hook}.scene.busy`);
    const partial = await state(page);
    assert.equal(partial.slice, 1024);
    const partialBlocks =
      (partial.stats as { fetchedBlocks: number }).fetchedBlocks - (unmounted.stats as { fetchedBlocks: number }).fetchedBlocks;
    assert.equal(partialBlocks, 1);
    observations.push({ phase: 'partial', ...partial });
    checks.push('A native button reads 1 KiB of a 64 KiB asset using exactly one new 4 KiB block after unmount.');
    await page.screenshot({ path: join(output, 'shared-unmounted-stream.png') });
    const rotation = await page.evaluate<number>(`${hook}.scene.relay.rotation`);
    await page.waitForFunction(`${hook}.scene.relay.rotation > ${rotation + 0.18}`);
    checks.push(
      'The shared relay continues rotating while its resources remain owned after unmount; video records the actual native scene.',
    );

    await clickAction(page, 'Release region');
    await page.waitForFunction(`${hook}.scene.regions.Azure === null && !${hook}.scene.busy`);
    const releasedOne = await state(page);
    assert.equal(releasedOne.amber, true);
    assert.equal(releasedOne.claims, 1);
    await page.evaluate(`${hook}.scene.panel.set('region', 'Amber')`);
    await clickAction(page, 'Release region');
    await page.waitForFunction(`${hook}.scene.regions.Amber === null && !${hook}.scene.busy`);
    const releasedBoth = await state(page);
    assert.equal(releasedBoth.claims, 0);
    observations.push({ phase: 'released', ...releasedBoth });
    checks.push('Releasing one scope preserves the other; releasing the last owner frees the relay resource.');
    await page.screenshot({ path: join(output, 'released.png') });

    const packRequests = requests.filter(request => request.path.endsWith('.exopack'));
    assert(packRequests.length > 2);
    assert(packRequests.every(request => request.status === 206 && request.range !== null));
    assert.equal(errors.length, 0, errors.join('\n'));
    checks.push('All container GETs use HTTP 206 ranges; no whole-container request or uncaught browser error.');
    report.browser = await browser.version();
    assert.equal(hashSourceTree(coreSourceRoots(root)), buildSourceHash, 'Production sources changed during the native example capture.');
    report.status = 'passed';
    console.log(`ExoPack native preview: ${checks.length} checks passed; evidence ${relative(root, output)}`);
  } catch (error) {
    report.status = 'failed';
    report.error = error instanceof Error ? error.stack : String(error);

    throw error;
  } finally {
    try {
      await page?.close();

      if (video !== null) {
        await video.saveAs(join(output, 'motion.webm'));
        await video.delete();
        report.video = 'motion.webm';
        report.videoScope =
          'Observed native control sequence and rotating shared relay, without deterministic frame-count or physical-GPU claims.';
      }
    } finally {
      save();
      await browser?.close();
      await new Promise<void>((resolveClose, rejectClose) => server.close(error => (error ? rejectClose(error) : resolveClose())));
    }
  }
}
