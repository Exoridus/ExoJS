import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';

import { CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../ci/browser-profiles.ts';

interface Selection {
  asset: string;
  codec: string;
  requestedTarget: string;
  mip: number;
  sampling: string;
  footprint: number;
}

interface LabState extends Partial<Selection> {
  ready: boolean;
  generation?: number;
  error?: string;
  gpuExact?: boolean;
  byteExact?: boolean;
  loaderExact?: boolean;
  visiblePixels?: number;
  renderingErrors?: string[];
  backend?: string;
  qualification?: { artifactAuditPassed?: boolean; provenance?: unknown; sourceStamp?: unknown };
}

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:34157' },
    backend: { type: 'string', default: 'webgl2' },
    output: { type: 'string', default: '.workspace/visual-review/current/native-basis' },
    assets: { type: 'string', default: 'atlas-64x64,normal-64x64,transparent-64x64,gradient-64x64,pixel-art-64x64,detail-64x64' },
    chromium: { type: 'string' },
    headed: { type: 'boolean', default: false },
    hardware: { type: 'boolean', default: false },
  },
});

if (!['webgl2', 'webgpu'].includes(values.backend)) {
  throw new Error('Choose webgl2 or webgpu.');
}

const output = resolve(values.output);
mkdirSync(output, { recursive: true });
const args = values.hardware ? [] : [...(values.backend === 'webgpu' ? CHROMIUM_WEBGPU_ARGS : CHROMIUM_WEBGL2_ARGS)];
const errors: string[] = [];
const cases: unknown[] = [];
const startedAt = new Date().toISOString();
let browser: Browser | undefined;
let context: BrowserContext | undefined;
let current: Partial<Selection> | undefined;
let passed = false;

const stateOf = async (page: Page): Promise<LabState> =>
  page.evaluate(() => (window as unknown as { nativeBasisLab: LabState }).nativeBasisLab);

const waitForSelection = async (page: Page, expected: Selection, after: number): Promise<LabState> => {
  await page.waitForFunction(
    ({ selection, previous }) => {
      const state = (window as unknown as { nativeBasisLab?: LabState }).nativeBasisLab;

      if (state?.error !== undefined) {
        return true;
      }

      return (
        state?.ready === true &&
        (state.generation ?? 0) > previous &&
        Object.entries(selection).every(([key, value]) => state[key as keyof LabState] === value)
      );
    },
    { selection: expected, previous: after },
    { timeout: 120000 },
  );
  const state = await stateOf(page);

  if (
    state.ready !== true ||
    state.gpuExact !== true ||
    state.byteExact !== true ||
    state.loaderExact !== true ||
    (state.visiblePixels ?? 0) < 1 ||
    state.backend !== values.backend ||
    state.qualification?.artifactAuditPassed !== true ||
    (state.renderingErrors?.length ?? 0) > 0
  ) {
    throw new Error(`Native rendering qualification failed: ${JSON.stringify(state)}`);
  }

  return state;
};

const select = async (page: Page, selection: Selection): Promise<LabState> => {
  const previous = (await stateOf(page)).generation ?? 0;
  current = selection;
  await page.evaluate(expected => {
    for (const [id, value] of Object.entries({
      target: expected.requestedTarget,
      mip: expected.mip,
      filter: expected.sampling,
      footprint: expected.footprint,
    })) {
      const field = document.getElementById(id) as HTMLSelectElement;

      if (![...field.options].some(option => option.value === String(value))) {
        throw new Error(`Missing ${id} option ${value}.`);
      }

      field.value = String(value);
    }

    document.getElementById('target')?.dispatchEvent(new Event('change', { bubbles: true }));
  }, selection);

  return waitForSelection(page, selection, previous);
};

try {
  browser = await chromium.launch({
    headless: !values.headed,
    args,
    ...(values.chromium === undefined ? {} : { executablePath: values.chromium }),
  });
  context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));

  for (const asset of values.assets.split(',')) {
    for (const codec of ['etc1s', 'uastc', 'uastc-zstd']) {
      const initial: Selection = { asset, codec, requestedTarget: 'auto', mip: 0, sampling: 'nearest', footprint: 1 };
      current = initial;
      const url = new URL(values.url);
      url.search = new URLSearchParams({ backend: values.backend, asset, codec }).toString();
      await page.goto(url.href);
      const initialState = await waitForSelection(page, initial, 0);
      const caption = `${values.backend}-${asset}-${codec}`;
      await page.screenshot({ path: resolve(output, `${caption}.png`), fullPage: true });
      cases.push({
        ...initialState,
        screenshot: `${caption}.png`,
        caption:
          'Actual ExoJS original, decoded reference, WASM target and ordinary-loader native target; matched target readbacks are exact.',
      });
      const targets = await page
        .locator('#target option')
        .evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(value => value !== 'auto'));
      const maxMip = (await page.locator('#mip option').count()) - 1;

      for (const requestedTarget of targets) {
        for (const sampling of [
          { mip: 0, sampling: 'nearest', footprint: 1 },
          { mip: Math.min(1, maxMip), sampling: 'nearest', footprint: 1 },
          { mip: Math.min(4, maxMip), sampling: 'linear', footprint: 1 },
          { mip: maxMip, sampling: 'nearest', footprint: 1 },
          { mip: Math.min(2, maxMip), sampling: 'mips', footprint: 0.75 },
        ]) {
          const state = await select(page, { asset, codec, requestedTarget, ...sampling });
          cases.push(state);
        }
      }

      const fractional = await select(page, {
        asset,
        codec,
        requestedTarget: 'auto',
        mip: Math.min(2, maxMip),
        sampling: 'mips',
        footprint: 0.75,
      });
      await page.screenshot({ path: resolve(output, `${caption}-fractional.png`), fullPage: true });
      cases.push({
        ...fractional,
        screenshot: `${caption}-fractional.png`,
        caption: 'Fractional minification with trilinear filtering of authored mips; target readbacks are exact.',
      });
    }
  }

  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 1100 });
    await page.screenshot({ path: resolve(output, `${values.backend}-layout-${width}.png`), fullPage: true });
  }

  const finalState = await stateOf(page);

  if (!finalState.ready || finalState.error !== undefined || (finalState.renderingErrors?.length ?? 0) > 0) {
    throw new Error(`Renderer reported a late failure: ${JSON.stringify(finalState)}`);
  }

  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }

  passed = true;
} catch (error) {
  errors.push(error instanceof Error ? error.message : String(error));

  throw error;
} finally {
  writeFileSync(
    resolve(output, 'evidence.json'),
    `${JSON.stringify(
      {
        status: passed ? 'passed' : 'failed',
        startedAt,
        finishedAt: new Date().toISOString(),
        commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0,
        browser: browser?.version(),
        requestedBackend: values.backend,
        launchArgs: args,
        hardwareRequested: values.hardware,
        note: 'Actual GPU identity and audited candidate source stamp and hashes are retained with every case. A hardware request alone is not hardware qualification.',
        cases,
        failedCase: passed ? undefined : current,
        errors,
      },
      null,
      2,
    )}\n`,
  );
  await context?.close();
  await browser?.close();
}

console.info(`Saved ${cases.length} verified native rendering cases to ${output}`);
