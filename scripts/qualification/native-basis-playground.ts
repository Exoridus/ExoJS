/** Real assembled Playground, UI export, and unchanged downloaded-app browser qualification. */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, createReadStream, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { type Browser, type BrowserContext, chromium, type Frame, type Page } from 'playwright';

import { importProjectArchive } from '../../site/src/lib/project-archive.ts';
import { validateProjectPath } from '../../site/src/lib/project-files.ts';
import { selectBasisTarget } from '../../src/assets/factories/basisTargets.ts';
import { parseKtx2Descriptor } from '../../src/assets/factories/ktx2Descriptor.ts';
import { transcodeBasisReference } from '../../test/assets/basis-reference.ts';
import type { DeliveryBridge, DeliveryReference } from '../../test/qualification/native-basis/playground-entry.ts';
import { automatedBrowserOptions, CHROMIUM_WEBGL2_ARGS } from '../ci/browser-profiles.ts';
import { verifyNativeBasisArtifacts } from '../lib/native-basis-artifacts.ts';
import { hashTreeFiles, readSiteBuildManifest, type SiteBuildFileEntry } from '../pages/site-manifest.ts';
import { coreSourceRoots, hashSourceTree } from '../source-hash.ts';

interface Fixture {
  file: string;
  mode: string;
  width: number;
  height: number;
  alpha: boolean;
  srgb: boolean;
  byteLength: number;
  sha256: string;
}

interface PackageRecord {
  path: string;
  version: string;
  bytes: number;
  sha256: string;
}

interface DistributionReport {
  status: string;
  publishable: boolean;
  productionDefaultChanged: boolean;
  productionUnchanged: boolean;
  startedHead: string;
  finishedHead: string;
  archive: { file: string; bytes: number; sha256: string };
  site: { manifest: { sha256: string }; sourceSha: string; contentHash: string };
  privateCore: { version: string; originalVersion: string };
  projectPackages: { manifest: { sha256: string }; packages: Record<string, PackageRecord> };
  inputCandidate: {
    qualification: {
      artifactAuditPassed: boolean;
      sourceStamp: { sourceHash: string };
      provenance: { commit: string; nativeWorkerSha256: string; referenceWasmSha256: string };
    };
  };
}

interface Observation {
  label: string;
  workers: string[];
  requests: string[];
  requestFailures: Array<{ url: string; error: string | null }>;
  errors: string[];
  console: Array<{ type: string; text: string }>;
  servedFiles: SiteBuildFileEntry[];
  workerResponses: Array<{ url: string; bytes: number; sha256: string; retained: string; userAgent: string; finished: boolean }>;
}

type MonacoWindow = Window & {
  monaco?: { editor: { getEditors(): Array<{ getModel(): unknown; getValue(): string; focus(): void }> } };
};
const files = ['atlas-64x64-etc1s.ktx2', 'gradient-64x64-uastc.ktx2', 'normal-64x64-uastc-zstd.ktx2'];
const textureWorker = /(?:^|\/)ktx2\.worker(?:-[a-z\d_-]+)?\.js$/i;
const forbiddenBasis = /basis_transcoder\.(?:wasm|[mc]?js)(?:[?#]|$)|(?:^|\/)basis\/[^?#]*\.wasm(?:[?#]|$)/i;
const { values } = parseArgs({
  options: {
    distribution: { type: 'string', default: '.workspace/native-basis-distribution-browser/report.json' },
    output: { type: 'string', default: '.workspace/native-basis-playground' },
    headed: { type: 'boolean', default: false },
  },
});
const repository = process.cwd();
const output = resolve(values.output);
const distributionPath = resolve(values.distribution);
assert(output.startsWith(resolve('.workspace') + sep), 'Keep browser evidence in its own directory below .workspace.');
assert.notEqual(join(output, 'report.json'), distributionPath, 'Output must not overwrite the input distribution report.');
mkdirSync(output, { recursive: true });
const directory = mkdtempSync(join(output, 'run-'));
const observations: Observation[] = [];
const commands: Array<Record<string, unknown>> = [];
const checks: string[] = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'preparing',
  startedAt: new Date().toISOString(),
  finishedAt: null,
  scope:
    'Three source profiles through the actual native-selected assembled Playground and its UI-downloaded, unchanged Vite application on Chromium WebGL2. Software delivery evidence, not physical-GPU or performance qualification.',
  productionDefaultChanged: false,
  environment: { node: process.version, platform: process.platform, arch: process.arch },
  browserRequested: { browser: 'chromium', headless: !values.headed, args: CHROMIUM_WEBGL2_ARGS },
  commands,
  checks,
  observations,
};
let browser: Browser | undefined;
let context: BrowserContext | undefined;
let page: Page | undefined;
let application: string | undefined;
let sourceIdentity: { commit: string; hashes: Record<string, string>; core: string; site: string } | undefined;
const servers: Server[] = [];

const hash = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
const hashFile = (file: string): string => hash(readFileSync(file));

const save = (): void => {
  const json = `${JSON.stringify(report, null, 2)}\n`;
  writeFileSync(join(directory, 'report.json'), json);
  writeFileSync(join(output, 'report.json'), json);
};

const passed = (name: string): void => {
  checks.push(name);
  console.log(`Native Playground: ${name}`);
  save();
};

const artifact = (file: string): { file: string; bytes: number; sha256: string } => ({
  file: relative(output, file).split(sep).join('/'),
  bytes: statSync(file).size,
  sha256: hashFile(file),
});

const command = (name: string, executable: string, args: string[], cwd: string): Promise<string> => {
  const startedAt = new Date().toISOString();
  const log = join(directory, `${commands.length}-${name}.log`);

  return new Promise((resolveCommand, reject) => {
    execFile(executable, args, { cwd, encoding: 'utf8', timeout: 300_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      writeFileSync(log, `$ ${executable} ${args.join(' ')}\ncwd=${cwd}\n${stdout}\n${stderr}\n${error?.message ?? ''}\n`);
      commands.push({
        name,
        executable,
        args,
        startedAt,
        finishedAt: new Date().toISOString(),
        passed: error === null,
        log: artifact(log),
      });
      save();

      if (error !== null) {
        reject(new Error(`${name} failed: ${error.message}\n${stdout}\n${stderr}`));
      } else {
        resolveCommand(stdout);
      }
    });
  });
};

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
};

/** Hash the response bytes actually served, and correlate the worker request with Playwright's worker event. */
const serve = async (root: string, base: string, entries: readonly SiteBuildFileEntry[], observation: Observation): Promise<string> => {
  const expected = new Map(entries.map(entry => [entry.path, entry]));
  const seen = new Set<string>();
  const prefix = base.replace(/\/$/, '');
  const server = createServer((request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);

      if (forbiddenBasis.test(path)) {
        observation.errors.push(`Artifact server received a Basis WASM/reference request: ${path}`);
      }

      // The generated application has no icon. An empty conventional favicon
      // response avoids an unrelated automatic 404 without changing its files.
      if (path === `${prefix}/favicon.ico` && !expected.has('favicon.ico')) {
        response.writeHead(204).end();

        return;
      }

      if (path !== prefix && !path.startsWith(`${prefix}/`)) {
        response.writeHead(404).end();

        return;
      }

      let file = resolve(root, `.${path.slice(prefix.length) || '/'}`);
      assert(file === root || file.startsWith(root + sep), 'A browser request escaped its served artifact.');

      try {
        if (statSync(file).isDirectory()) {
          file = join(file, 'index.html');
        }
      } catch {
        response.writeHead(404).end();

        return;
      }

      const name = relative(root, file).split(sep).join('/');
      const body = readFileSync(file);
      const sha256 = hash(body);
      const entry = expected.get(name);
      assert(
        entry !== undefined && entry.size === body.length && entry.sha256 === sha256,
        `Served resource differs from its manifest: ${name}`,
      );

      if (!seen.has(name)) {
        seen.add(name);
        observation.servedFiles.push({ path: name, size: body.length, sha256 });
      }

      if (textureWorker.test(path)) {
        const retained = join(directory, `${observation.label}-worker-${observation.workerResponses.length}.js`);
        writeFileSync(retained, body);
        const record = {
          url: `http://${request.headers.host}${request.url}`,
          bytes: body.length,
          sha256,
          retained: relative(output, retained).split(sep).join('/'),
          userAgent: request.headers['user-agent'] ?? '',
          finished: false,
        };
        observation.workerResponses.push(record);
        response.once('finish', () => {
          record.finished = true;
        });
      }

      response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' }).end(body);
    } catch (error) {
      observation.errors.push(`Artifact server: ${error instanceof Error ? error.message : String(error)}`);
      response.writeHead(500).end();
    }
  });
  servers.push(server);
  await new Promise<void>((resolveServer, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveServer);
  });
  const address = server.address();
  assert(address !== null && typeof address !== 'string');

  return `http://127.0.0.1:${address.port}${base}`;
};

const observe = (label: string, target: Page): Observation => {
  const result: Observation = {
    label,
    workers: [],
    requests: [],
    requestFailures: [],
    errors: [],
    console: [],
    servedFiles: [],
    workerResponses: [],
  };
  observations.push(result);
  target.on('worker', worker => result.workers.push(worker.url()));
  target.on('request', request => result.requests.push(request.url()));
  target.on('requestfailed', request => result.requestFailures.push({ url: request.url(), error: request.failure()?.errorText ?? null }));
  target.on('pageerror', error => result.errors.push(error.message));
  target.on('console', message => {
    result.console.push({ type: message.type(), text: message.text() });

    if (message.type() === 'error') {
      result.errors.push(`Console: ${message.text()}`);
    }
  });

  return result;
};

const editorAction = async (target: Page, name: string): Promise<void> => {
  await target.getByRole('button', { name: 'Editor options', exact: true }).click();
  await target.getByRole('menu', { name: 'Editor options', exact: true }).getByRole('menuitem', { name, exact: true }).click();
};

const requireWorker = (observation: Observation, url: string, sha256: string): void => {
  const workers = observation.workers.filter(worker => textureWorker.test(new URL(worker).pathname));
  assert.deepEqual(workers, [url], 'The actual application must create exactly its expected native texture worker.');
  assert.equal(observation.workerResponses.length, 1, 'The browser must request one actual, uncached texture-worker response.');
  const response = observation.workerResponses[0];
  assert.equal(response.url, url);
  assert.equal(response.sha256, sha256);
  assert(response.finished && response.userAgent.includes('Chrome'), 'The browser worker response must finish on the wire.');
  assert(
    !observation.requests.some(request => forbiddenBasis.test(request)),
    'The browser requested Basis WASM or obsolete reference glue.',
  );
  assert.equal(observation.errors.length, 0, JSON.stringify(observation.errors));
  assert(
    !observation.requestFailures.some(request => textureWorker.test(new URL(request.url).pathname)),
    'A texture-worker request failed.',
  );
};

const requirePixels = (values: number[]): { nonemptyPixels: number; colors: number; sha256: string } => {
  assert.equal(values.length, 68 * 68 * 4);
  assert(values.every(value => Number.isInteger(value) && value >= 0 && value <= 255));
  const colors = new Set<string>();
  let nonemptyPixels = 0;

  for (let y = 0; y < 68; y++) {
    for (let x = 0; x < 68; x++) {
      const pixel = values.slice((y * 68 + x) * 4, (y * 68 + x) * 4 + 4);

      if (x < 2 || y < 2 || x >= 66 || y >= 66) {
        assert.deepEqual(pixel, [0, 0, 0, 0], 'The capture border must retain the independent transparent clear.');
      } else if (pixel[3] > 0) {
        nonemptyPixels++;
        colors.add(pixel.join(','));
      }
    }
  }

  assert(nonemptyPixels > 0 && colors.size > 4, 'A real textured draw must contain visible, spatially varying pixels.');

  return { nonemptyPixels, colors: colors.size, sha256: hash(Uint8Array.from(values)) };
};

save();

try {
  const distribution = JSON.parse(readFileSync(distributionPath, 'utf8')) as DistributionReport;
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const qualification = distribution.inputCandidate.qualification;
  assert.equal(distribution.status, 'passed');
  assert.equal(distribution.productionUnchanged, true);
  assert.equal(distribution.productionDefaultChanged, false);
  assert.equal(distribution.publishable, false);
  assert.equal(distribution.startedHead, commit);
  assert.equal(distribution.finishedHead, commit);
  assert.equal(qualification.provenance.commit, commit);
  assert.equal(qualification.artifactAuditPassed, true);
  const coreSourceHash = hashSourceTree(coreSourceRoots(repository));
  assert.equal(coreSourceHash, qualification.sourceStamp.sourceHash, 'The candidate was built from different core sources.');
  const archive = resolve(dirname(distributionPath), distribution.archive.file);
  assert(archive.startsWith(dirname(distributionPath) + sep));
  assert.equal(statSync(archive).size, distribution.archive.bytes);
  const archiveHash = createHash('sha256');

  for await (const chunk of createReadStream(archive)) {
    archiveHash.update(chunk as Buffer);
  }

  assert.equal(archiveHash.digest('hex'), distribution.archive.sha256, 'The actual Full ZIP differs from its distribution provenance.');
  const site = join(dirname(archive), 'extracted/site');
  const siteManifest = readSiteBuildManifest(site);
  assert.equal(hashFile(join(site, 'site-build.json')), distribution.site.manifest.sha256);
  assert.equal(siteManifest.sourceSha, commit);
  assert.equal(siteManifest.contentHash, distribution.site.contentHash);
  const packagesPath = join(site, 'vendor/project-packages.json');
  const packages = JSON.parse(readFileSync(packagesPath, 'utf8')) as { sourceSha: string; packages: Record<string, PackageRecord> };
  assert.equal(packages.sourceSha, commit);
  assert.equal(hashFile(packagesPath), distribution.projectPackages.manifest.sha256);
  assert.deepEqual(packages.packages, distribution.projectPackages.packages);
  const core = packages.packages['@codexo/exojs'];
  assert.equal(core.version, distribution.privateCore.version);
  const expectedWorker = 'vendor/exojs/esm/assets/factories/basis/ktx2.worker.js';
  const workerHash = hashFile(join(site, expectedWorker));
  assert.equal(workerHash, qualification.provenance.nativeWorkerSha256);
  assert.equal(hashFile('src/assets/factories/basis/basis_transcoder.wasm'), qualification.provenance.referenceWasmSha256);

  const corpus = resolve('test/fixtures/basis-native/corpus');
  const manifest = JSON.parse(readFileSync(join(corpus, 'manifest.json'), 'utf8')) as { fixtures: Fixture[] };
  const fixtures = files.map(file => {
    const fixture = manifest.fixtures.find(candidate => candidate.file === file);
    assert(fixture !== undefined);
    const bytes = Uint8Array.from(readFileSync(join(corpus, file)));
    assert.equal(hash(bytes), fixture.sha256);
    assert.equal(bytes.length, fixture.byteLength);
    const descriptor = parseKtx2Descriptor(bytes.buffer, file);
    const mode = descriptor.universal === 'etc1s' ? 'etc1s' : descriptor.supercompressionScheme === 2 ? 'uastc-zstd' : 'uastc';
    assert(descriptor.universal !== undefined);
    assert.equal(mode, fixture.mode);
    assert.equal(descriptor.pixelWidth, fixture.width);
    assert.equal(descriptor.pixelHeight, fixture.height);
    assert.equal(descriptor.dfd.hasAlpha === true, fixture.alpha);
    assert.equal(descriptor.dfd.transferFunction === 2, fixture.srgb);

    return { fixture, bytes, descriptor };
  });
  const entryFile = resolve('test/qualification/native-basis/playground-entry.ts');
  const authored = readFileSync(entryFile, 'utf8');
  writeFileSync(join(directory, 'authored-main.ts'), authored);
  cpSync(distributionPath, join(directory, 'distribution.json'));
  cpSync(join(site, 'site-build.json'), join(directory, 'site-build.json'));
  cpSync(packagesPath, join(directory, 'project-packages.json'));
  sourceIdentity = {
    commit,
    core: coreSourceHash,
    site: hashSourceTree([resolve('site/src/lib'), resolve('site/src/components')]),
    hashes: Object.fromEntries(
      [
        'scripts/qualification/native-basis-playground.ts',
        'test/qualification/native-basis/playground-entry.ts',
        '.github/workflows/native-basis-rendering.yml',
        'src/assets/factories/basisTargets.ts',
        'src/assets/factories/ktx2Descriptor.ts',
        'test/assets/basis-reference.ts',
        'src/assets/factories/basis/basis_transcoder.mjs',
        'src/assets/factories/basis/basis_transcoder.wasm',
        'test/fixtures/basis-native/corpus/manifest.json',
        'site/public/preview.html',
        'site/scripts/sync-exo-vendor.ts',
        'site/scripts/sync-project-packages.ts',
        'scripts/qualification/native-basis-distribution.ts',
      ].map(file => [file, hashFile(file)]),
    ),
  };
  report.provenance = {
    commit,
    dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0,
    qualification,
    privateCore: distribution.privateCore,
    assembledArchive: distribution.archive,
    sourceIdentity,
    distribution: artifact(join(directory, 'distribution.json')),
    siteManifest: artifact(join(directory, 'site-build.json')),
    projectPackages: artifact(join(directory, 'project-packages.json')),
    fixtures: fixtures.map(({ fixture, descriptor }) => ({ ...fixture, descriptor })),
  };
  report.status = 'running';
  passed('Exact-head extracted native distribution and independent fixture metadata');

  const qualify = async (frame: Frame, label: string): Promise<Array<Record<string, unknown>>> => {
    await frame.waitForFunction(
      () => {
        const bridge = Reflect.get(globalThis, 'nativeBasisDelivery') as DeliveryBridge | undefined;

        return bridge?.snapshot.ready === true || bridge?.snapshot.error !== undefined;
      },
      undefined,
      { timeout: 120_000 },
    );
    const state = await frame.evaluate(() => (Reflect.get(globalThis, 'nativeBasisDelivery') as DeliveryBridge).snapshot);
    assert.equal(state.ready, true, JSON.stringify(state));
    assert.equal(state.error, undefined);
    assert.deepEqual(state.errors, []);
    assert.equal(state.backend, 'webgl2');
    assert(state.renderer !== null);
    assert.deepEqual(
      state.textures.map(texture => texture.file),
      files,
    );
    report[`${label}Environment`] = { backend: state.backend, renderer: state.renderer, formats: state.formats };
    const cases: Array<Record<string, unknown>> = [];

    for (const [index, actual] of state.textures.entries()) {
      const { fixture, bytes, descriptor } = fixtures[index];
      const selected = selectBasisTarget(state.formats, fixture.alpha, fixture.srgb);
      assert(selected.format !== undefined, 'This delivery profile requires an actually supported compressed target.');
      assert.equal(actual.format, selected.format);
      assert.equal(actual.width, descriptor.pixelWidth);
      assert.equal(actual.height, descriptor.pixelHeight);
      assert.equal(actual.colorSpace, fixture.srgb ? 'srgb' : 'linear-srgb');
      assert.equal(actual.alphaMode, descriptor.dfd.flags === 1 ? 'premultiplied' : 'straight');
      const expected = await transcodeBasisReference(bytes, selected.id);
      assert.equal(actual.levels.length, descriptor.levelCount);
      assert.equal(expected.length, descriptor.levelCount);
      const reference: DeliveryReference = {
        file: actual.file,
        format: selected.format,
        colorSpace: actual.colorSpace,
        alphaMode: actual.alphaMode,
        levels: expected.map((data, level) => ({
          width: Math.max(1, descriptor.pixelWidth >> level),
          height: Math.max(1, descriptor.pixelHeight >> level),
          data: Array.from(data),
        })),
      };
      assert.deepEqual(actual.levels, reference.levels, `Every authored mip must match the official target bytes: ${actual.file}`);
      const pixels = await frame.evaluate(
        payload => (Reflect.get(globalThis, 'nativeBasisDelivery') as DeliveryBridge).reference(payload),
        reference,
      );
      const pixelEvidence = requirePixels(actual.pixels);
      assert.deepEqual(actual.pixels, pixels, `Actual ExoJS GPU readback differs from official compressed blocks: ${actual.file}`);
      const pixelFile = join(directory, `${label}-${actual.file}.rgba`);
      const oracleFile = join(directory, `${label}-${actual.file}.reference.rgba`);
      writeFileSync(pixelFile, Uint8Array.from(actual.pixels));
      writeFileSync(oracleFile, Uint8Array.from(pixels));
      cases.push({
        file: actual.file,
        mode: fixture.mode,
        width: actual.width,
        height: actual.height,
        format: actual.format,
        colorSpace: actual.colorSpace,
        alphaMode: actual.alphaMode,
        basisTarget: selected.id,
        levels: expected.map((data, level) => ({
          level,
          width: reference.levels[level].width,
          height: reference.levels[level].height,
          bytes: data.length,
          sha256: hash(data),
        })),
        byteExact: true,
        gpuExact: true,
        pixels: pixelEvidence,
        readback: artifact(pixelFile),
        referenceReadback: artifact(oracleFile),
      });
    }

    const final = await frame.evaluate(() => (Reflect.get(globalThis, 'nativeBasisDelivery') as DeliveryBridge).snapshot);
    assert(final.ready && final.error === undefined && final.errors.length === 0, JSON.stringify(final));
    report[`${label}Cases`] = cases;
    save();

    return cases;
  };

  browser = await chromium.launch(automatedBrowserOptions('chromium', { headless: !values.headed, args: [...CHROMIUM_WEBGL2_ARGS] }));
  report.browserVersion = browser.version();
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  context.setDefaultTimeout(30_000);
  page = await context.newPage();
  const previewObservation = observe('playground', page);
  const baseUrl = await serve(site, siteManifest.basePath, siteManifest.files, previewObservation);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(baseUrl).origin });
  await page.goto(new URL('playground/', baseUrl).href, { waitUntil: 'networkidle', timeout: 60_000 });
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.getByRole('radio', { name: /Blank project/ }).check();
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  await page.locator('[data-project-editor]').waitFor();
  await page.waitForFunction(() => Boolean((window as MonacoWindow).monaco?.editor.getEditors()[0]?.getModel()));
  await page.locator('[data-typings-status="loading"]').waitFor({ state: 'detached', timeout: 60_000 });
  await page.waitForFunction(
    () => [...document.querySelectorAll('iframe')].some(iframe => iframe.contentDocument?.querySelector('canvas')),
    undefined,
    { timeout: 60_000 },
  );
  const previewOptions = page.locator('summary[aria-label="Preview options"]');
  await previewOptions.click();
  await page.getByRole('checkbox', { name: 'Auto-run', exact: true }).uncheck();
  await previewOptions.click();
  const explorerToggle = page.getByRole('button', { name: /^(Show|Hide) file explorer$/ });

  if ((await explorerToggle.getAttribute('aria-expanded')) !== 'true') {
    await explorerToggle.click();
  }

  const explorer = page.getByRole('navigation', { name: 'Project files', exact: true });
  await explorer.getByTitle('src/main.ts', { exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'File explorer actions', exact: true }).click();
  await page
    .getByRole('menu', { name: 'File explorer actions', exact: true })
    .getByRole('menuitem', { name: 'Import files', exact: true })
    .click();
  await (await chooser).setFiles(files.map(file => join(corpus, file)));

  for (const file of files) {
    await explorer.getByTitle(`public/assets/${file}`, { exact: true }).waitFor();
  }

  await explorer.getByTitle('src/main.ts', { exact: true }).click();
  await page.evaluate(async source => {
    await navigator.clipboard.writeText(source);
    (window as MonacoWindow).monaco!.editor.getEditors()[0].focus();
  }, authored);
  await page.keyboard.press('ControlOrMeta+A');
  // Use Monaco's ordinary paste path; typed multiline input applies indentation character by character.
  await page.keyboard.press('ControlOrMeta+V');

  try {
    await page.waitForFunction(source => (window as MonacoWindow).monaco!.editor.getEditors()[0].getValue() === source, authored);
  } finally {
    // Retain complete source even when the exact-content wait fails and an assertion diff would be truncated.
    const actual = await page.evaluate(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].getValue());
    const editedFile = join(directory, 'editor-main.ts');
    writeFileSync(editedFile, actual);
    report.editorInput = {
      method: 'Clipboard writeText and ControlOrMeta+V',
      clipboardOrigin: new URL(baseUrl).origin,
      actual: artifact(editedFile),
      matchesAuthored: actual === authored,
    };
    save();
  }

  await page.locator('[data-project-id] > header [data-status="saved"]').waitFor();
  assert.equal(await page.evaluate(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].getValue()), authored);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('iframe')].some(iframe => {
        const target = iframe.contentWindow;

        return target !== null && Reflect.has(target, 'nativeBasisDelivery');
      }),
    undefined,
    { timeout: 120_000 },
  );
  const preview = page.frames().find(frame => frame.url().includes('preview.html'));
  assert(preview !== undefined);
  const previewCases = await qualify(preview, 'playground');
  requireWorker(previewObservation, new URL(expectedWorker, baseUrl).href, workerHash);
  const previewPng = join(directory, 'playground.png');
  await page.screenshot({ path: previewPng, fullPage: true });
  const previewAfterCapture = await preview.evaluate(() => (Reflect.get(globalThis, 'nativeBasisDelivery') as DeliveryBridge).snapshot);
  assert(previewAfterCapture.ready && previewAfterCapture.error === undefined && previewAfterCapture.errors.length === 0);
  requireWorker(previewObservation, new URL(expectedWorker, baseUrl).href, workerHash);
  report.playgroundScreenshot = artifact(previewPng);
  passed('Real UI file import, keyboard editing, Run, nested native worker and compressed GPU readback');

  const downloading = page.waitForEvent('download');
  await editorAction(page, 'Export project');
  const download = await downloading;
  const zip = join(directory, 'ui-export.zip');
  await download.saveAs(zip);
  assert.equal(await download.failure(), null);
  assert(statSync(zip).size <= 32 * 1024 * 1024, 'The three-texture core-only export exceeded its bounded archive size.');
  report.download = { ...artifact(zip), suggestedFilename: download.suggestedFilename() };
  const project = await importProjectArchive(new Blob([Uint8Array.from(readFileSync(zip))]));
  assert.equal(project.engine.sourceSha, commit);
  assert.equal(project.engine.versionId, 'current');
  assert.equal(project.engine.packageVersion, core.version);
  assert.equal(project.entryPath, 'src/main.ts');
  const main = project.files['src/main.ts'];
  assert(main.kind === 'text' && main.content === authored, 'The actual UI export changed authored application source.');

  for (const { fixture } of fixtures) {
    const file = project.files[`public/assets/${fixture.file}`];
    assert(file.kind === 'asset');
    assert.equal(hash(new Uint8Array(await file.blob.arrayBuffer())), fixture.sha256);
  }

  application = mkdtempSync(join(tmpdir(), 'exojs-native-playground-'));
  const listing = await command('list-export', 'unzip', ['-Z1', zip], repository);
  const archivePaths = listing.trim().split('\n');
  assert(archivePaths.length > 0 && archivePaths.length < 64);
  assert.equal(new Set(archivePaths).size, archivePaths.length);

  for (const path of archivePaths) {
    validateProjectPath(path);
  }

  await command('extract-export', 'unzip', ['-q', zip, '-d', application], repository);
  const archiveManifest = JSON.parse(readFileSync(join(application, 'exo-playground.json'), 'utf8')) as { runnable: boolean };
  assert.equal(archiveManifest.runnable, true);
  const tarball = join(application, 'vendor/codexo-exojs.tgz');
  assert.equal(statSync(tarball).size, core.bytes);
  assert.equal(hashFile(tarball), core.sha256);
  const generated = hashTreeFiles(application);
  const generatedPackage = JSON.parse(readFileSync(join(application, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    private: boolean;
  };
  assert.equal(generatedPackage.private, true);
  assert.equal(generatedPackage.scripts.build, 'tsc && vite build');
  assert.deepEqual(generatedPackage.dependencies, { '@codexo/exojs': 'file:./vendor/codexo-exojs.tgz' });
  report.exportedInputs = generated;
  report.exportedPackage = generatedPackage;
  requireWorker(previewObservation, new URL(expectedWorker, baseUrl).href, workerHash);
  passed('Actual runnable UI download, source/assets preserved and exact native core tarball');
  await context.close();
  context = undefined;
  page = undefined;

  await command('install-export', 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--strict-peer-deps'], application);
  const installed = join(application, 'node_modules/@codexo/exojs');
  assert(realpathSync(installed).startsWith(realpathSync(application) + sep), 'The downloaded app must install outside the workspace.');
  const installedMetadata = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')) as { private: boolean; version: string };
  assert.equal(installedMetadata.private, true);
  assert.equal(installedMetadata.version, core.version);

  for (const worker of ['basis/ktx2.worker.js', 'esm/assets/factories/basis/ktx2.worker.js']) {
    assert.equal(hashFile(join(installed, 'dist', worker)), workerHash);
  }

  report.installedAudit = verifyNativeBasisArtifacts(join(installed, 'dist'), { javaScript: 'basis-workers' });
  report.installedTooling = Object.fromEntries(
    ['typescript', 'vite'].map(name => [
      name,
      (JSON.parse(readFileSync(join(application!, 'node_modules', name, 'package.json'), 'utf8')) as { version: string }).version,
    ]),
  );
  await command('build-export', 'npm', ['run', 'build'], application);

  for (const file of generated) {
    assert.equal(
      hashFile(join(application, file.path)),
      file.sha256,
      `Install/build changed downloaded source or configuration: ${file.path}`,
    );
  }

  cpSync(join(application, 'package-lock.json'), join(directory, 'exported-package-lock.json'));
  report.packageLock = artifact(join(directory, 'exported-package-lock.json'));
  const emitted = join(directory, 'emitted');
  cpSync(join(application, 'dist'), emitted, { recursive: true });
  const emittedFiles = hashTreeFiles(emitted);
  const emittedWorkers = emittedFiles.filter(file => textureWorker.test(file.path));
  assert.equal(emittedWorkers.length, 1, 'Vite must automatically emit exactly one native texture worker.');
  report.emittedAudit = verifyNativeBasisArtifacts(emitted, { javaScript: 'basis-workers' });
  report.emittedFiles = emittedFiles;
  report.unchangedExportedInputs = true;
  passed('Downloaded app installed with strict peers and built with its unchanged declared configuration');

  context = await browser.newContext({ viewport: { width: 800, height: 400 }, deviceScaleFactor: 1 });
  context.setDefaultTimeout(30_000);
  page = await context.newPage();
  const exportedObservation = observe('exported', page);
  const exportedUrl = await serve(emitted, '/', emittedFiles, exportedObservation);
  await page.goto(exportedUrl, { waitUntil: 'networkidle', timeout: 60_000 });
  const exportedCases = await qualify(page.mainFrame(), 'exported');
  requireWorker(exportedObservation, new URL(emittedWorkers[0].path, exportedUrl).href, emittedWorkers[0].sha256);
  assert.deepEqual(
    exportedCases.map(item => item.pixels),
    previewCases.map(item => item.pixels),
    'Preview and exported application GPU pixels differ.',
  );
  const exportedPng = join(directory, 'exported.png');
  await page.screenshot({ path: exportedPng, fullPage: true });
  const exportedAfterCapture = await page.evaluate(() => (Reflect.get(globalThis, 'nativeBasisDelivery') as DeliveryBridge).snapshot);
  assert(exportedAfterCapture.ready && exportedAfterCapture.error === undefined && exportedAfterCapture.errors.length === 0);
  requireWorker(exportedObservation, new URL(emittedWorkers[0].path, exportedUrl).href, emittedWorkers[0].sha256);
  report.exportedScreenshot = artifact(exportedPng);
  report.previewExportedPixelsExact = true;
  passed('Actual Vite worker response/execution and identical nonempty compressed GPU rendering');
  report.status = 'passed';
} catch (error) {
  report.status = 'failed';
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);

  if (page !== undefined && !page.isClosed()) {
    try {
      const file = join(directory, 'failure.png');
      await page.screenshot({ path: file, fullPage: true, timeout: 10_000 });
      report.failureScreenshot = artifact(file);
    } catch (failure) {
      report.failureScreenshotError = String(failure);
    }
  }
} finally {
  for (const cleanup of [
    async () => {
      await context?.close();
    },
    async () => {
      await browser?.close();
    },
    ...servers.map(server => async () => {
      server.closeAllConnections();
      await new Promise<void>((resolveServer, reject) => server.close(error => (error ? reject(error) : resolveServer())));
    }),
    async () => {
      if (application !== undefined) {
        rmSync(application, { recursive: true, force: true });
      }
    },
  ]) {
    try {
      await cleanup();
    } catch (error) {
      report.status = 'failed';
      report.cleanupErrors = [...((report.cleanupErrors as string[] | undefined) ?? []), String(error)];
    }
  }

  if (sourceIdentity !== undefined) {
    try {
      const finishedIdentity = {
        commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        core: hashSourceTree(coreSourceRoots(repository)),
        site: hashSourceTree([resolve('site/src/lib'), resolve('site/src/components')]),
        hashes: Object.fromEntries(Object.keys(sourceIdentity.hashes).map(file => [file, hashFile(file)])),
      };
      report.finishedSourceIdentity = finishedIdentity;
      assert.deepEqual(finishedIdentity, sourceIdentity, 'Source code or HEAD changed during browser qualification.');
      report.sourceIdentityUnchanged = true;
    } catch (error) {
      report.status = 'failed';
      report.sourceIdentityUnchanged = false;
      report.provenanceError = error instanceof Error ? error.message : String(error);
    }
  }

  report.finishedAt = new Date().toISOString();
  save();
  console.log(`${report.status}: ${join(directory, 'report.json')}`);
  process.exitCode = report.status === 'passed' ? 0 : 1;
}
