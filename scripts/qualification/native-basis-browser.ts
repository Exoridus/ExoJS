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
  target?: string;
  width?: number;
  height?: number;
  visiblePixels?: number;
  renderingErrors?: string[];
  backend?: string;
  qualification?: { artifactAuditPassed?: boolean; provenance?: unknown; sourceStamp?: unknown };
}

interface LayoutState {
  innerWidth: number;
  innerHeight: number;
  rootClientWidth: number;
  rootClientHeight: number;
  rootScrollWidth: number;
  rootScrollHeight: number;
  panelClientWidth: number;
  panelClientHeight: number;
  panelScrollWidth: number;
  panelScrollLeft: number;
  canvasWidth: number;
  canvasHeight: number;
}

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://127.0.0.1:34157' },
    backend: { type: 'string', default: 'webgl2' },
    output: { type: 'string', default: '.workspace/visual-review/current/native-basis' },
    assets: { type: 'string', default: 'atlas-64x64,normal-64x64,transparent-64x64,gradient-64x64,pixel-art-64x64,detail-64x64' },
    targets: { type: 'string', default: 'all' },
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
const layoutCaptures: unknown[] = [];
const startedAt = new Date().toISOString();
let browser: Browser | undefined;
let context: BrowserContext | undefined;
let current: Partial<Selection> | undefined;
let passed = false;

const stateOf = async (page: Page): Promise<LabState> =>
  page.evaluate(() => (window as unknown as { nativeBasisLab: LabState }).nativeBasisLab);

const layoutOf = async (page: Page, width: number): Promise<LayoutState> =>
  page.evaluate(async expectedWidth => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const root = document.documentElement;
    const panel = document.getElementById('viewport');
    const canvas = panel?.querySelector('canvas');

    if (panel === null || canvas === null || canvas === undefined) {
      throw new Error('The comparison panel or canvas is missing.');
    }

    const rectangle = canvas.getBoundingClientRect();
    const layout = {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      rootClientWidth: root.clientWidth,
      rootClientHeight: root.clientHeight,
      rootScrollWidth: root.scrollWidth,
      rootScrollHeight: root.scrollHeight,
      panelClientWidth: panel.clientWidth,
      panelClientHeight: panel.clientHeight,
      panelScrollWidth: panel.scrollWidth,
      panelScrollLeft: panel.scrollLeft,
      canvasWidth: rectangle.width,
      canvasHeight: rectangle.height,
    };

    if (
      layout.innerWidth !== expectedWidth ||
      layout.innerHeight !== 1100 ||
      layout.rootScrollWidth > expectedWidth ||
      layout.panelClientHeight + 1 < layout.canvasHeight ||
      Math.abs(layout.panelScrollWidth - layout.canvasWidth) > 1 ||
      Math.abs(layout.canvasWidth - Math.max(layout.panelClientWidth, 1120)) > 1 ||
      Math.abs(layout.canvasHeight - (layout.canvasWidth * 590) / 1120) > 1
    ) {
      throw new Error(`Unexpected comparison geometry at ${expectedWidth}px: ${JSON.stringify(layout)}`);
    }

    return layout;
  }, width);

const requireSameLayout = (before: LayoutState, after: LayoutState, compareScroll = true): void => {
  for (const key of Object.keys(before) as Array<keyof LayoutState>) {
    if ((compareScroll || key !== 'panelScrollLeft') && Math.abs(before[key] - after[key]) > 1) {
      throw new Error(`Screenshot changed ${key}: ${before[key]} to ${after[key]} at ${before.innerWidth}px.`);
    }
  }
};

const captureLayout = async (page: Page, width: number, position: 'left' | 'right'): Promise<LayoutState> => {
  const screenshot = `${values.backend}-layout-${width}${position === 'right' ? '-native' : ''}.png`;
  const before = await layoutOf(page, width);
  await page.screenshot({ path: resolve(output, screenshot), fullPage: true });
  // Chromium's full-page capture can transiently change scrollbar/layout state.
  // Observe the restored page after rendering turns before another capture.
  const after = await layoutOf(page, width);
  layoutCaptures.push({ screenshot, requestedWidth: width, position, before, after });
  requireSameLayout(before, after);

  return after;
};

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
  const compressedTargets = await page
    .locator('#target option')
    .evaluateAll(options =>
      options.map(option => (option as HTMLOptionElement).value).filter(value => value !== 'auto' && value !== 'rgba8'),
    );
  const width = state.width ?? 0;
  const height = state.height ?? 0;
  const validDimensions = Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0;
  const requiresRgba = expected.requestedTarget === 'rgba8' || width % 4 !== 0 || height % 4 !== 0 || compressedTargets.length === 0;
  const targetMatches = requiresRgba
    ? state.target === 'RGBA8'
    : expected.requestedTarget === 'auto'
      ? compressedTargets.includes(state.target ?? '')
      : state.target === expected.requestedTarget;

  if (
    state.ready !== true ||
    !validDimensions ||
    !targetMatches ||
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
      const availableTargets = await page
        .locator('#target option')
        .evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
      const targets = values.targets === 'all' ? availableTargets.filter(value => value !== 'auto') : values.targets.split(',');

      if (targets.length === 0 || new Set(targets).size !== targets.length || targets.some(target => !availableTargets.includes(target))) {
        throw new Error(`Requested targets are unavailable for ${asset}/${codec}: ${values.targets}`);
      }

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
    await page.locator('#viewport').evaluate(viewport => {
      viewport.scrollLeft = 0;
    });
    const left = await captureLayout(page, width, 'left');

    if (width < 1120) {
      await page.locator('#viewport').evaluate(viewport => {
        viewport.scrollLeft = viewport.scrollWidth - viewport.clientWidth;

        if (viewport.scrollLeft < 1) {
          throw new Error(`The native target cannot be reached by scrolling the comparison panel at ${window.innerWidth}px.`);
        }
      });
      const right = await captureLayout(page, width, 'right');
      requireSameLayout(left, right, false);
    }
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
  try {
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
          targetSelection: values.targets,
          launchArgs: args,
          hardwareRequested: values.hardware,
          note: 'Actual GPU identity and audited candidate source stamp and hashes are retained with every case. A hardware request alone is not hardware qualification.',
          cases,
          layoutCaptures,
          failedCase: passed ? undefined : current,
          errors,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    try {
      await context?.close();
    } finally {
      await browser?.close();
    }
  }
}

console.info(`Saved ${cases.length} verified native rendering cases to ${output}`);
