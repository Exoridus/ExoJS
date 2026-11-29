/**
 * Browser checks for the playground shell's Output panel and standalone Asset Browser,
 * against the built site (`site/dist`) or an existing local origin.
 *
 * The console bridge spans two realms - the parent shell patches the preview
 * iframe's console - so these checks drive a real Chromium through the real
 * playground route rather than a recreated bridge. They cover:
 *
 * - capture of all five console severities, several arguments, error stacks,
 *   circular values and unhandled rejections, with DevTools still receiving
 *   every message;
 * - the bounded record (rate limit, ring buffer) and generation isolation
 *   across preview reloads;
 * - the panel in the split, swapped, stacked and phone layouts, keyboard use,
 *   and that logging never moves focus out of the preview;
 * - the Asset Browser: catalog listing, one asset of every preview kind,
 *   spritesheet frame selection and animation settings, a late load that must
 *   not surface after a newer selection, cancelled playback that waits for the
 *   audio unlock, what stays resident after many switches, and switching away
 *   from the example while a load is still in flight;
 * - that every generated snippet type-checks against the engine sources.
 *
 * Needs `pnpm site:build` first. Exits 1 on any failed check.
 *
 * Usage:
 *   pnpm --filter @codexo/exojs-examples playground:e2e
 *   ... --suite shell        # one complete CI suite: shell, rendering, lifecycle or assets
 *   ... --only asset          # run the standalone Asset Browser checks and snippet typechecks
 *   ... --origin http://127.0.0.1:4333 --only asset  # reuse a running site
 *   ... --shots <dir>         # write a screenshot after each asset preview
 *   ... --headed              # watch it run
 */
import { readFileSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { strFromU8, unzipSync } from 'fflate';
import { type Browser, chromium, firefox, type Frame, type Page } from 'playwright';
import ts from 'typescript';

import { resolveSiteChannel } from '../../scripts/pages/site-channel.ts';
import { readSiteBuildManifest } from '../../scripts/pages/site-manifest.ts';
import { exampleSceneOwnershipChecks } from './example-scene-ownership';
import { runGalleryChecks } from './gallery-e2e';
import { playgroundDiagnostics } from './playground-diagnostics';
import { assertPlaygroundSuiteResults, type PlaygroundGroup, runPlaygroundGroups, selectPlaygroundGroups } from './playground-suites';
import { runWorkspaceChecks } from './workspace-e2e';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, '..');
const repoRoot = resolve(projectRoot, '..');
const distDir = resolve(projectRoot, 'dist');
const snippetDir = resolve(repoRoot, '.workspace', 'playground-e2e', 'snippets');

const { values: options } = parseArgs({
  args: process.argv.slice(2),
  options: {
    suite: { type: 'string' },
    only: { type: 'string' },
    origin: { type: 'string' },
    shots: { type: 'string' },
    headed: { type: 'boolean', default: false },
    browser: { type: 'string', default: 'chromium' },
  },
});
const selectedGroups = selectPlaygroundGroups(options.suite, options.only);

const MIME: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.tmj': 'application/json',
  '.ldtk': 'application/json',
  '.map': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.fnt': 'text/plain',
};

const startServer = async (root: string, base: string): Promise<{ server: Server; origin: string }> => {
  const server = createServer((request, response) => {
    void (async () => {
      let urlPath = decodeURIComponent((request.url ?? '/').split('?')[0]!);

      if (urlPath !== base && !urlPath.startsWith(`${base}/`)) {
        response.writeHead(404).end();

        return;
      }

      urlPath = urlPath.slice(base.length) || '/';
      let filePath = resolve(join(root, urlPath));

      if (!filePath.startsWith(root)) {
        response.writeHead(403).end();

        return;
      }

      if ((await stat(filePath).catch(() => null))?.isDirectory()) {
        filePath = join(filePath, 'index.html');
      }

      const body = await readFile(filePath).catch(() => null);

      if (!body) {
        response.writeHead(404).end();

        return;
      }

      response.writeHead(200, { 'Content-Type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream' });
      response.end(body);
    })();
  });

  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();

  if (address === null || typeof address === 'string') {
    throw new Error('The static server has no port.');
  }

  return { server, origin: `http://127.0.0.1:${address.port}` };
};

// --- Check harness ------------------------------------------------------------

interface CheckResult {
  name: string;
  error: string | null;
}

const results: CheckResult[] = [];
const diagnosticsByPage = new Map<Page, { collector: ReturnType<typeof playgroundDiagnostics>; check: symbol | undefined }>();
let currentCheck: symbol | undefined;

const watchPage = (page: Page): ReturnType<typeof playgroundDiagnostics> => {
  let diagnostics = diagnosticsByPage.get(page)?.collector;

  if (!diagnostics) {
    diagnostics = playgroundDiagnostics(page, resolve(repoRoot, '.workspace/reports/playground-e2e'));
    diagnosticsByPage.set(page, { collector: diagnostics, check: currentCheck });
    page.once('close', () => diagnosticsByPage.delete(page));
  }

  return diagnostics;
};

const reportFailure = async (page: Page, error: unknown): Promise<void> => {
  await diagnosticsByPage
    .get(page)
    ?.collector.capture(error)
    .catch(cause => console.error(`[e2e] Diagnostics failed: ${String(cause)}`));
};

const check = async (name: string, run: () => Promise<void>): Promise<void> => {
  if (options.only && !name.toLowerCase().includes(options.only.toLowerCase())) {
    return;
  }

  const started = performance.now();
  const checkToken = Symbol(name);
  const parentCheck = currentCheck;
  currentCheck = checkToken;

  try {
    await run();
    results.push({ name, error: null });
    console.log(`[e2e] PASS ${name} (${Math.round(performance.now() - started)} ms)`);
  } catch (error) {
    await Promise.all(
      [...diagnosticsByPage]
        .filter(([, entry]) => entry.check === undefined || entry.check === checkToken)
        .map(async ([page, entry]) => {
          await reportFailure(page, error);

          if (entry.check === checkToken) {
            await page
              .context()
              .close()
              .catch(cause => console.error(`[e2e] Failed context cleanup: ${String(cause)}`));
          }
        }),
    );
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);

    results.push({ name, error: message });
    console.error(`[e2e] FAIL ${name}: ${message}`);
  } finally {
    currentCheck = parentCheck;
  }
};

const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};

const waitFor = async <T>(read: () => Promise<T>, accept: (value: T) => boolean, what: string, timeoutMs = 15_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  let last: T = await read();

  while (!accept(last)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}; last value: ${JSON.stringify(last)?.slice(0, 300)}`);
    }

    await new Promise(done => setTimeout(done, 100));
    last = await read();
  }

  return last;
};

// --- Page helpers ---------------------------------------------------------------

interface Session {
  page: Page;
  /** Console messages of every realm, as Playwright saw them: DevTools' view. */
  console: Array<{ type: string; text: string }>;
  pageErrors: string[];
}

const openPlayground = async (
  browser: Browser,
  origin: string,
  base: string,
  example: string,
  viewport = { width: 1600, height: 1000 },
): Promise<Session> => {
  const context = await browser.newContext({
    viewport,
    hasTouch: example === 'input/multitouch',
    ...(options.browser === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
  });
  const page = await context.newPage();
  watchPage(page);
  const session: Session = { page, console: [], pageErrors: [] };

  page.on('console', message => session.console.push({ type: message.type(), text: message.text() }));
  page.on('pageerror', error => session.pageErrors.push(error.message));
  await context.addInitScript({ content: "try { localStorage.setItem('exo-playground-layout', 'split'); } catch {}" });
  await page.goto(`${origin}${base}/en/playground/?example=${encodeURIComponent(example)}`, { waitUntil: 'domcontentloaded' });
  await previewFrame(page);

  if (viewport.width >= 1120) {
    await openExampleList(page);
  }

  return session;
};

const previewFrame = async (page: Page): Promise<Frame> =>
  waitFor(
    async () => page.frames().find(frame => frame !== page.mainFrame() && frame.url().includes('preview.html')) ?? null,
    frame => frame !== null,
    'the preview iframe',
    60_000,
  ) as Promise<Frame>;

const outputEntries = async (page: Page): Promise<Array<{ severity: string; kind: string; text: string; details: string }>> =>
  page.$$eval('[aria-label="Preview output"] li[data-severity]', items =>
    items.map(item => ({
      severity: item.getAttribute('data-severity') ?? '',
      kind: item.getAttribute('data-kind') ?? '',
      text: item.querySelector('[class*="text"]')?.textContent ?? '',
      details: item.querySelector('pre')?.textContent ?? '',
    })),
  );

const outputToggle = (page: Page) => page.getByRole('region', { name: 'Developer tools', exact: true }).locator('button[aria-expanded]');

const outputOpen = async (page: Page): Promise<boolean> =>
  (await outputToggle(page).getAttribute('aria-expanded')) === 'true' &&
  (await page.getByRole('tab', { name: /^Console/ }).getAttribute('aria-selected')) === 'true';

const setOutputOpen = async (page: Page, open: boolean): Promise<void> => {
  if (open) {
    await page.getByRole('tab', { name: /^Console/ }).click();
  } else if ((await outputToggle(page).getAttribute('aria-expanded')) === 'true') {
    await outputToggle(page).click();
  }
};

const openExampleList = async (page: Page): Promise<void> => {
  if (!(await page.locator('#playground-navigation').isVisible())) {
    await page.getByRole('button', { name: /^(Show example list|Examples)$/ }).click();
  }
};

const openProjectFile = async (page: Page, path: string): Promise<void> => {
  const code = page.getByRole('tab', { name: 'Code', exact: true });

  if (await code.isVisible()) {
    await code.click();
  }

  const tab = page.getByRole('tablist', { name: 'Project files', exact: true }).locator(`[role="tab"][title="${path}"]`);

  if (await tab.count()) {
    await tab.click();

    return;
  }

  const files = page.getByRole('button', { name: 'Files', exact: true });
  const wasOpen = (await files.getAttribute('aria-expanded')) === 'true';

  if (!wasOpen) {
    await files.click();
  }

  await page.getByRole('navigation', { name: 'Project files', exact: true }).getByTitle(path, { exact: true }).click();

  if (!wasOpen) {
    await files.click();
  }
};

const resetProjectFile = async (page: Page): Promise<void> => {
  const menu = page.getByRole('region', { name: 'Project workspace', exact: true }).locator(':scope > header > details');

  if ((await menu.getAttribute('open')) === null) {
    await menu.locator('summary').click();
  }

  await menu.getByRole('button', { name: 'Reset file', exact: true }).click();
  await menu.getByRole('button', { name: 'Reset file', exact: true }).waitFor();
  await menu.locator('summary').click();
};

/** Replaces the editor's source and reloads the preview, the way a visitor runs their own code. */
const runSource = async (page: Page, source: string): Promise<void> => {
  const previousUrl = (await previewFrame(page)).url();
  await waitFor(
    () =>
      page.evaluate('Boolean(window.monaco && window.monaco.editor.getEditors()[0] && window.monaco.editor.getEditors()[0].getModel())'),
    ready => ready === true,
    'the editor model',
  );
  await page.evaluate(
    `(() => {
      // The editor's own model; the other models are type libraries and scratch buffers.
      window.monaco.editor.getEditors()[0].getModel().setValue(${JSON.stringify(source)});
    })()`,
  );
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await waitFor(
    async () => (await previewFrame(page)).url(),
    url => url !== previousUrl,
    'the reloaded iframe generation',
  );
};

const box = async (page: Page, selector: string): Promise<{ x: number; y: number; width: number; height: number }> => {
  const rect = await page.locator(selector).first().boundingBox();

  assert(rect, `${selector} has no layout box`);

  return rect;
};

// ResizeObserver can change the layout between protocol calls, so related rectangles must share one snapshot.
const panelLayout = (page: Page) =>
  page.evaluate<Record<'preview' | 'output' | 'editor', { x: number; y: number; width: number; height: number }>>(`(() => {
    const bounds = label => {
      const node = document.querySelector('[aria-label="' + label + '"]');
      if (!node) throw new Error('Missing layout surface: ' + label);
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    };
    return { preview: bounds('Example preview'), output: bounds('Developer tools'), editor: bounds('Source editor') };
  })()`);

// --- Console bridge -------------------------------------------------------------

const CONSOLE_SOURCE = `
const marker = Math.random().toString(36).slice(2, 8);
const circular: Record<string, unknown> = { name: 'loop' };
circular.self = circular;

console.log('log', marker, 1, { list: [1, 2] });
console.info('info', marker);
console.debug('debug', marker);
console.warn('warn', marker);
console.error('error', marker, new Error('logged failure'));
console.log('circular', circular);

for (let index = 0; index < 1500; index += 1) {
  console.log('flood', index);
}

let tick = 0;
setInterval(() => console.log('tick', marker, tick++), 60);
setTimeout(() => void Promise.reject(new Error('first rejection ' + marker)), 400);
setTimeout(() => void Promise.reject(new Error('second rejection ' + marker)), 1600);
`;

const consoleChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  const session = await openPlayground(browser, origin, base, 'getting-started/hello-world');
  const { page } = session;
  let marker = '';
  await page.addInitScript({
    content: `(() => {
    const NativeResizeObserver = window.ResizeObserver;
    const probe = window.__layoutResizeProbe = { hold: false, pending: [] };
    window.ResizeObserver = class extends NativeResizeObserver {
      constructor(callback) {
        super((entries, observer) => {
          const forward = () => callback.call(observer, entries, observer);
          if (probe.hold) probe.pending.push(forward); else forward();
        });
      }
    };
  })()`,
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await previewFrame(page);

  await check('output panel is collapsed by default and plain logs keep it closed', async () => {
    await page.evaluate("localStorage.removeItem('exo-playground-output-open')");
    await page.reload({ waitUntil: 'domcontentloaded' });
    await previewFrame(page);
    assert((await outputToggle(page).count()) === 0 || !(await outputOpen(page)), 'empty output opened without a failure');
    await runSource(page, "console.log('plain preview log');");
    await waitFor(
      () => outputToggle(page).count(),
      count => count === 1,
      'the Output toggle',
    );
    assert(!(await outputOpen(page)), 'the Output panel opened without a failure');
  });

  await check('console bridge captures every severity and keeps DevTools output', async () => {
    session.console.length = 0;
    await runSource(page, CONSOLE_SOURCE);
    // The first rejection opens the panel on its own.
    await waitFor(
      () => outputOpen(page),
      open => open,
      'the panel to open on the uncaught rejection',
    );

    const entries = await outputEntries(page);
    const logEntry = entries.find(entry => entry.text.startsWith('log '));

    assert(logEntry, `no log entry in ${JSON.stringify(entries.slice(0, 5))}`);
    marker = logEntry.text.split(' ')[1]!;
    assert(logEntry.text === `log ${marker} 1 {list: [1, 2]}`, `log formatted as ${logEntry.text}`);

    for (const severity of ['info', 'debug', 'warn', 'error'] as const) {
      const entry = entries.find(candidate => candidate.text.startsWith(`${severity} ${marker}`));

      assert(entry?.severity === severity, `${severity} was recorded as ${entry?.severity}`);
    }

    const error = entries.find(entry => entry.text.startsWith(`error ${marker}`))!;

    assert(error.text.endsWith('Error: logged failure'), `error text: ${error.text}`);
    assert(error.details.includes('logged failure'), 'the error stack is missing from the details');
    assert(
      entries.some(entry => entry.text === 'circular {name: "loop", self: [Circular]}'),
      'the circular object was not described',
    );

    for (const type of ['log', 'info', 'debug', 'warning', 'error']) {
      assert(
        session.console.some(message => message.type === type && message.text.includes(marker)),
        `DevTools did not receive the ${type} message`,
      );
    }
  });

  await check('console bridge bounds a flood and counts what it dropped', async () => {
    const entries = await outputEntries(page);
    const floods = entries.filter(entry => entry.text.startsWith('flood '));
    const dropped = entries.find(entry => entry.kind === 'suppressed');

    assert(floods.length < 200, `${floods.length} flood entries recorded`);
    assert(dropped && /^\d+ messages dropped/.test(dropped.text), `no dropped-messages entry: ${JSON.stringify(dropped)}`);
    assert(entries.length <= 501, `${entries.length} entries exceed the ring buffer`);
    assert(
      session.console.filter(message => message.text.startsWith('flood ')).length === 1500,
      'DevTools did not receive every flood message',
    );
  });

  await check('an unhandled rejection is recorded once, as uncaught', async () => {
    const entries = await outputEntries(page);
    const rejections = entries.filter(entry => entry.text.includes(`first rejection ${marker}`));

    assert(rejections.length === 1, `${rejections.length} entries for one rejection`);
    assert(rejections[0]!.kind === 'exception', `the rejection was recorded as ${rejections[0]!.kind}`);

    const badge = await page
      .getByRole('tab', { name: /^Console/ })
      .getByLabel(/^\d+ errors?$/)
      .getAttribute('aria-label');

    assert(badge?.startsWith('2 errors'), `error badge reads ${badge}`);
  });

  await check('a collapse holds for the rest of the run', async () => {
    await outputToggle(page).click();
    assert(!(await outputOpen(page)), 'the panel did not collapse');
    await waitFor(
      () =>
        page
          .getByRole('tab', { name: /^Console/ })
          .getByLabel(/^\d+ errors?$/)
          .getAttribute('aria-label'),
      text => text?.startsWith('3 errors') ?? false,
      'the second rejection',
    );
    assert(!(await outputOpen(page)), 'the second rejection reopened a panel the visitor collapsed');
  });

  await check('a reload starts a fresh record with nothing from the earlier preview', async () => {
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await setOutputOpen(page, true);

    const fresh = await waitFor(
      () => outputEntries(page),
      entries => entries.some(entry => entry.text.startsWith('log ') && !entry.text.includes(marker)),
      'the reloaded preview to log',
    );
    const nextMarker = fresh.find(entry => entry.text.startsWith('log '))!.text.split(' ')[1]!;

    await page.waitForTimeout(800);

    const entries = await outputEntries(page);
    const stale = entries.filter(entry => entry.text.includes(marker));

    assert(nextMarker !== marker, 'the marker did not change across the reload');
    assert(stale.length === 0, `entries of the earlier preview survived: ${JSON.stringify(stale.slice(0, 3))}`);
    assert(entries.filter(entry => entry.text.startsWith(`log ${nextMarker}`)).length === 1, 'the reloaded preview logged twice');
  });

  await check('logging never moves focus out of the preview', async () => {
    const frame = await box(page, '[data-preview-surface] iframe');

    await page.mouse.click(frame.x + frame.width / 2, frame.y + frame.height / 2);
    await page.waitForTimeout(700);

    const focused = await page.evaluate('document.activeElement && document.activeElement.tagName');

    assert(focused === 'IFRAME', `focus moved to ${String(focused)}`);
  });

  await check('the Output panel works from the keyboard', async () => {
    await setOutputOpen(page, false);
    await outputToggle(page).focus();
    await page.keyboard.press('Enter');
    assert(await outputOpen(page), 'Enter did not expand the panel');

    const errors = page.locator('[aria-label="Preview output"] button[data-filter="error"]');

    await errors.focus();
    await page.keyboard.press('Space');
    assert((await errors.getAttribute('aria-pressed')) === 'false', 'Space did not toggle the Errors filter');
    assert(!(await outputEntries(page)).some(entry => entry.severity === 'error'), 'error entries stayed visible behind the filter');
    await page.keyboard.press('Space');
    await outputToggle(page).focus();
    await page.keyboard.press('Space');
    assert(!(await outputOpen(page)), 'Space did not collapse the panel');
  });

  await check('Clear empties the list without stopping capture', async () => {
    await setOutputOpen(page, true);
    await page.locator('[aria-label="Preview output"] button', { hasText: 'Clear' }).click();
    await waitFor(
      () => outputEntries(page),
      entries => entries.length > 0 && entries.every(entry => entry.text.startsWith('tick ')),
      'ticks after the clear',
    );
  });

  await check('the panel sits under the preview in the split layout and follows a swap', async () => {
    if ((await outputToggle(page).count()) === 0) {
      await runSource(page, "console.log('layout probe');");
      await outputToggle(page).waitFor();
    }

    await setOutputOpen(page, true);
    const { preview, output, editor } = await panelLayout(page);

    assert(output.y >= preview.y + preview.height - 1, 'the panel overlaps the preview');
    assert(Math.abs(output.x - preview.x) < 2, 'the panel is not in the preview column');
    assert(editor.x > preview.x, 'the editor is not to the right of the preview');

    const releaseResize = () =>
      page.evaluate(
        '(() => { const probe = window.__layoutResizeProbe; probe.hold = false; for (const run of probe.pending.splice(0)) run(); })()',
      );
    await page.evaluate('window.__layoutResizeProbe.hold = true');

    try {
      await page.locator('[data-example-header] details:not([data-example-context]) > summary').click();
      await page.getByRole('button', { name: 'Swap panes', exact: true }).click();
      await page.waitForFunction('window.__layoutResizeProbe.pending.length > 0');
      const snapshots = [await panelLayout(page)];
      await releaseResize();
      await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      snapshots.push(await panelLayout(page));

      for (const { preview: swappedPreview, output: swappedOutput } of snapshots) {
        assert(swappedPreview.x > preview.x, 'the swap did not move the preview');
        assert(Math.abs(swappedOutput.x - swappedPreview.x) < 2, 'the panel did not follow the preview');
        assert(swappedOutput.y >= swappedPreview.y + swappedPreview.height - 1, 'the panel overlaps the swapped preview');
      }
    } finally {
      await releaseResize();
    }

    await page.locator('[data-example-header] details:not([data-example-context]) > summary').click();
    await page.getByRole('button', { name: 'Swap panes', exact: true }).click();
  });

  await check('the panel sits between preview and editor in the stacked layout', async () => {
    await page.locator('[data-example-header] details:not([data-example-context]) > summary').click();
    await page.getByRole('button', { name: 'Demo above code', exact: true }).click();

    const { preview, output, editor } = await panelLayout(page);

    assert(output.y >= preview.y + preview.height - 1, 'the panel overlaps the preview');
    assert(editor.y >= output.y + output.height - 1, 'the editor is not below the panel');
    await page.locator('[data-example-header] details:not([data-example-context]) > summary').click();
    await page.getByRole('button', { name: 'Split view', exact: true }).click();
  });

  await page.context().close();

  await check('an input example explains itself in the Output panel', async () => {
    const keyboard = await openPlayground(browser, origin, base, 'input/keyboard');
    const frame = await previewFrame(keyboard.page);
    const canvas = frame.locator('canvas');

    await canvas.waitFor();
    await canvas.click();
    await keyboard.page.keyboard.press('Space');
    await keyboard.page.keyboard.down('ArrowLeft');
    await keyboard.page.waitForTimeout(300);
    await keyboard.page.keyboard.up('ArrowLeft');
    await setOutputOpen(keyboard.page, true);

    const texts = await waitFor(
      async () => (await outputEntries(keyboard.page)).map(entry => entry.text),
      entries => entries.includes('KeyDown: Space') && entries.includes('Held: Left') && entries.includes('Held: none'),
      'the keyboard example to log',
    );

    assert(texts.filter(text => text === 'Held: Left').length === 1, `the held state was logged per frame: ${texts.join(' | ')}`);
    await keyboard.page.context().close();
  });

  await check('the panel stays usable at phone width', async () => {
    const phone = await openPlayground(browser, origin, base, 'getting-started/hello-world', { width: 390, height: 844 });
    await runSource(phone.page, "console.log('phone output');");
    await outputToggle(phone.page).waitFor({ state: 'visible' });
    const preview = await box(phone.page, 'section[aria-label="Example preview"]');
    const output = await box(phone.page, '[aria-label="Developer tools"][class]');
    const scrollWidth = await phone.page.evaluate('document.documentElement.scrollWidth');

    assert(output.y >= preview.y + preview.height - 1, 'the panel overlaps the preview');
    assert(output.width <= 390 && output.width > 300, `the panel is ${output.width}px wide`);
    assert(Number(scrollWidth) <= 390, `the page scrolls sideways (${String(scrollWidth)}px)`);
    await setOutputOpen(phone.page, true);
    assert(await outputOpen(phone.page), 'the panel did not open');
    await phone.page.context().close();
  });
};

// --- Asset Browser --------------------------------------------------------------

interface CatalogEntry {
  key: string;
  type: string;
  category: string;
}

const readCatalog = (): CatalogEntry[] => {
  const catalog = JSON.parse(readFileSync(resolve(repoRoot, 'packages', 'exojs-demo-assets', 'manifest.json'), 'utf8')) as {
    entries: Array<CatalogEntry & { profile: string }>;
  };

  return catalog.entries.filter(entry => entry.profile === 'standard');
};

/** One asset of every preview kind, by the id the browser lists it under. */
const REPRESENTATIVES = [
  'ship',
  'iconPlay',
  'platformerCharacters',
  'keyboardMouseInputPrompts',
  'harborPlazaMap',
  'isometricLandscape',
  'harborWorldProject',
  'soundUiClick',
  'uiSoundSprite',
  'musicLofiRhodes',
  'videoHighFps',
  'fontKenneyFuture',
  'fontKenneyBlocksFnt',
];

const openAssetBrowser = async (browser: Browser, origin: string, base: string): Promise<Session> => {
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1000 },
    ...(options.browser === 'chromium' ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
  });
  const page = await context.newPage();
  watchPage(page);
  const session: Session = { page, console: [], pageErrors: [] };

  page.on('console', message => session.console.push({ type: message.type(), text: message.text() }));
  page.on('pageerror', error => session.pageErrors.push(error.message));
  await page.route('**/examples/debug-layer/asset-browser.js*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const hook = 'init() {';

    assert(source.includes(hook), 'the Asset Browser scene has no init hook');
    await route.fulfill({
      response,
      body: source.replace(
        hook,
        `${hook} globalThis.__assetBrowserApp = this.app; globalThis.__assetBrowserScene = this; globalThis.__assetBrowserArea = PREVIEW;`,
      ),
    });
  });
  await page.goto(`${origin}${base}/en/tools/asset-browser/?asset=ship`, { waitUntil: 'domcontentloaded' });
  const frame = await assetFrame(page);

  await frame.waitForFunction('globalThis.__assetBrowserApp?.state === "running" && globalThis.__assetBrowserScene.preview');
  assert((await page.locator('.monaco-editor').count()) === 0, 'the tool unexpectedly mounted an editor');

  return session;
};

const setAssetSlider = async (frame: Frame, label: string, value: number): Promise<void> => {
  const input = frame.getByRole('slider', { name: label, exact: true });
  const min = Number(await input.getAttribute('min'));
  const step = Number(await input.getAttribute('step'));

  await input.press('Home');

  for (let index = 0; index < Math.round((value - min) / step); index++) {
    await input.press('ArrowRight');
  }

  assert(Number(await input.inputValue()) === value, `${label} did not reach ${value}`);
};

const assetFrame = async (page: Page): Promise<Frame> => {
  const frame = await previewFrame(page);

  await waitFor(
    () => frame.locator('nav[aria-label="Demo assets"] button[data-asset]').count(),
    count => count > 0,
    'the asset list',
  );

  return frame;
};

/** Selects through the search box, so it works for an asset in any group. */
const selectAsset = async (frame: Frame, id: string, options: { trusted?: boolean } = {}): Promise<void> => {
  const search = frame.locator('nav[aria-label="Demo assets"] input[type="search"]');

  if (options.trusted === false) {
    await frame.evaluate(
      `(() => {
        const search = document.querySelector('nav[aria-label="Demo assets"] input[type="search"]');
        search.value = ${JSON.stringify(id)};
        search.dispatchEvent(new Event('input'));
        document.querySelector('button[data-asset="${id}"]').click();
      })()`,
    );

    return;
  }

  await search.fill(id);
  await frame.locator(`button[data-asset="${id}"]`).click();
};

const inspectorHeading = (frame: Frame): Promise<string> => frame.locator('aside[aria-label="Selected asset"] h2').innerText();

const residentRows = async (frame: Frame): Promise<string[]> =>
  frame.$$eval('aside[aria-label="Selected asset"] details li', items => items.map(item => item.textContent ?? ''));

const widgetLabChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const pageErrors: string[] = [];

  page.on('pageerror', error => pageErrors.push(error.message));
  await page.route('**/examples/ui/widget-lab.js*', async route => {
    const response = await route.fetch();
    const source = await response.text();

    assert(source.includes('init() {'), 'the Widget Lab scene has no init hook');
    await route.fulfill({ response, body: source.replace('init() {', 'init() { globalThis.__widgetLab = this;') });
  });

  try {
    await page.goto(`${origin}${base}/en/tools/widget-lab/`, { waitUntil: 'domcontentloaded' });
    const frame = await previewFrame(page);

    await frame.waitForFunction('globalThis.__widgetLab?.widgets && globalThis.__EXAMPLE_RENDERER_STATUS__?.actual');
    const box = (await frame.locator('canvas').first().boundingBox())!;

    const clickNode = async (path: string): Promise<void> => {
      const [x, y] = await frame.evaluate<[number, number]>(
        `(() => { const b = globalThis.__widgetLab.${path}.getBounds(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`,
      );

      await page.mouse.click(box.x + (x * box.width) / 1280, box.y + (y * box.height) / 720);
    };

    const read = <T>(expression: string): Promise<T> => frame.evaluate<T>(`globalThis.__widgetLab.${expression}`);

    await check('widget lab opens directly as a tool without an editor', async () => {
      assert((await page.locator('.monaco-editor').count()) === 0, 'the tool unexpectedly mounted an editor');
      assert(await read<boolean>('widgets.button.enabled'), 'the lab did not build its widgets');
    });

    await check('widget lab keeps Tab and Space inside the canvas', async () => {
      await clickNode('widgets.button');
      // The canvas handles input on its next frame, so the click's focus and the Tab's traversal each have to land before the next key is sent.
      await waitFor(() => read<boolean>('widgets.button.focused'), Boolean, 'focus on the clicked button');
      await page.keyboard.press('Tab');
      await waitFor(
        () => read<string>('widgets.checkbox.state'),
        state => state === 'focused',
        'Tab focus on the checkbox',
      );
      await page.keyboard.press('Space');
      await waitFor(() => read<boolean>('widgets.checkbox.checked'), Boolean, 'Space on the focused checkbox');
    });

    await check('widget lab dropdown list stacks above and shields the widget below it', async () => {
      await clickNode('widgets.dropdown');
      await waitFor(() => read<boolean>('widgets.dropdown.isOpen'), Boolean, 'the dropdown to open');
      await clickNode('widgets.covered');
      await waitFor(
        () => read<string | null>('widgets.dropdown.selectedValue'),
        value => value === 'medium',
        'a row pick',
      );
      assert((await read<string>('widgets.covered.label')) === 'Covered 0x', 'the click reached the covered button');
    });

    await check('widget lab disabled cascade and destroy/rebuild', async () => {
      await clickNode('bench.disable');
      await waitFor(
        () => read<string>('widgets.button.state'),
        state => state === 'disabled',
        'the disabled cascade',
      );
      await clickNode('bench.disable');
      await clickNode('widgets.dropdown');
      await clickNode('bench.teardown');
      await waitFor(
        () => read<unknown>('widgets'),
        value => value === null,
        'the lab to be destroyed',
      );
      await clickNode('bench.teardown');
      await waitFor(() => read<boolean>('widgets !== null'), Boolean, 'the lab to be rebuilt');
      await clickNode('widgets.button');
      await waitFor(
        () => read<string>('widgets.button.label'),
        label => label === 'Clicked 1x',
        'one click on the rebuilt button',
      );
      assert(pageErrors.length === 0, `page errors: ${pageErrors.join(' | ')}`);
    });
  } finally {
    await context.close();
  }
};

const assetChecks = async (browser: Browser, origin: string, base: string): Promise<string[]> => {
  const snippets: string[] = [];
  const session = await openAssetBrowser(browser, origin, base);
  const { page } = session;
  const frame = await assetFrame(page);
  const catalog = readCatalog();

  await check('asset browser lists the catalog by type', async () => {
    const tabs = await frame.$$eval('nav[aria-label="Demo assets"] [role="group"] button', buttons =>
      buttons.map(button => button.textContent ?? ''),
    );
    const total = tabs.reduce((sum, tab) => sum + Number(tab.split(' ').pop()), 0);
    const atlases = catalog.filter(
      entry => entry.key.endsWith('Atlas') && catalog.some(other => other.key === entry.key.replace(/Atlas$/, 'Image')),
    ).length;

    assert(
      tabs.map(tab => tab.replace(/ \d+$/, '')).join(',') === 'Textures,Spritesheets,Maps,Audio,Video,Fonts,Data',
      `groups: ${tabs.join(', ')}`,
    );
    assert(total === catalog.length - atlases, `the groups list ${total} assets, the catalog has ${catalog.length - atlases}`);
    assert(!tabs.some(tab => tab.startsWith('Meshes')), 'a Meshes group appeared without mesh assets');
  });

  for (const id of REPRESENTATIVES) {
    await check(`asset browser previews ${id}`, async () => {
      const before = session.console.length;

      await selectAsset(frame, id);
      await waitFor(
        async () => session.console.slice(before).map(message => message.text),
        texts => texts.some(text => text.startsWith('Loaded ') || text.startsWith('Failed to load')),
        `${id} to load`,
        30_000,
      );

      const failure = session.console.slice(before).find(message => message.text.startsWith('Failed to load'));

      assert(!failure, failure?.text ?? '');
      const health = (await frame.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
        const app = globalThis.__assetBrowserApp;
        resolve({state: app.state, errors: app.recentErrors.map(error => error.message)});
      })))`)) as { state: string; errors: string[] };

      assert(health.state === 'running' && health.errors.length === 0, `${id} render health: ${JSON.stringify(health)}`);
      assert(session.pageErrors.length === 0, `page errors: ${session.pageErrors.join(' | ')}`);

      const resident = await residentRows(frame);

      assert(resident.length >= 2 && resident.length <= 12, `the loader holds ${resident.length} assets: ${resident.join(', ')}`);

      await frame.getByRole('button', { name: 'Code', exact: true }).click();

      const code = await frame.locator('section[aria-label="Code"] pre').innerText();

      assert(code.includes(`assets.${id}`), `the snippet does not reference assets.${id}: ${code.slice(0, 200)}`);
      snippets.push(`// ${id}\n${code}`);
      await frame.getByRole('button', { name: 'Close', exact: true }).click();

      if (options.shots) {
        await mkdir(options.shots, { recursive: true });
        await page.locator('section[aria-label="Asset Browser"]').screenshot({ path: join(options.shots, `${id}.png`) });
      }
    });
  }

  await check('asset browser: spritesheet frame selection and animation settings reach the snippet', async () => {
    await selectAsset(frame, 'platformerCharacters');
    await waitFor(
      () => inspectorHeading(frame),
      text => text === 'Platformer characters',
      'the spritesheet',
    );
    // The panel mounts once the atlas has loaded; a tap before that has nothing to hit.
    await frame.getByRole('slider', { name: 'FPS' }).waitFor();

    const atlas = JSON.parse(readFileSync(resolve(repoRoot, 'examples/assets/images/platformer-characters-atlas.json'), 'utf8')) as {
      frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
    };
    const selected = Object.values(atlas.frames)[1]!.frame;
    const point = await frame.evaluate<{ x: number; y: number; width: number; height: number }>(`(() => {
      const app = globalThis.__assetBrowserApp;
      const view = globalThis.__assetBrowserScene.view;
      return {...view.worldToScreen(${selected.x + selected.w / 2}, ${selected.y + selected.h / 2}, app.width, app.height), width: app.width, height: app.height};
    })()`);
    const canvas = frame.locator('canvas');
    const rect = await canvas.boundingBox();

    assert(rect, 'the canvas has no box');
    const before = session.console.length;

    await canvas.click({ position: { x: (point.x * rect.width) / point.width, y: (point.y * rect.height) / point.height } });
    await waitFor(
      async () => session.console.slice(before).map(message => message.text),
      texts => texts.some(text => text.startsWith('Frame 2:')),
      'the selected atlas frame',
    );
    await setAssetSlider(frame, 'FPS', 14);
    await setAssetSlider(frame, 'Last frame', 3);
    await frame.getByRole('button', { name: 'Code', exact: true }).click();

    const code = await frame.locator('section[aria-label="Code"] pre').innerText();

    assert(code.includes('fps: 14'), 'the FPS setting is not in the snippet');
    assert((code.match(/"character_[a-z_]+"/g) ?? []).length === 4, `the frame range is not in the snippet: ${code}`);
    snippets.push(`// spritesheet settings\n${code}`);
    await frame.getByRole('button', { name: 'Close', exact: true }).click();
  });

  await check('asset browser: texture filtering and zoom reach the snippet', async () => {
    await selectAsset(frame, 'ship');
    await waitFor(
      () => inspectorHeading(frame),
      text => text === 'Ship',
      'the texture',
    );
    const viewport = await frame.evaluate<{ x: number; y: number; width: number; height: number }>('({...globalThis.__assetBrowserArea})');
    const appSize = await frame.evaluate<{ width: number; height: number }>(
      '({width:globalThis.__assetBrowserApp.width,height:globalThis.__assetBrowserApp.height})',
    );
    const canvas = frame.locator('canvas');
    const canvasBox = (await canvas.boundingBox())!;
    const point = { x: viewport.x + viewport.width * 0.6, y: viewport.height * 0.4 };
    const screen = {
      x: canvasBox.x + (point.x * canvasBox.width) / appSize.width,
      y: canvasBox.y + (point.y * canvasBox.height) / appSize.height,
    };
    const worldAtCursor = (): Promise<{ x: number; y: number }> =>
      frame.evaluate(`(() => {
      const app = globalThis.__assetBrowserApp;
      return globalThis.__assetBrowserScene.view.screenToWorld(${point.x},${point.y},app.width,app.height);
    })()`);

    assert((await frame.getByRole('slider', { name: 'Zoom', exact: true }).count()) === 0, 'a removed zoom slider is still present');
    await frame.getByRole('button', { name: '1:1', exact: true }).click();
    const one = await frame.evaluate<number>(`(() => {
      const app = globalThis.__assetBrowserApp;
      return globalThis.__assetBrowserScene.view.zoomLevel * app.canvas.getBoundingClientRect().width / app.width;
    })()`);

    assert(Math.abs(one - 1) < 0.001, `1:1 renders a source pixel at ${one} CSS pixels`);
    await page.mouse.move(screen.x, screen.y);
    await frame.waitForFunction(point => {
      const current = (
        globalThis as unknown as { __assetBrowserApp: { input: { getPrimaryPointerPosition(): { x: number; y: number } | null } } }
      ).__assetBrowserApp.input.getPrimaryPointerPosition();

      return current && Math.hypot(current.x - point.x, current.y - point.y) < 2;
    }, point);
    const before = await worldAtCursor();
    const oldZoom = await frame.evaluate<number>('globalThis.__assetBrowserScene.view.zoomLevel');

    await page.mouse.wheel(0, -180);
    const zoom = await waitFor(
      () => frame.evaluate<number>('globalThis.__assetBrowserScene.view.zoomLevel'),
      value => value > oldZoom,
      'cursor zoom',
    );
    const after = await worldAtCursor();

    assert(Math.hypot(before.x - after.x, before.y - after.y) < 0.001, 'wheel zoom moved the world point under the cursor');
    await frame.getByRole('button', { name: 'Next Filtering', exact: true }).click();
    await frame.getByRole('button', { name: 'Code', exact: true }).click();

    const code = await frame.locator('section[aria-label="Code"] pre').innerText();

    assert(code.includes('ScaleModes.Nearest') && code.includes(`setScale(${Number(zoom.toFixed(2))})`), `snippet: ${code}`);
    snippets.push(`// texture settings\n${code}`);
    await frame.getByRole('button', { name: 'Close', exact: true }).click();
    const center = await frame.evaluate<{ x: number; y: number }>(
      '({x:globalThis.__assetBrowserScene.view.center.x,y:globalThis.__assetBrowserScene.view.center.y})',
    );

    await page.mouse.move(screen.x, screen.y);
    await page.mouse.down();
    await page.mouse.move(screen.x + 90, screen.y + 40, { steps: 12 });
    await page.mouse.up();
    await waitFor(
      () => frame.evaluate<number>('globalThis.__assetBrowserScene.view.center.x'),
      value => Math.abs(value - center.x) > 0.01,
      'drag pan',
    );
    await frame.getByRole('button', { name: 'Fit', exact: true }).click();
    const fitted = await frame.evaluate<{ left: number; top: number; right: number; bottom: number }>(`(() => {
      const app = globalThis.__assetBrowserApp, scene = globalThis.__assetBrowserScene, bounds = scene.preview.bounds;
      const top = scene.view.worldToScreen(0,0,app.width,app.height), bottom = scene.view.worldToScreen(bounds.width,bounds.height,app.width,app.height);
      return {left:top.x,top:top.y,right:bottom.x,bottom:bottom.y};
    })()`);

    assert(
      fitted.left >= viewport.x && fitted.right <= viewport.x + viewport.width && fitted.top >= 0 && fitted.bottom <= viewport.height,
      `Fit bounds: ${JSON.stringify(fitted)}`,
    );
  });

  await check('asset browser: a late load never surfaces after a newer selection', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(done => (release = done));
    let requested = false;

    await page.route('**/video/high-res.mp4*', async route => {
      requested = true;
      await held;
      await route.continue().catch(() => undefined);
    });

    try {
      const before = session.console.length;

      await selectAsset(frame, 'videoHighRes');
      await waitFor(
        () => Promise.resolve(requested),
        value => value,
        'the held high-res video request',
      );
      await selectAsset(frame, 'ship');
      await waitFor(
        () => inspectorHeading(frame),
        text => text === 'Ship',
        'the newer selection',
      );
      release();
      await page.waitForTimeout(2500);

      const texts = session.console.slice(before).map(message => message.text);

      assert(!texts.some(text => text.includes('High res')), `the late video surfaced: ${texts.join(' | ')}`);
      assert((await inspectorHeading(frame)) === 'Ship', 'the inspector shows the late selection');
      assert(!(await residentRows(frame)).some(row => row.includes('high-res')), 'the late video stayed resident');
    } finally {
      release();
      await page.unroute('**/video/high-res.mp4*');
    }
  });

  await check('asset browser: many quick switches leave only the current selection resident', async () => {
    for (const id of [...REPRESENTATIVES, ...REPRESENTATIVES.slice().reverse()]) {
      await selectAsset(frame, id, { trusted: false });
    }

    await selectAsset(frame, 'ship');
    await waitFor(
      () => inspectorHeading(frame),
      text => text === 'Ship',
      'the final selection',
    );
    await page.waitForTimeout(1500);
    await selectAsset(frame, 'iconPlay');
    await waitFor(
      async () => (await residentRows(frame)).join(','),
      rows => rows.includes('play.svg'),
      'the last preview',
    );

    const rows = await residentRows(frame);

    assert(rows.length === 2, `the loader holds ${rows.length} assets: ${rows.join(', ')}`);
    assert(
      rows.some(row => row.startsWith('manifest.json')),
      'the manifest is missing',
    );
    assert(session.pageErrors.length === 0, `a switch raised an uncaught error: ${session.pageErrors.join(' | ')}`);
  });

  await check('asset browser: a double press of Play starts one voice and Stop stays harmless', async () => {
    await selectAsset(frame, 'musicLofiRhodes');
    await waitFor(
      () => inspectorHeading(frame),
      text => text === 'Lofi rhodes',
      'the music',
    );

    const before = session.console.length;
    const transport = frame.getByRole('group', { name: 'Preview controls' });
    const play = transport.getByRole('button', { name: 'Play', exact: true });

    await play.dblclick();
    await waitFor(
      () => frame.evaluate<number>('[...globalThis.__assetBrowserApp.audio._voices].filter(voice=>!voice.ended).length'),
      count => count === 1,
      'one active preview voice',
    );
    await page.waitForTimeout(600);
    await transport.getByRole('button', { name: 'Stop', exact: true }).click();
    await transport.getByRole('button', { name: 'Stop', exact: true }).click();

    const played = session.console.slice(before).filter(message => message.text.startsWith('Playing'));

    assert(played.length === 1, `${played.length} voices started`);
    await selectAsset(frame, 'ship');
  });

  await check('asset browser: leaving the tool while a load is in flight raises nothing', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>(done => (release = done));
    let requested = false;

    await page.route('**/video/high-fps.webm*', async route => {
      requested = true;
      await held;
      await route.continue().catch(() => undefined);
    });

    try {
      await selectAsset(frame, 'videoHighFps');
      await waitFor(
        () => Promise.resolve(requested),
        value => value,
        'the held high-fps video request',
      );

      const errorsBefore = session.pageErrors.length;

      await page.locator('nav[aria-label="Playground tools"]').getByRole('link', { name: 'Playground', exact: true }).click();
      await waitFor(
        () => Promise.resolve(page.url()),
        url => new URL(url).pathname.endsWith('/en/playground/'),
        'navigation away from the tool',
      );
      await page.locator('[data-playground-gallery]').waitFor();
      const example = page.locator('[data-gallery-example="physics/sprite-follows-body.js"] a');
      await example.waitFor({ state: 'visible' });
      assert((await page.locator('iframe').count()) === 0, 'The gallery does not keep the retired tool preview');
      release();
      await page.waitForTimeout(2000);
      assert(session.pageErrors.length === errorsBefore, `errors: ${session.pageErrors.slice(errorsBefore).join(' | ')}`);
      await example.click();
      const nextFrame = await previewFrame(page);
      await nextFrame.locator('canvas').waitFor({ state: 'visible' });
      await nextFrame.waitForFunction("['active', 'fallback'].includes(window.__EXAMPLE_RENDERER_STATUS__?.phase)");
      assert(!(await nextFrame.locator('body').getAttribute('data-preview-blanked')), 'an uncaught error blanked the new preview');
      assert(session.pageErrors.length === errorsBefore, `errors: ${session.pageErrors.slice(errorsBefore).join(' | ')}`);
    } finally {
      release();
      await page.unroute('**/video/high-fps.webm*');
    }
  });

  await page.context().close();

  await check('asset browser: playback waiting for the audio unlock is cancelled by a switch', async () => {
    // A fresh page: no real gesture has happened yet, so audio is still locked
    // and every interaction below until the final click is a synthetic one.
    const locked = await openAssetBrowser(browser, origin, base);
    const lockedFrame = await assetFrame(locked.page);
    const clickPlay = `[...document.querySelectorAll('[aria-label="Preview controls"] button')].find(button => button.textContent === 'Play').click()`;

    await selectAsset(lockedFrame, 'soundUiClick', { trusted: false });
    await lockedFrame.getByRole('button', { name: 'Play', exact: true }).waitFor();
    await lockedFrame.evaluate(clickPlay);
    await waitFor(
      () => lockedFrame.locator('aside[aria-label="Selected asset"]').innerText(),
      text => text.includes('Waiting for the browser to allow audio'),
      'the locked state',
    );
    await selectAsset(lockedFrame, 'ship', { trusted: false });
    await waitFor(
      () => inspectorHeading(lockedFrame),
      text => text === 'Ship',
      'the switch',
    );

    // A real click: the gesture the browser unlocks audio for.
    const canvas = lockedFrame.locator('canvas');
    const rect = (await canvas.boundingBox())!;

    await canvas.click({ position: { x: (610 * rect.width) / 1280, y: rect.height / 2 } });
    await locked.page.waitForTimeout(800);
    assert(!locked.console.some(message => message.text.startsWith('Playing')), 'a cancelled start played after the unlock');

    // The same path without the switch does start once audio is allowed.
    await selectAsset(lockedFrame, 'soundUiClick', { trusted: false });
    await lockedFrame.getByRole('button', { name: 'Play', exact: true }).waitFor();
    await lockedFrame.evaluate(clickPlay);
    await waitFor(
      async () => locked.console.filter(message => message.text.startsWith('Playing')).length,
      count => count === 1,
      'the uncancelled start',
    );
    await locked.page.context().close();
  });

  return snippets;
};

/** Type-checks every generated snippet as its own module against the engine sources. */
const typecheckSnippets = async (snippets: string[]): Promise<void> => {
  await check(`asset browser generated snippets type-check (${snippets.length})`, async () => {
    assert(snippets.length > 0, 'no snippets were collected');
    await rm(snippetDir, { recursive: true, force: true });
    await mkdir(snippetDir, { recursive: true });

    const files = await Promise.all(
      snippets.map(async (snippet, index) => {
        const file = join(snippetDir, `snippet-${String(index).padStart(2, '0')}.ts`);

        await writeFile(file, snippet);

        return file;
      }),
    );
    const config = ts.getParsedCommandLineOfConfigFile(
      resolve(repoRoot, 'tsconfig.examples.json'),
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: diagnostic => {
          throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
        },
      },
    );

    assert(config, 'tsconfig.examples.json did not parse');

    const program = ts.createProgram(files, { ...config.options, noEmit: true });
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .filter(diagnostic => diagnostic.file && files.includes(resolve(diagnostic.file.fileName)));

    assert(
      diagnostics.length === 0,
      diagnostics
        .slice(0, 8)
        .map(diagnostic => `${diagnostic.file!.fileName}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`)
        .join('\n'),
    );
  });
};

const exampleLifecycleChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  for (const width of [320, 390, 1280]) {
    for (const example of ['tweens-animation/tween-basics', 'showcase/boss-intro-cinematic']) {
      await check(`featured example layout: ${example} at ${width}px`, async () => {
        const phone = width < 720;
        const context = await browser.newContext({
          viewport: { width, height: phone ? 844 : 720 },
          deviceScaleFactor: phone ? 2 : 1,
          hasTouch: phone,
          ...(options.shots ? { recordVideo: { dir: options.shots, size: { width, height: phone ? 440 : 720 } } } : {}),
        });
        const page = await context.newPage();
        watchPage(page);
        const pageErrors: string[] = [];
        const observations: Array<Record<string, unknown>> = [];
        page.on('pageerror', error => pageErrors.push(error.message));

        const shot = async (state: string): Promise<void> => {
          if (options.shots) {
            await mkdir(options.shots, { recursive: true });
            await page.locator('canvas').screenshot({ path: join(options.shots, `${example.split('/').at(-1)}-${width}-${state}.png`) });
          }
        };

        try {
          await page.goto(`${origin}${base}/preview.html?v=current`, { waitUntil: 'domcontentloaded' });

          // Match the phone preview's available host height without depending
          // on shell scaling. Fixed-world examples retain their own aspect.
          if (phone) {
            await page.evaluate('document.body.style.height = "440px"');
          }

          const response = await page.request.get(`${origin}${base}/examples/${example}.js`);
          assert(response.ok(), `Cannot load served example ${example}: HTTP ${response.status()}`);

          if (example === 'showcase/boss-intro-cinematic') {
            // The engine can consume captured keys before later window listeners run.
            await page.evaluate(`(() => {
              globalThis.__featuredKeys = 0;
              addEventListener('keydown', event => {
                if (event.isTrusted && event.code === 'KeyR') globalThis.__featuredKeys++;
              }, { capture: true });
            })()`);
          }

          const source = (await response.text()).replace(
            '\nawait startExample',
            '\nglobalThis.__acceptanceApp = app; globalThis.__featuredErrors = []; app.onError.add(error => globalThis.__featuredErrors.push(error.message));\nawait startExample',
          );
          await page.evaluate(async source => {
            const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));

            try {
              await import(url);
            } finally {
              URL.revokeObjectURL(url);
            }
          }, source);
          await page.waitForFunction('globalThis.__acceptanceApp?.scenes.currentScene?.state === "active"');
          const frames = () => page.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
          await frames();
          await shot('initial');

          if (example.startsWith('tweens')) {
            const geometry = () =>
              page.evaluate<{
                sprite: { x: number; y: number; right: number; bottom: number };
                width: number;
                panelTop: number;
                pauseVisible: boolean;
                paused: boolean;
                position: { x: number; y: number };
              }>(`(() => {
              const app = globalThis.__acceptanceApp, scene = app.scenes.currentScene;
              const scale = app.canvas.getBoundingClientRect().width / app.width;
              const sprite = scene.sprite.getBounds(), panel = scene.panel.element.getBounds();
              const pause = scene.panel.actions['Pause / Resume'].getBounds();
              const scroll = scene.panel.element.children.find(node => node.constructor.name === 'ScrollContainer');
              const viewport = scroll.getBounds();
              return { width: app.canvas.getBoundingClientRect().width, sprite: { x: sprite.x * scale, y: sprite.y * scale,
                right: (sprite.x + sprite.width) * scale, bottom: (sprite.y + sprite.height) * scale },
                panelTop: panel.y * scale, paused: scene.motionPaused, position: { ...scene.position },
                pauseVisible: !scroll.clip && pause.y >= viewport.y && pause.y + pause.height <= viewport.y + viewport.height + 1 };
            })()`);

            const contained = async (state: string): Promise<void> => {
              const layout = await geometry();
              observations.push({ state, ...layout });
              assert(layout.pauseVisible, `${state}: Pause must be visible without panel scrolling: ${JSON.stringify(layout)}`);
              assert(
                layout.sprite.x >= 8 &&
                  layout.sprite.right <= layout.width * 0.6 &&
                  layout.sprite.y >= 32 &&
                  layout.sprite.bottom <= layout.panelTop - 8,
                `${state}: full actor must remain inside its column above the panel: ${JSON.stringify(layout)}`,
              );
            };

            const clickTarget = async (x: number, y: number): Promise<void> => {
              const point = await page.evaluate<{ x: number; y: number }>(`(() => {
                const app = globalThis.__acceptanceApp, bounds = app.scenes.currentScene.bounds;
                const canvas = app.canvas.getBoundingClientRect();
                globalThis.__targetSteps = app.scenes.currentScene.steps;
                return { x: canvas.x + (bounds.x + bounds.width * ${x}) * canvas.width / app.width,
                  y: canvas.y + (bounds.y + bounds.height * ${y}) * canvas.height / app.height };
              })()`);
              await (phone ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y));
              await page.waitForFunction(`(() => {
                const scene = globalThis.__acceptanceApp.scenes.currentScene;
                return scene.moving && scene.steps !== globalThis.__targetSteps;
              })()`);
            };

            const pause = async (): Promise<void> => {
              const point = await page.evaluate<{ x: number; y: number }>(`(() => {
                const app = globalThis.__acceptanceApp, bounds = app.scenes.currentScene.panel.actions['Pause / Resume'].getBounds();
                const canvas = app.canvas.getBoundingClientRect();
                return { x: canvas.x + (bounds.x + bounds.width / 2) * canvas.width / app.width,
                  y: canvas.y + (bounds.y + bounds.height / 2) * canvas.height / app.height };
              })()`);
              await (phone ? page.touchscreen.tap(point.x, point.y) : page.mouse.click(point.x, point.y));
              await frames();
            };

            await contained('initial');

            for (const [x, y] of [
              [0.01, 0.01],
              [0.99, 0.01],
              [0.99, 0.99],
              [0.01, 0.99],
            ]) {
              await clickTarget(x!, y!);
              await page.waitForFunction('!globalThis.__acceptanceApp.scenes.currentScene.moving');
              await frames();
              const position = (await geometry()).position;
              assert(
                Math.abs(position.x - x!) < 0.02 && Math.abs(position.y - y!) < 0.02,
                `A real corner click must select ${x}, ${y}; got ${JSON.stringify(position)}`,
              );
              await contained(`target ${x}, ${y}`);
            }

            await shot('corner');
            await clickTarget(0.99, 0.01);
            await pause();
            const held = await geometry();
            assert(held.paused, 'Visible Pause must pause the tween');
            await page.waitForTimeout(150);
            assert(JSON.stringify((await geometry()).position) === JSON.stringify(held.position), 'Pause must hold the actor position');
            await pause();
            assert(!(await geometry()).paused, 'Visible Pause must resume the tween');
            await page.waitForFunction('!globalThis.__acceptanceApp.scenes.currentScene.moving');

            // Easing uses the native stepper when the complete list cannot fit.
            const easeButton = await page.evaluate<{ x: number; y: number }>(`(() => {
              const app = globalThis.__acceptanceApp;
              let row;
              const visit = node => { if (node.constructor.name === 'Label' && node.text === 'Ease') row = node.parent;
                for (const child of node.children ?? []) visit(child); };
              visit(app.scenes.currentScene._peekUI());
              const button = row.children.find(node => node.visible && node.labelNode?.text === '>');
              const bounds = button.getBounds(), canvas = app.canvas.getBoundingClientRect();
              return { x: canvas.x + (bounds.x + bounds.width / 2) * canvas.width / app.width,
                y: canvas.y + (bounds.y + bounds.height / 2) * canvas.height / app.height };
            })()`);
            const previousEase = await page.evaluate<string>('globalThis.__acceptanceApp.scenes.currentScene.panel.values.easing');
            await (phone ? page.touchscreen.tap(easeButton.x, easeButton.y) : page.mouse.click(easeButton.x, easeButton.y));
            await frames();
            assert(
              (await page.evaluate<string>('globalThis.__acceptanceApp.scenes.currentScene.panel.values.easing')) !== previousEase,
              'Clicking Ease must change the curve',
            );
            await clickNativeControl(page.mainFrame(), 'Mode', 'DemoDropdown');
            await page.keyboard.press('ArrowDown');
            await frames();
            await page.keyboard.press('ArrowDown');
            await frames();
            await page.keyboard.press('Enter');
            await page.waitForFunction('globalThis.__acceptanceApp.scenes.currentScene.panel.values.mode === "Route"');
            await clickTarget(0.01, 0.99);
            await page.waitForFunction('globalThis.__acceptanceApp.scenes.currentScene.leg === 4');
            await page.waitForFunction('!globalThis.__acceptanceApp.scenes.currentScene.moving');
            await contained('completed route');
            await shot('route');

            // Sample a curve that leaves [0, 1] throughout the real move.
            await page.evaluate(
              'globalThis.__acceptanceApp.scenes.currentScene.panel.set("mode", "One-way"); globalThis.__acceptanceApp.scenes.currentScene.panel.set("easing", "elasticOut")',
            );
            await frames();
            await clickTarget(0.01, 0.99);
            await page.waitForFunction('!globalThis.__acceptanceApp.scenes.currentScene.moving');
            await clickTarget(0.99, 0.01);
            const escaped = await page.evaluate<boolean>(`(async () => {
              const app = globalThis.__acceptanceApp, scene = app.scenes.currentScene;
              let escaped = false;
              do {
                await new Promise(requestAnimationFrame);
                const scale = app.canvas.getBoundingClientRect().width / app.width;
                const bounds = scene.sprite.getBounds(), panel = scene.panel.element.getBounds();
                escaped ||= bounds.x * scale < 8 || (bounds.x + bounds.width) * scale > app.width * scale * 0.6 ||
                  bounds.y * scale < 32 || bounds.y + bounds.height > panel.y - 8 / scale;
              } while (scene.moving);
              return escaped;
            })()`);
            assert(!escaped, 'Elastic overshoot must keep the complete actor above the panel and inside its column');

            const holdOvershoot = async (): Promise<void> => {
              // Native Pause is tested above. Hold a real rendered overshoot
              // on its observed frame, so input latency cannot miss the peak.
              await page.evaluate(`(() => {
                const app = globalThis.__acceptanceApp, scene = app.scenes.currentScene;
                const hold = () => {
                  if (scene.moving && scene.position.y > 1.15) {
                    app.onFrame.remove(hold);
                    scene.pause();
                  }
                };
                app.onFrame.add(hold);
              })()`);
              await clickTarget(0.01, 0.99);
              await page.waitForFunction('globalThis.__acceptanceApp.scenes.currentScene.motionPaused');
              const overshot = await geometry();
              observations.push({ state: 'frame-observed overshoot hold', ...overshot });
              assert(overshot.position.y > 1.15, `The regression must hold real overshoot: ${JSON.stringify(overshot)}`);
            };

            await holdOvershoot();
            await (phone ? page.touchscreen.tap(easeButton.x, easeButton.y) : page.mouse.click(easeButton.x, easeButton.y));
            await frames();
            await contained('curve changed during paused overshoot');
            await pause();
            await page.evaluate('globalThis.__acceptanceApp.scenes.currentScene.panel.set("easing", "elasticOut")');
            await frames();
            await clickTarget(0.99, 0.01);
            await page.waitForFunction('!globalThis.__acceptanceApp.scenes.currentScene.moving');
            await holdOvershoot();
            await clickTarget(0.99, 0.01);
            await pause();

            while (await page.evaluate<boolean>('globalThis.__acceptanceApp.scenes.currentScene.moving')) {
              await contained('target replaced during overshoot');
              await frames();
            }

            await contained('interrupted motion settled');

            if (!phone) {
              await page.evaluate('document.body.style.height = "440px"');
              await page.setViewportSize({ width: 390, height: 844 });
              await frames();
              await contained('desktop resized to phone');
              await shot('resized');
            }
          } else {
            const prompt = () =>
              page.evaluate<{
                fontSize: number;
                x: number;
                right: number;
                y: number;
                bottom: number;
                height: number;
                width: number;
                text: string;
              }>(`(() => {
              const app = globalThis.__acceptanceApp, text = app.scenes.currentScene.tapPrompt;
              const canvas = app.canvas.getBoundingClientRect(), scale = canvas.width / app.width, bounds = text.getBounds();
              return { fontSize: text.style.fontSize * text.scale.y * scale, x: bounds.x * scale,
                right: (bounds.x + bounds.width) * scale, y: bounds.y * scale,
                bottom: (bounds.y + bounds.height) * scale, height: canvas.height, width: canvas.width, text: text.text };
            })()`);

            const readable = async (state: string): Promise<void> => {
              const text = await prompt();
              observations.push({ state, ...text });
              assert(text.fontSize >= 14, `${state}: prompt must be at least 14 CSS px: ${JSON.stringify(text)}`);
              assert(
                text.x >= 8 && text.right <= text.width - 8 && text.y >= 8 && text.bottom <= text.height - 8,
                `${state}: prompt must fit safe insets: ${JSON.stringify(text)}`,
              );
            };

            assert(await page.evaluate<boolean>('globalThis.__acceptanceApp.audio.locked'), 'Start prompt must precede gesture unlock');
            await readable('start');
            const canvas = page.locator('canvas');
            await (phone ? canvas.tap({ position: { x: width / 2, y: 50 } }) : canvas.click({ position: { x: width / 2, y: 50 } }));
            await page.waitForFunction('globalThis.__acceptanceApp.scenes.currentScene.finished');
            await frames();
            await readable('replay');
            assert((await prompt()).text.toLowerCase().includes('replay'), 'Finished sequence must explain replay');
            await shot('finished');
            const sequence = () =>
              page.evaluate<Record<string, unknown>>(`(() => {
                const app = globalThis.__acceptanceApp, scene = app.scenes.currentScene;
                return { finished: scene.finished, started: scene.started, state: scene.state, locked: app.audio.locked,
                  keys: globalThis.__featuredKeys, focus: document.activeElement?.tagName, pageFocus: document.hasFocus(), errors: globalThis.__featuredErrors };
              })()`);
            await page.bringToFront();
            await page.keyboard.down('r');

            try {
              const restarted = await waitFor(sequence, value => !value.finished, 'keyboard replay to restart on keydown', 30_000);
              assert(restarted.keys === 1, 'Replay must follow one trusted KeyR event');
            } finally {
              await page.keyboard.up('r');
            }

            await waitFor(sequence, value => Boolean(value.finished), 'keyboard replay to finish', 30_000);
            await frames();
            await readable('keyboard replay');

            if (!phone) {
              await page.setViewportSize({ width: 320, height: 844 });
              await frames();
              await readable('desktop resized to phone');
              await shot('resized');
            }
          }

          const applicationErrors = await page.evaluate<string[]>('globalThis.__featuredErrors');
          assert(applicationErrors.length === 0, applicationErrors.join('\n'));
          assert(pageErrors.length === 0, pageErrors.join('\n'));
        } finally {
          await context.close();

          if (options.shots) {
            await writeFile(
              join(options.shots, `${example.split('/').at(-1)}-${width}-measurements.json`),
              JSON.stringify(
                {
                  example,
                  width,
                  deviceScaleFactor: phone ? 2 : 1,
                  hostHeight: phone ? 440 : 720,
                  observations,
                  video: await page.video()?.path(),
                },
                null,
                2,
              ),
            );
          }
        }
      });
    }
  }

  await exampleSceneOwnershipChecks(browser, origin, base, check);
  await check('video controls: real shortcuts, playback, resize and end', async () => {
    const session = await openPlayground(browser, origin, base, 'sprites-textures/video-drawable', { width: 1000, height: 700 });
    const { page, pageErrors } = session;

    try {
      const source = await readFile(resolve(repoRoot, 'examples/sprites-textures/video-drawable.ts'), 'utf8');
      await runSource(
        page,
        `${source}\n(globalThis as any).__videoApp = app;
(globalThis as any).__videoErrors = [];
app.onError.add(error => (globalThis as any).__videoErrors.push(error.message));`,
      );
      const frame = await previewFrame(page);
      await frame.waitForFunction('globalThis.__videoApp?.scenes.currentScene?.video?.duration > 0');
      const canvas = frame.locator('canvas').first();
      const nextFrames = () => frame.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');

      const pressUntil = async (key: string, condition: string, argument?: number): Promise<void> => {
        // Commands act on press. A slow render or a held key must not turn
        // Play/Pause into a timing-dependent tap gesture.
        await page.keyboard.down(key);

        try {
          await frame.waitForFunction(condition, argument);
        } finally {
          await page.keyboard.up(key);
        }

        await nextFrames();
      };

      await canvas.click({ position: { x: 100, y: 100 } });
      await pressUntil('Space', 'globalThis.__videoApp.scenes.currentScene.video.currentTime > 0');
      await pressUntil('Space', 'globalThis.__videoApp.scenes.currentScene.video.paused');

      for (const [key, expected] of [
        ['2', 1],
        ['1', 0],
        ['2', 1],
      ] as const) {
        await pressUntil(
          key,
          `index => {
            const scene = globalThis.__videoApp.scenes.currentScene;
            return scene.videoIdx === index && !scene.loading && scene.video.duration > 0;
          }`,
          expected,
        );
      }

      const messagesBeforeUnboundKey = session.console.length;
      await page.keyboard.press('3');
      await nextFrames();
      assert(
        (await frame.evaluate<number>('globalThis.__videoApp.scenes.currentScene.videoIdx')) === 1,
        'Unbound key 3 must preserve the clip',
      );
      assert(pageErrors.length === 0, pageErrors.join('\n'));
      const shortcutErrors = session.console.slice(messagesBeforeUnboundKey).filter(message => message.type === 'error');
      assert(shortcutErrors.length === 0, shortcutErrors.map(message => message.text).join('\n'));
      const inputErrors = await frame.evaluate<string[]>('globalThis.__videoErrors');
      assert(inputErrors.length === 0, inputErrors.join('\n'));

      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('tab', { name: 'Demo', exact: true }).click();
      const resized = await canvas.boundingBox();
      assert(resized !== null && resized.width <= 390 && resized.height > 0, 'Video preview must fit the resized viewport');
      await frame.evaluate(`(() => {
        const scene = globalThis.__videoApp.scenes.currentScene;
        scene.panel.set('loop', false);
        scene.panel.set('seek', 99);
      })()`);
      await canvas.click({ position: { x: 100, y: 100 } });
      await pressUntil('Space', '!globalThis.__videoApp.scenes.currentScene.video.paused');
      await frame.waitForFunction('globalThis.__videoApp.scenes.currentScene.video.videoElement.ended', undefined, { timeout: 15_000 });
      assert(
        await frame.evaluate<boolean>('globalThis.__videoApp.scenes.currentScene.panel.values.paused'),
        'End must update the pause control',
      );
      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } catch (error) {
      const state = await (
        await previewFrame(page)
      ).evaluate(`(() => {
        const app = globalThis.__videoApp;
        const scene = app?.scenes.currentScene;
        return { clip: scene?.videoIdx, loading: scene?.loading, media: scene?.mediaState, values: scene?.panel?.values,
          time: scene?.video?.currentTime, paused: scene?.video?.paused, errors: globalThis.__videoErrors,
          focus: document.activeElement?.tagName, visibility: document.visibilityState };
      })()`);
      console.error('[e2e] Video state:', JSON.stringify(state));
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  const examples = [
    'input/mouse-and-pointer',
    'input/key-rebinding',
    'input/multitouch',
    'showcase/dialog-system',
    'sprites-textures/blendmodes',
    'showcase/screen-shake-on-explosion',
    'sprites-textures/video-drawable',
    'audio-basics/play-sound',
    'audio-basics/sound-pool',
    'showcase/audio-visualisation',
    'pathfinding/grid-navigation',
    'audio-fx/ducking',
    'text-fonts/typographic-styling',
  ];

  for (const example of examples) {
    await check(`acceptance lifecycle: ${example}`, async () => {
      const session = await openPlayground(browser, origin, base, example);
      const { page, pageErrors } = session;
      let phase = 'compile and start';

      try {
        const source = await readFile(resolve(repoRoot, 'examples', `${example}.ts`), 'utf8');
        await runSource(page, `${source}\n(globalThis as any).__acceptanceApp = app;`);
        const frame = await previewFrame(page);
        await frame.waitForFunction('globalThis.__acceptanceApp?.state === "running"');
        const counts = () =>
          frame.evaluate(`Object.fromEntries(
          ['onPointerMove', 'onPointerDown', 'onPointerUp', 'onPointerTap', 'onPointerCancel', 'onKeyDown']
            .map(key => [key, globalThis.__acceptanceApp.input[key].count]))`);
        const baseline = JSON.stringify(await counts());
        const countPanels = () =>
          frame.evaluate<number>(`document.querySelectorAll('body > aside').length +
          (globalThis.__acceptanceApp.scenes.currentScene._peekUI()?.children.length ?? 0)`);
        const panels = await countPanels();

        if (
          [
            'input/mouse-and-pointer',
            'input/key-rebinding',
            'input/multitouch',
            'sprites-textures/blendmodes',
            'sprites-textures/video-drawable',
            'pathfinding/grid-navigation',
          ].includes(example)
        ) {
          assert(panels > 0, `${example}: expected controls were absent`);
        }

        for (let cycle = 0; cycle < 2; cycle++) {
          phase = `restart ${cycle + 1}`;
          await frame.evaluate(`(() => {
            const app = globalThis.__acceptanceApp;
            globalThis.__acceptanceScene = app.scenes.currentScene.constructor;
            app.stop();
          })()`);
          await frame.waitForFunction('globalThis.__acceptanceApp.scenes.currentScene === null');
          await frame.evaluate('globalThis.__acceptanceApp.start(globalThis.__acceptanceScene)');
          assert(JSON.stringify(await counts()) === baseline, `${example}: input listeners grew after restart ${cycle + 1}`);
          assert((await countPanels()) === panels, `${example}: controls grew after restart`);
          const unlock = frame.getByRole('button', { name: 'Enable sound', exact: true });

          if (await unlock.isVisible()) {
            const bounds = await unlock.boundingBox();
            assert(bounds, 'audio unlock has no bounds');
            await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
          }

          await frame
            .locator('canvas')
            .first()
            .click({ position: { x: 100, y: 100 } });
          await page.keyboard.press('ArrowRight');

          if (example === 'input/multitouch') {
            await frame
              .locator('canvas')
              .first()
              .tap({ position: { x: 100, y: 100 } });
          }

          await frame.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
          assert(pageErrors.length === 0, pageErrors.join('\n'));
        }

        if (options.shots) {
          await mkdir(options.shots, { recursive: true });
          await frame.locator('body').screenshot({ path: resolve(options.shots, `${example.replaceAll('/', '-')}-restarted.png`) });
        }
      } catch (error) {
        await reportFailure(page, error);
        const frame = await previewFrame(page);
        const diagnostics = await frame.evaluate(
          `({url:location.href,body:document.body.innerText,app:globalThis.__acceptanceApp?.state,source:[...document.scripts].at(-1)?.textContent?.slice(-300)})`,
        );

        throw new Error(
          `${phase}: ${String(error)}; browser errors: ${JSON.stringify(pageErrors)}; console: ${JSON.stringify(session.console.filter(message => message.type === 'error').slice(-4))}; preview: ${JSON.stringify(diagnostics)}`,
          { cause: error },
        );
      } finally {
        await page.context().close();
      }
    });
  }
};

const clickNativeControl = async (frame: Frame, label: string, kind: string): Promise<void> => {
  await frame.waitForFunction('globalThis.__acceptanceApp?.scenes.currentScene?.state === "active"');
  await frame.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const hit = await frame.evaluate<{ x: number; y: number }>(`(() => {
    const app=globalThis.__acceptanceApp;
    let label;
    const visit=node=>{if(node.constructor.name==='Label'&&node.text===${JSON.stringify(label)})label=node;for(const child of node.children??[])visit(child);};
    visit(app.scenes.currentScene._peekUI());
    const node=label.parent.children.find(child=>child.constructor.name===${JSON.stringify(kind)});
    globalThis.__clickedNativeControl=node;
    const bounds=node.getBounds();
    return {x:(bounds.x+bounds.width/2)/app.width,y:(bounds.y+bounds.height/2)/app.height};
  })()`);
  const canvas = (await frame.locator('canvas').first().boundingBox())!;
  const mouse = frame.page().mouse;
  await mouse.move(canvas.x + hit.x * canvas.width, canvas.y + hit.y * canvas.height);
  await mouse.down();

  try {
    // Let the engine handle the press before delivering its release. Sliders
    // subscribe to the global release signal while handling pointer-down.
    await frame.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    await frame.waitForFunction(`globalThis.__acceptanceApp.interaction.focused === globalThis.__clickedNativeControl &&
      (globalThis.__clickedNativeControl.constructor.name !== 'Slider' || globalThis.__clickedNativeControl.dragging)`);
  } finally {
    await mouse.up();
  }

  await frame.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  await frame.waitForFunction('globalThis.__acceptanceApp.interaction.focused === globalThis.__clickedNativeControl');
  await frame.waitForFunction('globalThis.__clickedNativeControl.dragging !== true');
};

const workerChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('acceptance worker terrain: initial, unchanged reload, edited reload and new tab', async () => {
    const { page, pageErrors } = await openPlayground(browser, origin, base, 'tilemap/worker-streamed-terrain');
    page.setDefaultTimeout(15_000);

    let phase = 'initial';
    let generation = 0;

    const verifyTerrain = async (frame: Frame): Promise<void> => {
      generation++;

      for (const provider of ['worker', 'sync']) {
        phase = `generation ${generation}, ${provider}: focus control`;
        await clickNativeControl(frame, 'Provider', 'DemoDropdown');
        phase = `generation ${generation}, ${provider}: keyboard selection`;
        await frame.page().keyboard.press(provider === 'worker' ? 'ArrowDown' : 'ArrowUp');
        await frame.page().keyboard.press('Enter');
        phase = `generation ${generation}, ${provider}: resident chunks`;
        await frame.waitForFunction(value => {
          const scene = (
            globalThis as unknown as {
              __acceptanceApp: { scenes: { currentScene: { providerMode: string; streamer: { residentCount: number } } } };
            }
          ).__acceptanceApp.scenes.currentScene;

          return scene.providerMode === value && scene.streamer.residentCount > 0;
        }, provider);
      }
    };

    try {
      const source = `${await readFile(resolve(repoRoot, 'examples/tilemap/worker-streamed-terrain.ts'), 'utf8')}\n(globalThis as any).__acceptanceApp = app;`;
      await runSource(page, source);
      await verifyTerrain(await previewFrame(page));
      const previousUrl = (await previewFrame(page)).url();
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await waitFor(
        async () => (await previewFrame(page)).url(),
        url => url !== previousUrl,
        'worker reload generation',
      );
      await verifyTerrain(await previewFrame(page));

      for (let cycle = 0; cycle < 2; cycle++) {
        await runSource(page, `${source}\ndocument.body.dataset.editedTerrain = '${cycle}';`);
        const frame = await previewFrame(page);
        await frame.waitForFunction(value => document.body.dataset.editedTerrain === value, String(cycle));
        await verifyTerrain(frame);
        await page.locator('[data-example-header] details:not([data-example-context]) > summary').click();
        const popupPromise = page.waitForEvent('popup');
        await page.getByRole('button', { name: 'Open demo in new tab', exact: true }).click();
        const popup = await popupPromise;
        popup.on('pageerror', error => pageErrors.push(error.message));
        await popup.waitForFunction(value => document.body.dataset.editedTerrain === value, String(cycle));
        assert(await popup.evaluate(() => window.opener === null && document.referrer === ''), 'new tab exposes its opener or referrer');
        assert(
          await popup.evaluate(() => sessionStorage.getItem(new URLSearchParams(location.search).get('source-key')!) === null),
          'new tab retained consumed source',
        );
        await verifyTerrain(popup.mainFrame());
        await popup.close();
        const editedUrl = frame.url();
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        await waitFor(
          async () => (await previewFrame(page)).url(),
          url => url !== editedUrl,
          'edited worker reload generation',
        );
        const reloaded = await previewFrame(page);
        await reloaded.waitForFunction(value => document.body.dataset.editedTerrain === value, String(cycle));
        await verifyTerrain(reloaded);
      }

      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw new Error(`${phase}: ${String(error)}; errors: ${JSON.stringify(pageErrors)}`, { cause: error });
    } finally {
      await page.context().close();
    }
  });
};

const newTabChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('acceptance new tab: repeated edited TypeScript and unchanged reload', async () => {
    const { page, pageErrors } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      const source = await readFile(resolve(repoRoot, 'examples/getting-started/hello-world.ts'), 'utf8');

      for (let cycle = 0; cycle < 2; cycle++) {
        await runSource(page, `${source}\ndocument.body.dataset.editedExample = '${cycle}';`);
        const frame = await previewFrame(page);
        await frame.waitForFunction(value => document.body.dataset.editedExample === value, String(cycle));
        const previousUrl = frame.url();
        await page.getByRole('button', { name: 'Run', exact: true }).click();
        await waitFor(
          async () => (await previewFrame(page)).url(),
          url => url !== previousUrl,
          'unchanged edited reload',
        );
        await (await previewFrame(page)).waitForFunction(value => document.body.dataset.editedExample === value, String(cycle));
        await page.locator('[data-example-header] details:not([data-example-context]) > summary').click();
        const popupPromise = page.waitForEvent('popup');
        await page.getByRole('button', { name: 'Open demo in new tab', exact: true }).click();
        const popup = await popupPromise;
        popup.on('pageerror', error => pageErrors.push(error.message));
        await popup.waitForFunction(
          value => document.body.dataset.editedExample === value && document.querySelector('canvas'),
          String(cycle),
        );
        assert(await popup.evaluate(() => window.opener === null && document.referrer === ''), 'new tab exposes opener/referrer');
        assert(
          await popup.evaluate(() => sessionStorage.getItem(new URLSearchParams(location.search).get('source-key')!) === null),
          'source key retained',
        );
        await popup.close();
      }

      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });
};

const responsivePreviewChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('acceptance responsive preview: resize and restore remain inside the surface', async () => {
    const { page, pageErrors } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      await (await previewFrame(page)).locator('canvas').first().waitFor({ state: 'visible' });
      const measure = () =>
        page.locator('[data-preview-surface]').evaluate(surface => {
          const root = surface.querySelector('iframe')!.parentElement!;
          const outer = surface.getBoundingClientRect();
          const inner = root.getBoundingClientRect();

          return {
            width: inner.width,
            height: inner.height,
            available: surface.clientWidth,
            top: inner.top - outer.top,
            bottom: outer.bottom - inner.bottom,
          };
        });
      const fits = (layout: Awaited<ReturnType<typeof measure>>): boolean =>
        layout.width > 0 && layout.width <= layout.available + 1 && layout.top >= -1 && layout.bottom >= -1;

      for (const viewport of [
        { width: 1600, height: 1000 },
        { width: 1000, height: 800 },
        { width: 1600, height: 1000 },
      ]) {
        await page.setViewportSize(viewport);
        let previous = '';
        let stableSamples = 0;
        const settled = await waitFor(
          measure,
          layout => {
            const current = JSON.stringify(layout);
            stableSamples = fits(layout) && current === previous ? stableSamples + 1 : 0;
            previous = current;

            return stableSamples >= 2;
          },
          `preview fits at ${viewport.width}x${viewport.height}`,
        );
        await page.waitForTimeout(2000);
        const stable = await measure();
        assert(fits(stable), `preview clipped after settling: ${JSON.stringify(stable)}`);
        assert(
          Math.abs(stable.width - settled.width) <= 1 && Math.abs(stable.height - settled.height) <= 1,
          'preview scale did not remain stable',
        );
      }

      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });
};

const crtChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('acceptance CRT: toggle, strength and RGB separation change rendered pixels', async () => {
    const { page, pageErrors } = await openPlayground(browser, origin, base, 'filters/crt-scanlines');

    try {
      const source = await readFile(resolve(repoRoot, 'examples/filters/crt-scanlines.ts'), 'utf8');
      // Freeze grain time while the scene and native UI keep updating.
      await runSource(
        page,
        `${source.replace('this.filter.time += delta;', 'this.filter.time += 0;')}\n(globalThis as any).__acceptanceApp = app;\n(globalThis as any).__crtBackend = app.backend.backendType;`,
      );
      const frame = await previewFrame(page);
      await frame.waitForFunction('globalThis.__crtBackend !== undefined');
      console.log(`[e2e] CRT backend: ${await frame.evaluate('globalThis.__crtBackend')}`);
      const canvas = frame.locator('canvas').first();

      const capture = async (): Promise<string> => {
        await frame.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');

        return (await canvas.screenshot()).toString('base64');
      };

      const difference = async (first: string, second: string): Promise<number> =>
        page.evaluate(
          async ([a, b]) => {
            const images = await Promise.all(
              [a, b].map(async data => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())),
            );
            const pixels = images.map(image => {
              const surface = new OffscreenCanvas(image.width, image.height);
              const context = surface.getContext('2d')!;
              context.drawImage(image, 0, 0);
              // Compare the scene away from the controls and any keyboard focus outline.
              const data = context.getImageData(0, Math.ceil(image.height * 0.2), image.width, Math.floor(image.height * 0.5)).data;
              image.close();

              return data;
            });
            let changed = 0;

            for (let i = 0; i < pixels[0]!.length; i += 4) {
              if (pixels[0]![i] !== pixels[1]![i] || pixels[0]![i + 1] !== pixels[1]![i + 1] || pixels[0]![i + 2] !== pixels[1]![i + 2]) {
                changed++;
              }
            }

            return changed;
          },
          [first, second],
        );

      const setSlider = async (name: string, key: 'Home' | 'End'): Promise<void> => {
        await clickNativeControl(frame, name, 'Slider');
        await page.keyboard.press(key);
      };

      const on = await capture();
      await clickNativeControl(frame, 'CRT', 'Toggle');
      assert((await difference(on, await capture())) > 500, 'CRT toggle changed no meaningful scene pixels');
      await clickNativeControl(frame, 'CRT', 'Toggle');
      assert((await difference(on, await capture())) === 0, 'CRT toggle did not restore the frozen scene');
      await setSlider('RGB separation', 'Home');
      await setSlider('Effect strength', 'Home');
      const clean = await capture();
      await setSlider('Effect strength', 'End');
      const strong = await capture();
      assert((await difference(clean, strong)) > 500, 'CRT strength changed no meaningful scene pixels');
      await setSlider('RGB separation', 'End');
      assert((await difference(strong, await capture())) > 500, 'CRT RGB separation changed no meaningful scene pixels');
      await setSlider('RGB separation', 'Home');
      const restoredDifference = await difference(strong, await capture());
      assert(restoredDifference === 0, `CRT RGB separation did not restore the frozen scene (${restoredDifference} pixels)`);
      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });
};

const maskChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('acceptance mask: circular region is visible', async () => {
    const { page } = await openPlayground(browser, origin, base, 'scene-graph/masks');

    try {
      const frame = await previewFrame(page);
      const canvas = frame.locator('canvas').first();
      await canvas.waitFor({ state: 'visible' });
      // Wait for the asynchronous texture, then sample the actual composited canvas capture.
      await waitFor(
        async () => {
          const png = await canvas.screenshot();

          return page.evaluate(async data => {
            const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
            const surface = new OffscreenCanvas(bitmap.width, bitmap.height);
            const context = surface.getContext('2d')!;
            context.drawImage(bitmap, 0, 0);
            const pixels = context.getImageData(
              Math.floor(bitmap.width * 0.69),
              Math.floor(bitmap.height * 0.38),
              Math.floor(bitmap.width * 0.12),
              Math.floor(bitmap.height * 0.24),
            ).data;
            bitmap.close();
            let visible = 0;

            for (let i = 0; i < pixels.length; i += 4) {
              if (pixels[i]! + pixels[i + 1]! + pixels[i + 2]! > 30) {
                visible++;
              }
            }

            return visible;
          }, png.toString('base64'));
        },
        visible => visible > 100,
        'the circular masked image',
      );

      if (options.shots) {
        await mkdir(options.shots, { recursive: true });
        await canvas.screenshot({ path: resolve(options.shots, 'mask-circular-region.png') });
      }
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });
};

const audioBusChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('acceptance audio bus: idle mute and rapid gain replacement', async () => {
    const { page } = await openPlayground(browser, origin, base, 'audio-basics/audio-buses');

    try {
      const frame = await previewFrame(page);
      await frame.locator('canvas').first().click();
      const peaks = await frame.evaluate<{
        audible: number;
        idleMuted: number;
        restored: number;
        muted: number;
        unmuted: number;
        continuousMuted: number;
        continuousRestored: number;
        nonzero: number;
        interruptedFade: number;
        maxStep: number;
        windows: Array<{ peak: number; step: number; samples: number }>;
      }>(`(async () => {
        const { AudioBus, getAudioContext } = await import('@codexo/exojs');
        const context = getAudioContext();
        await context.resume();
        const bus = new AudioBus('idle-regression');
        const processor = 'class Meter extends AudioWorkletProcessor { constructor() { super(); this.window = null; this.port.onmessage = e => { if (Array.isArray(e.data)) { this.window = e.data; this.step = 0; this.previous = []; } else { this.window[0] = e.data.start; this.window[1] = e.data.end; } this.peak = 0; this.samples = 0; }; } process(inputs) { if (this.window) { const [start, end, transition] = this.window; for (let i = 0; i < 128; i++) { const time = currentTime + i / sampleRate; if (time >= start && time < end) { this.samples++; for (const channel of inputs[0]) this.peak = Math.max(this.peak, Math.abs(channel[i])); } if (time >= transition && time < end) { for (let channel = 0; channel < inputs[0].length; channel++) { const value = inputs[0][channel][i]; if (this.previous[channel] !== undefined) this.step = Math.max(this.step, Math.abs(value - this.previous[channel])); this.previous[channel] = value; } } } if (currentTime + 128 / sampleRate >= end) { this.port.postMessage({peak:this.peak,samples:this.samples,step:this.step}); this.window = null; } } return true; } } registerProcessor("acceptance-meter", Meter);';
        const url = URL.createObjectURL(new Blob([processor], {type: 'text/javascript'}));
        await context.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        const meter = new AudioWorkletNode(context, 'acceptance-meter');
        bus.getOutputNode().connect(meter);
        meter.connect(context.destination);
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        let maxStep = 0;
        const windows = [];
        const probe = async (change = null) => {
          const source = context.createBufferSource();
          const buffer = context.createBuffer(1, context.sampleRate * (change ? 3 : 0.3), context.sampleRate);
          // Fill before assignment so the source acquires initialized PCM.
          buffer.getChannelData(0).fill(0.1);
          source.buffer = buffer;
          source.connect(bus.getInputNode());
          const start = context.currentTime + 0.1;
          const measured = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('PCM window timed out: ' + context.state)), 5000);
            meter.port.onmessage = event => { clearTimeout(timeout); resolve(event.data); };
          });
          // A busy page delays timers by far more than the gain ramps take, so the peak
          // window follows the audio time the change actually landed at, not a fixed offset.
          meter.port.postMessage(change ? [Infinity, start + 2.9, start + 0.03] : [start - 0.01, start + 0.25, start + 0.03]);
          source.start(start);
          if (change) {
            while (context.currentTime < start + 0.05) await sleep(5);
            await change();
            const settled = context.currentTime + 0.1;
            if (settled + 0.1 > start + 2.9) throw new Error('Gain change landed after the probe signal');
            meter.port.postMessage({ start: settled, end: settled + 0.1 });
          }
          const {peak, samples, step} = await measured;
          windows.push({peak, samples, step});
          maxStep = Math.max(maxStep, step);
          if (samples < context.sampleRate * 0.09) throw new Error('Incomplete PCM window');
          source.stop(); source.disconnect();
          await sleep(500);
          return peak;
        };
        try {
          const audible = await probe();
          bus.volume = 0;
          await sleep(500);
          const idleMuted = await probe();
          bus.volume = 1; bus.volume = 0; bus.volume = 0.5;
          await sleep(100);
          const restored = await probe();
          bus.muted = true;
          await sleep(100);
          const muted = await probe();
          bus.muted = false;
          await sleep(100);
          const unmuted = await probe();
          const continuousMuted = await probe(() => { bus.volume = 0; });
          const continuousRestored = await probe(async () => {
            bus.volume = 1; await sleep(5); bus.volume = 0; await sleep(5); bus.volume = 0.5;
          });
          const nonzero = await probe(async () => {
            bus.volume = 0.8; await sleep(5); bus.volume = 0.3;
          });
          const interruptedFade = await probe(async () => {
            bus.volume = 1; await sleep(5); bus.fadeOut(0.05, { stopAfter: false });
          });
          return { audible, idleMuted, restored, muted, unmuted, continuousMuted, continuousRestored, nonzero, interruptedFade, maxStep, windows };
        } finally { bus.destroy(); meter.disconnect(); meter.port.close(); }
      })()`);
      assert(peaks.audible > 0.07 && peaks.audible < 0.072, `missing calibration signal: ${JSON.stringify(peaks)}`);
      assert(peaks.maxStep < 0.001, `gain transition discontinuity: ${JSON.stringify(peaks)}`);
      assert(
        Math.abs(peaks.continuousRestored / peaks.audible - 0.5) < 0.01,
        `active reversal ended at wrong gain: ${JSON.stringify(peaks)}`,
      );
      assert(
        peaks.idleMuted === 0 && peaks.muted === 0 && peaks.continuousMuted === 0 && peaks.interruptedFade === 0,
        `muted bus leaked samples: ${JSON.stringify(peaks)}`,
      );
      assert(
        Math.abs(peaks.restored / peaks.audible - 0.5) < 0.01 &&
          Math.abs(peaks.unmuted / peaks.audible - 0.5) < 0.01 &&
          Math.abs(peaks.nonzero / peaks.audible - 0.3) < 0.01,
        `replacement gain incorrect: ${JSON.stringify(peaks)}`,
      );
      console.log(`[e2e] PCM ${options.browser}: ${JSON.stringify(peaks)}`);
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });
};

const headerChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('legacy example listing redirects to the localized Playground without JavaScript', async () => {
    const page = await browser.newPage({ javaScriptEnabled: false });
    watchPage(page);

    try {
      for (const locale of ['en', 'de']) {
        const playground = `${origin}${base}/${locale}/playground/`;
        await page.goto(`${playground}tools/`);
        await page.waitForURL(playground, { timeout: 5000 });
        assert((await page.locator('html').getAttribute('lang')) === locale, `legacy listing lost the ${locale} locale`);
        assert((await page.locator('[data-app-header]').boundingBox())?.y === 0, 'the site header has space above it');
      }
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  const sizingSource = (policy: 'ResponsiveCanvasSizing' | 'FixedResolutionCanvasSizing') => `
    import { Application, Scene, ${policy} } from '@codexo/exojs';
    import { startExample } from '@examples/runtime';
    class SizingScene extends Scene {}
    const app = new Application({
      scenes: { SizingScene },
      canvas: { width: 1280, height: 720, mount: document.body, sizing: new ${policy}(${policy === 'ResponsiveCanvasSizing' ? '{ minAspect: 1 }' : ''}) }
    });
    document.body.dataset.sizingInstance = String(Math.random());
    await startExample(app, () => app.start(SizingScene));`;

  await check('experience: fresh visitors can play, inspect code and choose the next experiment', async () => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    watchPage(page);

    try {
      await page.goto(`${origin}${base}/en/playground/`, { waitUntil: 'domcontentloaded' });
      await page.locator('[data-playground-gallery]').waitFor();
      await page.locator('[data-gallery-example]').first().waitFor();
      assert((await page.locator('iframe').count()) === 0, 'The gallery does not start example runtimes');
      const header = await page.locator('[data-app-header]').boundingBox();
      assert(header?.y === 0, 'the site header has space above it');
      const paths = await page
        .locator('[data-gallery-example]')
        .evaluateAll(cards => cards.slice(0, 4).map(card => card.getAttribute('data-gallery-example')!.replace(/\.js$/, '')));
      assert(
        paths.join('|') ===
          'physics/sprite-follows-body|tweens-animation/tween-basics|filters/custom-fragment-shader|showcase/boss-intro-cinematic',
        `unexpected highlight order: ${paths.join(', ')}`,
      );
      await page.locator('[data-gallery-example="physics/sprite-follows-body.js"] a').click();
      await previewFrame(page);
      await page.getByRole('button', { name: 'View code', exact: true }).click();
      assert((await page.locator('[data-layout]').getAttribute('data-layout')) === 'split', 'View code did not reveal the workspace');
      assert(await page.locator('#playground-code').isVisible(), 'source is not visible');
      await page.getByRole('link', { name: /Next experiment Tweens and Easing/ }).click();
      await page.getByRole('heading', { name: 'Tweens and Easing', exact: true }).waitFor();
      await page.goBack();
      await page.getByRole('heading', { name: 'Drag and Throw Physics', exact: true }).waitFor();
      await openExampleList(page);
      await page.locator('#playground-navigation').getByRole('button', { name: 'All examples', exact: true }).click();
      assert(
        await page
          .locator('#playground-navigation')
          .getByRole('link', { name: /^Lazy Sprite from a Path/ })
          .isVisible(),
        'the original recipe is not discoverable',
      );
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await context.close();
    }
  });

  await check('experience: fresh touch visitors can start the physics default', async () => {
    for (const deviceScaleFactor of [1, 2]) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        deviceScaleFactor,
        ...(options.browser === 'chromium' ? { isMobile: true } : {}),
      });
      const page = await context.newPage();
      watchPage(page);

      try {
        await page.goto(`${origin}${base}/en/playground/`, { waitUntil: 'domcontentloaded' });
        await page.locator('[data-gallery-example="physics/sprite-follows-body.js"] a').click();
        await page.getByRole('heading', { name: 'Drag and Throw Physics', exact: true }).waitFor();
        const frame = await previewFrame(page);
        await frame.waitForFunction(
          "['active', 'fallback'].includes(window.__EXAMPLE_RENDERER_STATUS__?.phase) && document.querySelector('canvas')?.clientWidth > 0",
        );
        await frame.evaluate(
          'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))',
        );
        assert(await frame.locator('canvas').isVisible(), 'the canvas disappeared after its host resized');
        assert((await frame.locator('[data-preview-blanked]').count()) === 0, 'default preview was replaced by a capability warning');
        assert((await page.locator('[class*="unavailable-overlay"]').count()) === 0, 'default is unavailable in a fresh touch session');
        assert(await page.evaluate(() => navigator.maxTouchPoints > 0), 'the browser was not configured for touch');
        assert(
          (await page.getByRole('tab', { name: 'Demo', exact: true }).boundingBox())!.y >= 0,
          'preview startup scrolled the mobile controls out of view',
        );
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await context.close();
      }
    }
  });

  await check('experience: mobile view and source tabs provide complete keyboard navigation', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world', { width: 390, height: 844 });

    try {
      const demo = page.getByRole('tab', { name: 'Demo', exact: true });
      const code = page.getByRole('tab', { name: 'Code', exact: true });
      await demo.focus();
      await page.keyboard.press('ArrowRight');
      assert(
        (await code.getAttribute('aria-selected')) === 'true' && (await code.evaluate(node => node === document.activeElement)),
        'ArrowRight did not select and focus Code',
      );
      await page.keyboard.press('Home');
      assert((await demo.getAttribute('aria-selected')) === 'true', 'Home did not select Demo');
      await page.keyboard.press('End');
      assert((await code.getAttribute('aria-selected')) === 'true', 'End did not select Code');
      await openProjectFile(page, 'shared/runtime.ts');
      const tabs = page.getByRole('tablist', { name: 'Project files', exact: true });
      const helper = tabs.getByRole('tab', { name: 'runtime.ts', exact: true });
      const entry = tabs.getByRole('tab', { name: /hello-world\.ts.*Entry/ });
      await helper.focus();
      await page.keyboard.press('Home');
      assert(
        (await entry.getAttribute('aria-selected')) === 'true' && (await entry.evaluate(node => node === document.activeElement)),
        'Home did not select and focus the entry tab',
      );
      await page.keyboard.press('End');
      assert(
        (await helper.getAttribute('aria-selected')) === 'true' && (await helper.evaluate(node => node === document.activeElement)),
        'End did not select and focus the helper tab',
      );
      await page.keyboard.press('ArrowRight');
      assert((await entry.getAttribute('aria-selected')) === 'true', 'ArrowRight did not wrap to the entry tab');
      await page.keyboard.press('ArrowLeft');
      assert((await helper.getAttribute('aria-selected')) === 'true', 'ArrowLeft did not wrap to the helper tab');
      await page.getByRole('button', { name: 'Copy', exact: true }).focus();
      assert(
        await page.getByRole('button', { name: 'Copy', exact: true }).evaluate(node => node === document.activeElement),
        'The visible file actions are keyboard focusable',
      );
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('experience: mobile Run reports completion and preserves the active file and cursor', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world', { width: 390, height: 844 });

    try {
      await page.getByRole('tab', { name: 'Code', exact: true }).click();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await page.locator('.monaco-editor [role="textbox"]').focus();
      await page.keyboard.press(endOfDocumentKey);
      await page.keyboard.type('\ndocument.body.dataset.experienceRun = "updated";');
      await page.getByText('Changed — Run to update the demo', { exact: true }).waitFor();
      const snapshot = () =>
        page.evaluate<string>(
          'JSON.stringify({uri:window.monaco.editor.getEditors()[0].getModel().uri.toString(),source:window.monaco.editor.getEditors()[0].getValue(),cursor:window.monaco.editor.getEditors()[0].getPosition()})',
        );
      const before = await snapshot();
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.locator('[data-run-status="updated"]').waitFor();
      assert(
        (await page.getByRole('tab', { name: 'Code', exact: true }).getAttribute('aria-selected')) === 'true',
        'Run unexpectedly changed the active editor view',
      );
      await page.getByRole('button', { name: 'Show demo', exact: true }).click();
      await (await previewFrame(page)).waitForFunction(() => document.body.dataset.experienceRun === 'updated');
      await page.getByRole('tab', { name: 'Code', exact: true }).click();
      assert((await snapshot()) === before, 'view switching changed source, file or cursor');

      const previousUrl = (await previewFrame(page)).url();
      await page.evaluate(
        `window.__experiencePostMessage = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function(message, ...rest) {
          if (JSON.stringify(message).includes('getEmitOutput')) {
            // Return the worker protocol's normal rejection. Throwing from
            // postMessage is swallowed by Monaco before its RPC can settle.
            queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: {
              type: 1, vsWorker: message.vsWorker, seq: message.req,
              err: { $isError: true, name: 'Error', message: 'controlled emit failure' }
            } })));
            return;
          }
          return window.__experiencePostMessage.call(this, message, ...rest);
        };`,
      );
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.locator('[data-run-status="error"]').waitFor();
      assert((await previewFrame(page)).url() === previousUrl, 'failed emit replaced the last running preview');
      assert((await snapshot()) === before, 'failed emit changed the editor state');
      await page.evaluate('Worker.prototype.postMessage = window.__experiencePostMessage');
      await runSource(page, "throw new Error('EXPERIENCE_RUNTIME');");
      await page.locator('[data-run-status="error"]').waitFor();
      assert(
        (await page.getByRole('button', { name: 'Show demo', exact: true }).count()) === 0,
        'runtime failure was presented as an updated demo',
      );
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('experience: completion follows module evaluation, imports and top-level await', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      await runSource(page, "console.log('COMPLETE_WITHOUT_RENDERER');");
      await page.locator('[data-run-status="updated"]').waitFor();

      await runSource(
        page,
        `import { startExample } from '../shared/runtime.js';
        document.body.dataset.entryUrl = import.meta.url;
        document.body.dataset.relativeImport = typeof startExample;
        await new Promise(resolve => { (globalThis as any).finishRun = resolve; });
        document.body.dataset.afterAwait = 'complete';`,
      );
      const awaiting = await previewFrame(page);
      await awaiting.waitForFunction("typeof globalThis.finishRun === 'function'");
      assert((await page.locator('[data-run-status]').getAttribute('data-run-status')) === 'running', 'pending await completed early');
      assert(
        (await awaiting.locator('body').getAttribute('data-entry-url')) === `${origin}${base}/examples/getting-started/hello-world.js`,
        'The project module retains its original resource URL',
      );
      assert((await awaiting.locator('body').getAttribute('data-relative-import')) === 'function', 'relative import failed');
      await awaiting.evaluate('globalThis.finishRun()');
      await page.locator('[data-run-status="updated"]').waitFor();
      assert((await awaiting.locator('body').getAttribute('data-after-await')) === 'complete', 'completion preceded the final statement');

      await runSource(page, "await Promise.reject(new Error('EXPERIENCE_AWAIT_REJECTION'));");
      await page.locator('[data-run-status="error"]').waitFor();
      const lastPreview = (await previewFrame(page)).url();
      await page.evaluate('window.monaco.editor.getEditors()[0].getModel().setValue("import \'./missing-experience-module.js\';")');
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.locator('[data-run-status="error"]').waitFor();
      await page.getByRole('alert').filter({ hasText: 'Cannot find project file ./missing-experience-module.js' }).waitFor();
      assert((await previewFrame(page)).url() === lastPreview, 'An unresolved project import retains the preceding preview');

      await runSource(page, 'await new Promise(() => {});');
      await page.locator('[data-run-status="running"]').waitFor();
      await page.evaluate('window.__olderPreviewError = document.querySelector(\'iframe[title^="Live demo:"]\').contentWindow.onerror');
      await runSource(page, "document.body.dataset.newGeneration = 'complete';");
      await page.locator('[data-run-status="updated"]').waitFor();
      await page.evaluate("window.__olderPreviewError('older run error', '', 0, 0, new Error('older run error'))");
      assert(
        (await page.locator('[data-run-status]').getAttribute('data-run-status')) === 'updated',
        'an older error changed the current status',
      );
      assert(
        (await (await previewFrame(page)).locator('body').getAttribute('data-new-generation')) === 'complete',
        'a pending older run blocked the newest completion',
      );
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('experience: renderer recovery preserves the actual Run outcome', async () => {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    await context.addInitScript(`(() => {
      Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, value: undefined });
      localStorage.setItem('exo-playground-layout', 'split');
      window.addEventListener('exo-preview-complete', () => {
        document.documentElement.dataset.recoveryModuleComplete = 'true';
      });
    })()`);
    const page = await context.newPage();
    watchPage(page);

    try {
      await page.goto(`${origin}${base}/en/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
      const frame = await previewFrame(page);
      await frame.waitForFunction('window.__EXAMPLE_RENDERER_STATUS__?.actual === "webgl2"');
      await frame.waitForFunction('document.documentElement.dataset.recoveryModuleComplete === "true"');
      const initialRunStatus = await waitFor(
        () => page.locator('[data-run-status]').getAttribute('data-run-status'),
        status => status === 'idle' || status === 'updated',
        'the completed initial Run outcome',
      );
      const generation = frame.url();

      for (const runtimeError of [false, true]) {
        // The backend owns automatic restoration. Observe both events before
        // loss instead of polling a failed phase that can last under a frame.
        await frame.evaluate(`(() => {
          const canvas = document.querySelector('canvas');
          const gl = canvas.getContext('webgl2');
          const extension = gl.getExtension('WEBGL_lose_context');
          if (!extension) throw new Error('WEBGL_lose_context is unavailable');
          const state = window.__rendererRecovery = { phases: [], exception: false, raised: false, result: null };
          const onError = event => {
            if (event.message.includes('RENDERER_RECOVERY_RUNTIME_ERROR')) state.exception = true;
          };
          const onStatus = event => {
            state.phases.push(event.detail.phase);
            if (event.detail.phase === 'failed' && ${runtimeError} && !state.raised) {
              state.raised = true;
              throw new Error('RENDERER_RECOVERY_RUNTIME_ERROR');
            }
            if (state.phases.includes('failed') && event.detail.actual === 'webgl2') {
              window.removeEventListener('exo-renderer-status', onStatus);
              window.removeEventListener('error', onError);
              state.result = {
                phases: state.phases,
                exception: state.exception,
                sameOwner: gl.canvas === canvas && canvas.ownerDocument === document,
                connected: canvas.isConnected
              };
            }
          };
          window.addEventListener('error', onError);
          window.addEventListener('exo-renderer-status', onStatus);
          extension.loseContext();
        })()`);
        await frame.waitForFunction('Boolean(window.__rendererRecovery?.result)');
        const result = await frame.evaluate<{
          phases: string[];
          exception: boolean;
          sameOwner: boolean;
          connected: boolean;
        }>('window.__rendererRecovery.result');
        assert(
          result.phases[0] === 'failed' && result.phases.some(phase => phase === 'active' || phase === 'fallback'),
          'renderer did not complete loss and restoration',
        );
        assert(frame.url() === generation && result.sameOwner, 'context recovery changed the iframe or canvas owner');
        assert(result.exception === runtimeError, 'the real runtime exception was not observed');
        assert(runtimeError || result.connected, 'renderer recovery detached the live canvas');
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        assert(
          (await page.locator('[data-run-status]').getAttribute('data-run-status')) === (runtimeError ? 'error' : initialRunStatus),
          runtimeError ? 'renderer recovery cleared a real execution error' : 'renderer recovery left a false Run failure',
        );
      }
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await context.close();
    }
  });

  await check('experience: renderer startup failure remains visible', async () => {
    const context = await browser.newContext();
    await context.addInitScript(`(() => {
      Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, value: undefined });
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
        return kind.includes('webgl') ? null : getContext.call(this, kind, ...args);
      };
    })()`);
    const page = await context.newPage();
    watchPage(page);

    try {
      await page.goto(`${origin}${base}/en/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
      const frame = await previewFrame(page);
      await page.locator('[data-run-status="error"]').waitFor();
      await frame.locator('body[data-preview-blanked]').waitFor();
      await setOutputOpen(page, true);
      await waitFor(
        () => outputEntries(page),
        entries => entries.some(entry => entry.kind === 'exception' && /webgl/i.test(entry.text)),
        'reported renderer startup exception',
      );
      assert(
        (await page.getByRole('button', { name: 'Show demo', exact: true }).count()) === 0,
        'startup failure was presented as updated',
      );
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await context.close();
    }
  });

  await check('experience: navigation dialogs contain focus and restore their opener', async () => {
    for (const width of [900, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      watchPage(page);

      try {
        await page.goto(`${origin}${base}/en/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
        const openerName = width === 900 ? 'Show example list' : 'Examples';
        const opener = page.getByRole('button', { name: openerName, exact: true });
        await opener.click();
        const dialog = page.getByRole('dialog', { name: 'Examples', exact: true });
        await dialog.waitFor();
        await waitFor(() => dialog.evaluate(node => node.contains(document.activeElement)), Boolean, 'initial dialog focus');
        await page.keyboard.press('Shift+Tab');
        assert(await dialog.evaluate(node => node.contains(document.activeElement)), 'reverse Tab escaped the navigation dialog');
        await page.keyboard.press('Tab');
        assert(await dialog.evaluate(node => node.contains(document.activeElement)), 'Tab escaped the navigation dialog');
        assert(
          await page.locator('[data-app-header]').evaluate(node => Boolean(node.closest('[inert]'))),
          'the header remains interactive behind the dialog',
        );

        for (const shortcut of ['Control+k', 'Meta+k']) {
          await dialog.getByRole('button').first().focus();
          await page.keyboard.press(shortcut);
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          assert((await page.locator('dialog[open][aria-label="Search docs"]').count()) === 0, 'global search opened behind Examples');
          assert(
            await dialog.getByRole('searchbox', { name: 'Filter examples and tools' }).evaluate(node => node === document.activeElement),
            'the modal did not retain its search shortcut',
          );
          await page.keyboard.press('Tab');
          assert(await dialog.evaluate(node => node.contains(document.activeElement)), 'search shortcut broke modal Tab ownership');
        }

        await dialog.getByRole('button').first().focus();
        await page.keyboard.press('/');
        const filter = dialog.getByRole('searchbox', { name: 'Filter examples and tools' });
        await waitFor(() => filter.evaluate(node => node === document.activeElement), Boolean, 'slash in Examples');

        await page.keyboard.press('Escape');
        await waitFor(() => opener.evaluate(node => node === document.activeElement), Boolean, 'dialog return focus');
        await page.keyboard.press('Enter');
        await waitFor(() => dialog.evaluate(node => node.contains(document.activeElement)), Boolean, 'keyboard-open dialog focus');
        await page.keyboard.press('Escape');
        assert(await opener.evaluate(node => node === document.activeElement), 'keyboard-open dialog did not restore focus');

        const previousFocus =
          width === 900
            ? page.getByRole('button', { name: 'View code', exact: true })
            : page.getByRole('tab', { name: 'Demo', exact: true });
        await previousFocus.focus();
        // A shortcut/programmatic open does not first move focus to the toggle.
        await opener.evaluate(button => (button as HTMLButtonElement).click());
        await waitFor(() => dialog.evaluate(node => node.contains(document.activeElement)), Boolean, 'programmatic-open dialog focus');
        await page.keyboard.press('Escape');
        assert(await previousFocus.evaluate(node => node === document.activeElement), 'dialog did not restore the actual focused control');

        await page.keyboard.press('Control+k');

        if (width === 390) {
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          assert((await page.locator('dialog[open][aria-label="Search docs"]').count()) === 0, 'hidden desktop search captured the phone');
          await page.getByRole('button', { name: 'Open search', exact: true }).click();
        }

        const globalSearch = page.getByRole('dialog', { name: width === 900 ? 'Search docs' : 'Search', exact: true });
        await globalSearch.waitFor();
        assert(
          await globalSearch.evaluate(node => !node.closest('[inert], [aria-hidden="true"]')),
          'global search remained inside a hidden background',
        );

        if (width === 900) {
          await globalSearch.getByRole('combobox', { name: 'Search docs' }).fill('Application');
          await globalSearch.getByRole('link').first().focus();
          await page.keyboard.press('/');
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          assert((await page.locator('#playground-navigation[aria-modal="true"]').count()) === 0, 'Examples opened behind docs search');
        }

        await page.keyboard.press('Escape');
        await globalSearch.waitFor({ state: 'hidden' });

        if (width === 390) {
          const menuOpener = page.getByRole('button', { name: 'Open menu' });
          await menuOpener.click();
          const menu = page.getByRole('dialog', { name: 'Menu', exact: true });
          await waitFor(() => menu.evaluate(node => node.contains(document.activeElement)), Boolean, 'header menu focus');
          await page.keyboard.press('/');
          await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          assert(
            await page
              .getByRole('dialog', { name: 'Menu', exact: true, includeHidden: true })
              .evaluate(node => !node.closest('[inert]') && node.contains(document.activeElement)),
            'the Examples shortcut disabled the open header menu',
          );
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'hidden' });
          assert(await menuOpener.evaluate(node => node === document.activeElement), 'header menu did not restore focus');
        }
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await context.close();
      }
    }
  });

  await check('experience: responsive previews use phone height and preserve fixed worlds across resizing', async () => {
    // Headless Chromium hides scrollbars by default. A classic scrollbar takes
    // layout width, as it does for desktop visitors on Windows and Linux.
    const scrollbarBrowser =
      options.browser === 'chromium'
        ? await chromium.launch({
            channel: 'chromium',
            headless: !options.headed,
            ignoreDefaultArgs: ['--hide-scrollbars'],
            args: ['--enable-webgl', '--ignore-gpu-blocklist'],
          })
        : null;
    const { page } = await openPlayground(scrollbarBrowser ?? browser, origin, base, 'getting-started/hello-world', {
      width: 1366,
      height: 768,
    });

    try {
      await page.getByRole('button', { name: 'View code', exact: true }).click();
      await runSource(page, sizingSource('ResponsiveCanvasSizing'));
      await page.locator('[data-run-status="updated"]').waitFor();
      await page.getByRole('button', { name: 'Show demo', exact: true }).click();
      await waitFor(
        () => page.locator('iframe[title^="Live demo:"]').evaluate(node => node === document.activeElement),
        Boolean,
        'desktop Show demo focus',
      );
      const responsive = await previewFrame(page);
      const instance = await responsive.locator('body').getAttribute('data-sizing-instance');
      const generation = responsive.url();
      const layout = () =>
        page.locator('iframe[title^="Live demo:"]').evaluate(iframe => {
          const frame = iframe as HTMLIFrameElement;
          const canvas = frame.contentDocument?.querySelector('canvas');
          const box = frame.getBoundingClientRect();

          return {
            availableWidth: frame.closest('[data-preview-surface]')!.clientWidth,
            frameWidth: frame.contentWindow?.innerWidth,
            frameHeight: frame.contentWindow?.innerHeight,
            canvasHeight: canvas?.clientHeight ?? 0,
            visibleWidth: box.width,
            visibleHeight: box.height,
          };
        });

      // A settled preview keeps one geometry; a host that keeps changing the
      // width it measures alternates between layouts instead.
      const assertSettled = async (what: string): Promise<void> => {
        const first = JSON.stringify(await layout());

        for (let sample = 0; sample < 5; sample++) {
          await page.waitForTimeout(100);
          const next = JSON.stringify(await layout());
          assert(next === first, `${what} kept resizing: ${first} became ${next}`);
        }
      };

      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 740 });
        await waitFor(
          layout,
          size =>
            size.frameWidth === size.availableWidth &&
            Math.abs(size.visibleWidth - size.availableWidth) <= 1 &&
            Math.abs(size.canvasHeight - 440) <= 1 &&
            Math.abs(size.visibleHeight - 440) <= 2,
          `responsive preview at ${width}px viewport width`,
        );
        await assertSettled(`responsive preview at ${width}px`);
        assert(responsive.url() === generation, 'resizing restarted the responsive preview');
        assert((await responsive.locator('body').getAttribute('data-sizing-instance')) === instance, 'resizing replaced the running app');
      }

      await page.setViewportSize({ width: 1366, height: 768 });
      await responsive.waitForFunction(() => window.innerWidth === 1280 && window.innerHeight === 720);
      assert(
        (await responsive.locator('body').getAttribute('data-sizing-instance')) === instance,
        'desktop return replaced the running app',
      );
      await runSource(page, sizingSource('FixedResolutionCanvasSizing'));
      await page.locator('[data-run-status="updated"]').waitFor();
      const fixed = await previewFrame(page);

      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 740 });
        await fixed.waitForFunction(() => Math.abs(window.innerWidth / window.innerHeight - 16 / 9) < 0.02);
        // The host matches the fitted canvas: no hidden letterbox inside the iframe.
        await waitFor(
          layout,
          size =>
            Math.abs(size.visibleWidth - size.availableWidth) <= 1 &&
            Math.abs(size.visibleHeight - size.availableWidth * (9 / 16)) <= 2 &&
            Math.abs(size.canvasHeight - (size.frameHeight ?? 0)) <= 1,
          `fixed preview fills the available width at its original aspect ratio at ${width}px`,
        );
        await assertSettled(`fixed preview at ${width}px`);
      }
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
      await scrollbarBrowser?.close();
    }
  });

  for (const deviceScaleFactor of [1, 2]) {
    await check(`experience: phone previews keep CSS sizing after hidden Run at DPR${deviceScaleFactor}`, async () => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        deviceScaleFactor,
      });
      const page = await context.newPage();
      watchPage(page);

      try {
        await page.goto(`${origin}${base}/en/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('tab', { name: 'Code', exact: true }).click();
        await page.waitForFunction('window.monaco?.editor.getEditors()[0]?.getValue().includes("startExample")');

        for (const policy of ['ResponsiveCanvasSizing', 'FixedResolutionCanvasSizing'] as const) {
          await page.getByRole('tab', { name: 'Code', exact: true }).click();
          const previousGeneration = (await previewFrame(page)).url();
          await page.evaluate(`window.monaco.editor.getEditors()[0].getModel().setValue(${JSON.stringify(sizingSource(policy))})`);
          await page.getByRole('button', { name: 'Run', exact: true }).click();
          await page.locator('[data-run-status="updated"]').waitFor();
          const frame = await previewFrame(page);
          const generation = frame.url();
          assert(generation !== previousGeneration, 'hidden Run did not execute a new generation');
          const instance = await frame.locator('body').getAttribute('data-sizing-instance');
          await page.getByRole('button', { name: 'Show demo', exact: true }).click();
          await frame.locator('canvas').waitFor({ state: 'visible' });
          await frame.waitForFunction(responsive => {
            const canvas = document.querySelector('canvas');

            return (
              canvas !== null &&
              window.innerWidth <= 390 &&
              window.innerWidth >= 388 &&
              (responsive
                ? Math.abs(window.innerHeight - 440) <= 1 &&
                  Math.abs(canvas.height - 440 * window.devicePixelRatio) <= 2 &&
                  Math.abs(canvas.width - window.innerWidth * window.devicePixelRatio) <= 2
                : Math.abs(window.innerWidth / window.innerHeight - 16 / 9) < 0.02)
            );
          }, policy === 'ResponsiveCanvasSizing');
          const previewBox = await page.locator('iframe[title^="Live demo:"]').boundingBox();
          const expectedHeight = policy === 'ResponsiveCanvasSizing' ? 440 : 390 * (9 / 16);
          assert(
            previewBox !== null && Math.abs(previewBox.height - expectedHeight) <= 2,
            `hidden Run lost ${policy} geometry at DPR${deviceScaleFactor}`,
          );
          assert(frame.url() === generation, 'showing a hidden Run restarted the preview');
          assert((await frame.locator('body').getAttribute('data-sizing-instance')) === instance, 'showing a hidden Run replaced the app');
          assert((await page.locator('[data-run-status]').getAttribute('data-run-status')) === 'updated', 'showing a hidden Run failed');
        }
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await context.close();
      }
    });
  }

  await check('experience: mobile actions and complete instructions fit the initial viewport', async () => {
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 320, height: 740 },
    ]) {
      const context = await browser.newContext({ viewport, hasTouch: true, deviceScaleFactor: 2 });
      const page = await context.newPage();
      watchPage(page);

      try {
        await page.goto(`${origin}${base}/de/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: 'Examples', exact: true }).waitFor();

        for (const action of [
          page.getByRole('tab', { name: 'Demo', exact: true }),
          page.getByRole('tab', { name: 'Code', exact: true }),
          page.getByRole('button', { name: 'Examples', exact: true }),
        ]) {
          const bounds = await action.boundingBox();
          assert(
            bounds !== null && bounds.y >= 0 && bounds.y + bounds.height <= viewport.height,
            'primary action is below the initial viewport',
          );
        }

        const description = page.locator('[data-header-row="context"] > p');
        assert(
          await description.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight),
          'instructions are clipped',
        );
        assert(
          !(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)),
          'the mobile document overflows horizontally',
        );
        await page.getByRole('button', { name: 'Examples', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Examples', exact: true });
        await dialog.waitFor();
        assert((await dialog.getByRole('link', { name: 'All examples', exact: true }).count()) === 0, 'the catalog link is still present');
        assert(
          (await dialog.getByRole('link', { name: /^Asset Browser/ }).getAttribute('href'))?.includes('/de/'),
          'Asset Browser lost the DE locale',
        );
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await context.close();
      }
    }
  });

  await check('experience: mobile Code context preserves editing space and view state', async () => {
    for (const fixture of [
      { width: 320, height: 740, locale: 'en', theme: 'light', dpr: 1 },
      { width: 390, height: 844, locale: 'de', theme: 'dark', dpr: 2 },
    ]) {
      const viewport = { width: fixture.width, height: fixture.height };
      const context = await browser.newContext({ viewport, hasTouch: true, deviceScaleFactor: fixture.dpr });
      await context.addInitScript(`localStorage.setItem('exo-theme', ${JSON.stringify(fixture.theme)});`);
      const page = await context.newPage();
      watchPage(page);
      await page.route('https://registry.npmjs.org/**', route => route.fulfill({ status: 500, body: 'Controlled registry failure' }));

      try {
        await page.goto(`${origin}${base}/${fixture.locale}/playground/?example=physics/sprite-follows-body`, {
          waitUntil: 'domcontentloaded',
        });
        const frame = await previewFrame(page);
        await frame.locator('canvas').waitFor({ state: 'visible' });
        const generation = frame.url();
        await frame.evaluate('window.__contextCanvas = document.querySelector("canvas");');
        const disclosure = page.locator('[data-example-context]');
        const summary = disclosure.locator('summary');
        const description = disclosure.locator('[data-header-row="context"] > p');
        const demo = page.getByRole('tab', { name: 'Demo', exact: true });
        const code = page.getByRole('tab', { name: 'Code', exact: true });
        assert(await description.isVisible(), 'Demo hides its complete instructions');
        assert(!(await summary.isVisible()), 'Demo adds an unnecessary context disclosure');
        await code.click();
        await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('startExample')");
        await page.evaluate(() => document.fonts.ready);
        assert((await disclosure.getAttribute('open')) === null, 'mobile Code context does not start collapsed');
        assert(!(await description.isVisible()), 'collapsed context still consumes editor space');
        const visibleCodeHeight = await page.evaluate(() => {
          const host = document.querySelector('[data-editor-host]')!.getBoundingClientRect();
          const actions = document.querySelector('[aria-label="Playground actions"]')!.getBoundingClientRect();

          return Math.min(innerHeight, actions.top, host.bottom) - Math.max(host.top, 0);
        });
        assert(visibleCodeHeight >= 120, `${fixture.width}px Code exposes only ${visibleCodeHeight}px of source`);

        for (const action of [demo, code, summary, page.getByRole('button', { name: 'Run', exact: true })]) {
          const bounds = await action.boundingBox();
          assert(bounds && bounds.y >= 0 && bounds.y + bounds.height <= fixture.height, 'Code action is outside the initial viewport');
        }

        await openProjectFile(page, 'shared/runtime.ts');
        await page.waitForFunction("window.monaco.editor.getEditors()[0].getModel().uri.path.endsWith('/shared/runtime.ts')");
        await page.locator('.monaco-editor [role="textbox"]').focus();
        await page.keyboard.press(endOfDocumentKey);
        await page.keyboard.type('\n// preserved while reading example context');
        const snapshot = () =>
          page.evaluate<string>(`JSON.stringify((() => {
          const editor = window.monaco.editor.getEditors()[0];
          return {uri:editor.getModel().uri.toString(), source:editor.getValue(), cursor:editor.getPosition()};
        })())`);
        const before = await snapshot();
        await page.evaluate('window.__contextModel = window.monaco.editor.getEditors()[0].getModel();');
        await summary.focus();
        await page.keyboard.press('Enter');
        assert((await disclosure.getAttribute('open')) !== null && (await description.isVisible()), 'keyboard did not reveal full context');
        assert(await summary.evaluate(node => node === document.activeElement), 'opening context moved keyboard focus');
        await page.keyboard.press('Tab');
        assert(
          await disclosure
            .getByRole('link')
            .first()
            .evaluate(node => node === document.activeElement),
          'Tab did not reach the context links',
        );
        await page.keyboard.press('Shift+Tab');
        assert(await summary.evaluate(node => node === document.activeElement), 'Shift+Tab did not return to the context summary');
        assert(
          await description.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight),
          'expanded instructions are clipped',
        );
        assert(
          (await disclosure.getByRole('link', { name: /^Next experiment/ }).count()) === 1,
          'the next experiment is not discoverable in context',
        );

        for (const link of await disclosure.getByRole('navigation', { name: 'Learn about this example' }).getByRole('link').all()) {
          assert((await link.getAttribute('href'))?.includes(`/${fixture.locale}/`), 'context learning link lost its locale');
        }

        await demo.click();
        assert(await description.isVisible(), 'switching to Demo hides instructions');
        await code.click();
        assert((await disclosure.getAttribute('open')) !== null, 'view switching forgot the open context preference');
        await page.setViewportSize({ width: 900, height: fixture.height });
        await summary.waitFor({ state: 'hidden' });
        assert(await description.isVisible(), 'tablet context is not visible');
        await page.setViewportSize(viewport);
        await summary.waitFor({ state: 'visible' });
        assert((await disclosure.getAttribute('open')) !== null, 'resizing forgot the open context preference');
        await summary.focus();
        await page.keyboard.press('Space');
        assert((await disclosure.getAttribute('open')) === null, 'Space did not close context');
        assert(await summary.evaluate(node => node === document.activeElement), 'closing context moved keyboard focus');
        await demo.click();
        await code.click();
        assert((await disclosure.getAttribute('open')) === null, 'view switching forgot the closed context preference');
        assert((await snapshot()) === before, 'context changed the active file, draft or cursor');
        assert(
          await page.evaluate('window.__contextModel === window.monaco.editor.getEditors()[0].getModel()'),
          'context replaced the model',
        );
        assert(
          frame.url() === generation && (await frame.evaluate('window.__contextCanvas === document.querySelector("canvas")')),
          'context restarted the preview',
        );
        assert((await page.getByRole('button', { name: 'Run', exact: true }).count()) === 1, 'context duplicated Run');
        assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)), 'context overflows the viewport');
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await context.close();
      }
    }
  });

  await check('experience: source failure feedback clears after source recovery', async () => {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
      await context.addInitScript(`localStorage.setItem('exo-theme', ${JSON.stringify(theme)});`);
      const page = await context.newPage();
      watchPage(page);
      let failSource = true;
      await page.route(/\/examples\/getting-started\/hello-world\.(?:ts|js)(?:\?.*)?$/, route =>
        failSource ? route.abort('failed') : route.continue(),
      );

      try {
        await page.goto(`${origin}${base}/en/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('heading', { name: 'Project unavailable', exact: true }).waitFor();
        assert((await page.locator('iframe').count()) === 0, 'A failed source load cannot leave an active preview');
        failSource = false;
        await page.getByRole('button', { name: 'Retry', exact: true }).click();
        await (await previewFrame(page)).locator('canvas').waitFor({ state: 'visible' });
        await page.getByRole('heading', { name: 'First Animated Sprite', exact: true }).waitFor();
        await page.locator('[data-run-status="updated"]').waitFor();
        assert(
          (await page.getByRole('heading', { name: 'Project unavailable', exact: true }).count()) === 0,
          'Source recovery clears the failure surface',
        );
        assert(
          !(await page.locator('[data-run-status]').textContent())?.includes('could not be loaded'),
          'Source recovery clears its failure message',
        );
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await context.close();
      }
    }
  });

  await check('header stays stable and navigation remains compact', async () => {
    for (const width of [1440, 1024, 390, 320]) {
      const { page } = await openPlayground(browser, origin, base, 'filters/bloom-filter', { width, height: 1000 });

      try {
        await page.getByRole('button', { name: 'Run', exact: true }).waitFor();
        const header = page.locator('[data-example-header]');
        assert(
          await header.locator('[data-header-row="context"] > p').isVisible(),
          'Example instructions must remain visible on narrow screens',
        );
        assert((await header.getByText('Info', { exact: true }).count()) === 0, 'duplicate information panel remains');
        const viewOptions = header.locator('details:not([data-example-context])');
        await viewOptions.locator('summary').click();
        assert((await viewOptions.getAttribute('open')) !== null, 'view options are inaccessible');
        await viewOptions.locator('summary').press('Escape');
        assert((await viewOptions.getAttribute('open')) === null, 'Escape did not close view options');

        if (width >= 1120) {
          await page.evaluate(() => document.fonts.ready);
          const initialHeaderHeight = (await header.boundingBox())!.height;

          for (const title of ['First Animated Sprite', 'Room Loading and Asset Ownership', 'Bloom Threshold']) {
            await page
              .locator('#playground-navigation')
              .getByRole('link', { name: new RegExp(`^${title}`) })
              .click();
            await waitFor(
              () => page.getByRole('textbox', { name: 'Project name', exact: true }).inputValue(),
              value => value === title,
              'selected example title',
            );
            assert(
              await header
                .locator('[data-header-row="context"] > p')
                .evaluate(node => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth),
              'the selected example instruction is clipped',
            );
            assert(
              Math.abs((await header.boundingBox())!.height - initialHeaderHeight) <= 1,
              'example selection changed the desktop header height',
            );
          }

          await page.getByRole('button', { name: 'Hide example list', exact: true }).click();
          await page.getByRole('button', { name: 'Show example list', exact: true }).click();
          await waitFor(
            () => page.getByRole('button', { name: 'Hide example list', exact: true }).evaluate(node => node === document.activeElement),
            focused => focused,
            'navigation keyboard focus',
          );

          let releasePreview!: () => void;
          let previewRequested = false;
          const resumePreview = new Promise<void>(resolve => {
            releasePreview = resolve;
          });
          await page.route(
            '**/preview.html?*',
            async route => {
              previewRequested = true;
              await resumePreview;
              await route.continue();
            },
            { times: 1 },
          );
          await page.getByRole('button', { name: 'Run', exact: true }).click();
          await waitFor(
            async () => previewRequested,
            requested => requested,
            'pending preview load',
          );
          await page.getByRole('button', { name: 'Hide example list', exact: true }).click();
          await page.getByRole('button', { name: 'Show example list', exact: true }).click();
          await waitFor(
            () => page.getByRole('button', { name: 'Hide example list', exact: true }).evaluate(node => node === document.activeElement),
            focused => focused,
            'navigation keyboard focus before preview load',
          );
          releasePreview();
          await page.waitForFunction("document.querySelector('iframe')?.contentDocument?.body?.tabIndex === -1");
          assert(
            await page.getByRole('button', { name: 'Hide example list', exact: true }).evaluate(node => node === document.activeElement),
            'a late preview load stole navigation focus',
          );
        } else if (width <= 760) {
          assert((await page.getByRole('button', { name: 'Examples', exact: true }).count()) === 1, 'multiple mobile navigation entrances');
          assert(
            (await page.getByRole('button', { name: 'Examples', exact: true }).boundingBox())!.height <= 50,
            'navigation styles stretched the mobile actions',
          );
          await page.getByRole('tab', { name: 'Code', exact: true }).click();
          await page.getByRole('button', { name: 'Copy', exact: true }).waitFor();
        }

        assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)), 'header overflows the viewport');
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await page.context().close();
      }
    }
  });
};

const nativeControlChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('native panel status changes preserve control positions', async () => {
    const { page } = await openPlayground(browser, origin, base, 'tilemap/worker-streamed-terrain', { width: 1600, height: 1200 });

    try {
      const source = await readFile(resolve(repoRoot, 'examples/tilemap/worker-streamed-terrain.ts'), 'utf8');
      await runSource(
        page,
        `${source.replace('this.hudTimer += delta;', 'this.hudTimer += 0;')}\n(globalThis as any).__acceptanceApp = app;`,
      );
      const frame = await previewFrame(page);
      await frame.waitForFunction('globalThis.__acceptanceApp?.scenes.currentScene?.state === "active"');

      const position = async (text: string): Promise<number> => {
        await frame.evaluate(`(() => {
          const app = globalThis.__acceptanceApp;
          app.scenes.currentScene.panel.status(${JSON.stringify(text)});
          app.scenes.currentScene.panel.fit(app, app.canvas);
        })()`);
        await frame.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');

        return frame.evaluate(`(() => {
          let control;
          const visit = node => { if(node.constructor.name === 'DemoDropdown') control = node; for(const child of node.children ?? []) visit(child); };
          visit(globalThis.__acceptanceApp.scenes.currentScene._peekUI());
          return control.getBounds().y;
        })()`);
      };

      const top = await position('');

      for (const text of ['Ready', 'A changing status with variable length. '.repeat(12), '']) {
        const actual = await position(text);
        assert(Math.abs(actual - top) < 0.001, `status moved the control from ${top} to ${actual}`);
      }
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('canvas focus preserves pointer geometry in a scrolled host', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      const source = await readFile(resolve(repoRoot, 'examples/getting-started/hello-world.ts'), 'utf8');
      await runSource(page, `${source}\n(globalThis as any).__acceptanceApp = app;`);
      const frame = await previewFrame(page);
      await frame.waitForFunction('globalThis.__acceptanceApp?.state === "running"');
      const focus = (await frame.evaluate(`(() => {
        const canvas = document.createElement('canvas');
        canvas.tabIndex = 0;
        Object.assign(canvas.style, { display: 'block', marginTop: '600px', height: '1400px' });
        document.body.append(canvas);
        const platform = new globalThis.__acceptanceApp.platform.constructor(canvas);
        try {
          window.scrollTo(0, 0);
          const before = canvas.getBoundingClientRect().top;
          platform.focusSurface();
          return { before, after: canvas.getBoundingClientRect().top, focused: document.activeElement === canvas };
        } finally {
          platform.destroy();
          canvas.remove();
        }
      })()`)) as { before: number; after: number; focused: boolean };
      assert(focus.focused && focus.before === focus.after, `canvas focus changed pointer geometry: ${JSON.stringify(focus)}`);
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('native control gestures run only their own action', async () => {
    for (const [path, kind] of [
      ['sprites-textures/blendmodes', 'choice'],
      ['particles/cursor-attractor-particles', 'choice'],
      ['scene-graph/nested-transforms', 'pause'],
      ['sprites-textures/video-drawable', 'video'],
      ['render-targets/render-to-texture', 'capture'],
    ]) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      watchPage(page);

      try {
        await page.route('**/examples/shared/runtime.ts*', async route => {
          const response = await route.fetch();
          const source = await response.text();
          const hook = 'scene.track({ destroy: dispose });';
          assert(source.includes(hook), 'native controls probe could not attach');
          await route.fulfill({
            response,
            body: source.replace(hook, `${hook} window.__controlProbe={scene,panel:handle,controls:options.controls};`),
          });
        });
        await page.goto(`${origin}${base}/en/playground/?version=current&example=${path}`);
        await page.waitForFunction("document.querySelector('iframe')?.contentWindow?.__controlProbe?.scene.state === 'active'");
        const frame = await previewFrame(page);
        const hit = await frame.evaluate<{ key?: string; expected: string | number | boolean; x: number; y: number }>(`(() => {
          const {scene:s,panel,controls}=window.__controlProbe;
          const kind=${JSON.stringify(kind)};
          let node,expected,key;
          if(kind==='choice') {
            [key]=Object.entries(controls).find(([,spec])=>spec.kind==='choice');
            const spec=controls[key], value=panel.values[key];
            let label;
            const visit=n=>{if(n.constructor.name==='Label'&&n.text===spec.label)label=n;for(const c of n.children??[])visit(c);};
            visit(panel.element);
            node=label.parent.children.find(n=>n.constructor.name==='DemoDropdown');
            expected=value;
            if(!node.visible) {
              node=label.parent.children.find(n=>n.constructor.name==='Button'&&n.label==='>');
              expected=spec.options[(spec.options.indexOf(value)+1)%spec.options.length];
            }
          } else {
            node=panel.actions[kind==='video'?'Play / Pause':'Pause / Resume'];
            const value=kind==='video'?panel.values.paused:kind==='capture'?s.captureCount:s.playing;
            expected=kind==='capture'?value:!value;
          }
          const b=node.getBounds();
          return {key,expected,x:(b.x+b.width/2)/s.app.width,y:(b.y+b.height/2)/s.app.height};
        })()`);
        const canvas = (await frame.locator('canvas').boundingBox())!;
        await page.mouse.click(canvas.x + hit.x * canvas.width, canvas.y + hit.y * canvas.height);
        await frame.evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const actual = await frame.evaluate(`(() => {
          const {scene:s,panel}=window.__controlProbe;
          const kind=${JSON.stringify(kind)},key=${JSON.stringify(hit.key ?? '')};
          return kind==='choice'?panel.values[key]:kind==='video'?panel.values.paused:kind==='capture'?s.captureCount:s.playing;
        })()`);
        assert(actual === hit.expected, `${path}: expected ${JSON.stringify(hit.expected)}, got ${JSON.stringify(actual)}`);
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await page.close();
      }
    }
  });
};

const fileTabChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('file tabs preserve edits and run the entry while a helper is open', async () => {
    const session = await openPlayground(browser, origin, base, 'getting-started/hello-world');
    const { page } = session;
    let diagnostics: ReturnType<typeof playgroundDiagnostics> | undefined;
    page.on('dialog', dialog => void dialog.accept());

    try {
      diagnostics = watchPage(page);
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await diagnostics.observeEditor();
      const tabs = page.getByRole('tablist', { name: 'Project files' });
      const entry = tabs.getByRole('tab', { name: /hello-world\.ts.*Entry/ });
      await page.locator('.monaco-editor').scrollIntoViewIfNeeded();
      await page.locator('.monaco-editor .overflow-guard').click({ position: { x: 350, y: 110 } });
      await page.keyboard.press(endOfDocumentKey);
      await page.keyboard.type('\n(window as any).__fileTabRun = "entry";');
      diagnostics.mark('entry-edited');
      const before = await page.evaluate<{ source: string; position: unknown; scroll: number; uri: string }>(`(() => {
        const e=window.monaco.editor.getEditors()[0];
        e.setPosition({lineNumber:25,column:4});e.setScrollTop(180);
        return {source:e.getValue(),position:e.getPosition(),scroll:e.getScrollTop(),uri:e.getModel().uri.toString()};
      })()`);
      assert(before.source.includes('__fileTabRun'), 'The entry accepts keyboard edits');
      await openProjectFile(page, 'shared/runtime.ts');
      await page.waitForFunction("window.monaco.editor.getEditors()[0].getModel().uri.path.endsWith('/shared/runtime.ts')");
      assert(
        !(await page.evaluate('window.monaco.editor.getEditors()[0].getOption(window.monaco.editor.EditorOption.readOnly)')),
        'Shared helper source is editable',
      );
      await page.getByRole('button', { name: 'Copy', exact: true }).click();
      assert(
        await page.evaluate(
          "navigator.clipboard.readText().then(text=>text.replaceAll('\\r\\n','\\n')===window.monaco.editor.getEditors()[0].getValue())",
        ),
        'Copy uses the visible helper',
      );
      await page.locator('.monaco-editor .overflow-guard').click({ position: { x: 350, y: 110 } });
      await page.keyboard.press(endOfDocumentKey);
      await page.keyboard.type('\n(window as any).__helperRun = "edited";');
      diagnostics.mark('helper-edited');
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.waitForFunction(
        "document.querySelector('iframe')?.contentWindow?.__fileTabRun === 'entry' && document.querySelector('iframe')?.contentWindow?.__helperRun === 'edited'",
      );
      await page.locator('[data-example-header] details:not([data-example-context]) > summary').click();
      const popupPromise = page.context().waitForEvent('page');
      await page.getByRole('button', { name: 'Open demo in new tab', exact: true }).click();
      const standalone = await popupPromise;
      await standalone.waitForFunction("window.__fileTabRun === 'entry' && window.__helperRun === 'edited'");
      assert(await standalone.evaluate(() => window.opener === null), 'Edited helpers preserve detached-tab isolation');
      await standalone.close();
      await entry.click();
      const after = await page.evaluate<{ source: string; position: unknown; scroll: number }>(`(() => {
        const e=window.monaco.editor.getEditors()[0];return {source:e.getValue(),position:e.getPosition(),scroll:e.getScrollTop()};
      })()`);
      assert(
        after.source === before.source &&
          JSON.stringify(after.position) === JSON.stringify(before.position) &&
          after.scroll === before.scroll,
        'Entry content and view survive the tab switch',
      );
      await page.locator('.monaco-editor .overflow-guard').click({ position: { x: 350, y: 110 } });
      await page.keyboard.press(endOfDocumentKey);
      await page.keyboard.type('\n(window as any).__fileTabRun = "changed";');
      diagnostics.mark('entry-changed');
      await page.getByRole('button', { name: 'JavaScript', exact: true }).click();
      await page.waitForFunction("window.monaco.editor.getEditors()[0].getModel().uri.query === 'compiled-output'");
      diagnostics.mark('compiled-selected');
      assert(await page.getByRole('button', { name: 'Run', exact: true }).isEnabled(), 'Run stays available on compiled output');
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.waitForFunction("document.querySelector('iframe')?.contentWindow?.__fileTabRun === 'changed'");
      diagnostics.mark('changed-preview-running');
      assert(
        (await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()')).includes('"changed"'),
        'Compiled output refreshes from the entry',
      );
      await entry.click();
      assert(
        (await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()')).includes('"changed"'),
        'Opening compiled output preserves unrun edits',
      );
      await openProjectFile(page, 'shared/runtime.ts');
      await resetProjectFile(page);
      assert(
        !(await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()')).includes('__helperRun'),
        'Reset restores helper source',
      );
      await entry.click();
      assert(
        (await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()')).includes('__fileTabRun'),
        'Resetting the helper preserves the edited entry',
      );
      await resetProjectFile(page);
      assert(
        !(await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()')).includes('__fileTabRun'),
        'Resetting the entry restores its original source',
      );
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.waitForFunction(
        "document.querySelector('iframe')?.contentDocument?.querySelector('canvas') && !('__helperRun' in document.querySelector('iframe').contentWindow)",
      );
      await page
        .locator('#playground-navigation')
        .getByRole('link', { name: /^Bloom Threshold/ })
        .click();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel()?.uri.path.includes('bloom-filter')");
      assert(
        await page.evaluate(
          `window.monaco.editor.getEditors().length===1 && !window.monaco.editor.getModels().some(model=>model.uri.toString()===${JSON.stringify(before.uri)})`,
        ),
        'Old example models are disposed',
      );
      assert(session.pageErrors.length === 0, session.pageErrors.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });
  await check('file tabs keep helper diagnostics on their originating file', async () => {
    const { page, pageErrors } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      await page.evaluate(`(() => {
        const helper=window.monaco.editor.getModels().find(model=>model.uri.path.endsWith('/shared/runtime.ts'));
        helper.setValue(helper.getValue()+"\\nexport const broken: number = 'bad';");
      })()`);
      await page.getByRole('tab', { name: /^Problems/ }).click();
      await page
        .getByRole('region', { name: 'Developer tools', exact: true })
        .getByRole('button')
        .filter({ hasText: 'shared/runtime.ts:' })
        .first()
        .click({ timeout: 45000 });
      await page.waitForFunction("window.monaco.editor.getEditors()[0].getModel().uri.path.endsWith('/shared/runtime.ts')");
      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('used assets open the standalone tool without losing editor changes', async () => {
    const { page, pageErrors } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      await page.getByRole('tab', { name: /^Assets/ }).click();
      await page.locator('[data-used-assets] summary').click({ timeout: 45000 });
      const source = await page.evaluate<string>(`(() => {
        const model=window.monaco.editor.getEditors()[0].getModel();
        model.setValue(model.getValue()+'\\n// unsaved asset navigation check\\n');return model.getValue();
      })()`);
      await page.locator('[data-used-assets] button').first().click();
      await page.getByRole('region', { name: 'Asset preview' }).waitFor();
      const link = page.locator('[data-used-assets] a[href*="/tools/asset-browser/"]').first();
      const href = (await link.getAttribute('href'))!;
      const [tool] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
      await tool.waitForLoadState('domcontentloaded');
      await tool.waitForFunction(
        `Boolean(document.querySelector('[data-tool-frame]')?.contentDocument?.querySelector('aside[aria-label="Selected asset"] h2')?.textContent)`,
      );
      assert((await tool.locator('.monaco-editor').count()) === 0, 'The tool has no permanent code pane');
      assert(
        tool.url().includes('/tools/asset-browser/') && tool.url().includes(new URL(href).search),
        'The selected asset deep link is preserved',
      );
      assert((await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()')) === source, 'Unrun entry changes survive');
      await tool.close();
      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('native canvas dropdown arrows do not scroll the Playground', async () => {
    const { page, pageErrors } = await openPlayground(browser, origin, base, 'ui/settings-menu');

    try {
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('class SettingsMenuScene')");
      const source = await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()');
      assert(source.includes('override init(): void {'), 'The settings scene init is available');
      await runSource(page, source.replace('override init(): void {', 'override init(): void { (window as any).__scrollScene = this;'));
      const frame = await previewFrame(page);
      await frame.waitForFunction('Boolean(globalThis.__scrollScene?.theme?.visible)');
      await page.evaluate("document.body.style.minHeight='1600px'");
      const hit = await frame.evaluate<{ x: number; y: number }>(`(() => {
        const s=globalThis.__scrollScene,b=s.theme.getBounds();
        return {x:(b.x+b.width/2)/s.app.width,y:(b.y+b.height/2)/s.app.height};
      })()`);
      const canvas = (await frame.locator('canvas').boundingBox())!;
      await page.mouse.click(canvas.x + canvas.width * hit.x, canvas.y + canvas.height * hit.y);
      await frame.waitForFunction('globalThis.__scrollScene.theme.isOpen');
      const selected = await frame.evaluate<number>('globalThis.__scrollScene.theme.highlightedIndex');
      const before = await page.evaluate<number>('scrollY');
      await frame.evaluate(
        "window.addEventListener('keydown',event=>{if(event.key==='ArrowDown')setTimeout(()=>globalThis.__arrowPrevented=event.defaultPrevented,0)},{once:true})",
      );
      await page.keyboard.press('ArrowDown', { delay: 35 });
      await frame.waitForFunction(`globalThis.__scrollScene.theme.highlightedIndex === ${selected + 1} && globalThis.__arrowPrevented`);
      await page.waitForTimeout(250);
      assert((await page.evaluate<number>('scrollY')) === before, 'Canvas arrows must not scroll the parent document');
      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });
};

const typeEditorText = async (page: Page, text: string): Promise<void> => {
  await page.locator('.monaco-editor .overflow-guard').scrollIntoViewIfNeeded();
  await page.locator('.monaco-editor .overflow-guard').click({ position: { x: 350, y: 110 } });
  await page.keyboard.press(endOfDocumentKey);
  await page.keyboard.type(text);
};

const captureReliability = async (page: Page, name: string): Promise<void> => {
  if (options.shots) {
    await mkdir(options.shots, { recursive: true });
    await page.screenshot({ path: join(options.shots, `reliability-${name}.png`) });
  }
};

const reliabilityChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('reliability: real slash, paths and regex stay in entry and helper editors', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world');
    watchPage(page);

    try {
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      const text = '\n// slash /assets/ship.png /a+/g';
      await typeEditorText(page, text);
      assert(
        await page.evaluate(`window.monaco.editor.getEditors()[0].getValue().includes(${JSON.stringify(text.trim())})`),
        'Slash text stays in the entry model',
      );
      assert(await page.evaluate('window.monaco.editor.getEditors()[0].hasTextFocus()'), 'Entry keeps Monaco text focus');
      await captureReliability(page, 'typed-entry');
      await openProjectFile(page, 'shared/runtime.ts');
      await page.waitForFunction("window.monaco.editor.getEditors()[0].getModel().uri.path.endsWith('/shared/runtime.ts')");
      await typeEditorText(page, text);
      assert(
        await page.evaluate(`window.monaco.editor.getEditors()[0].getValue().includes(${JSON.stringify(text.trim())})`),
        'Slash text stays in the helper model',
      );

      for (const width of [900, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.getByRole('button', { name: 'Run', exact: true }).focus();
        await page.keyboard.press('/');
        const search = page.getByRole('searchbox', { name: 'Filter examples and tools' });
        await search.waitFor({ state: 'visible' });
        await waitFor(
          () => search.evaluate(node => document.activeElement === node),
          focused => focused,
          `visible ${width}px shortcut search focus`,
        );
        await page.keyboard.type('/typed/path');
        assert((await search.inputValue()) === '/typed/path', 'Slash typing stays in search');
        await captureReliability(page, `search-${width}`);
        await page.keyboard.press('Escape');
      }
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('reliability: entry and helper edits survive Run, history, reload, export and per-file Reset', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world');
    page.on('dialog', dialog => void dialog.accept());
    const entryPath = 'getting-started/hello-world.ts';
    const restored =
      "window.monaco?.editor.getModels().some(model=>model.uri.path.endsWith('/getting-started/hello-world.ts') && model.getValue().includes('__draftEntry'))";

    try {
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await typeEditorText(page, '\n// draft entry\n(window as any).__draftEntry = "kept";');
      await openProjectFile(page, 'shared/runtime.ts');
      await typeEditorText(page, '\n// draft helper\n(window as any).__draftHelper = "kept";');
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.waitForFunction(
        'document.querySelector("iframe")?.contentWindow?.__draftEntry === "kept" && document.querySelector("iframe")?.contentWindow?.__draftHelper === "kept"',
      );
      await page.locator('#playground-navigation a[href="#/current/scene-graph/nested-transforms"]').click();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('nested-transforms')");
      await page.goBack();
      await page.waitForFunction(restored);
      await page.goForward();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('nested-transforms')");
      await page.goBack();
      await page.waitForFunction(restored);
      await page.reload();
      await page.waitForFunction(restored);
      await page.locator('[data-project-id] > header [data-status="saved"]').waitFor();
      assert(
        await page.evaluate("window.monaco.editor.getEditors()[0].getModel().uri.path.endsWith('/shared/runtime.ts')"),
        'Reload restores the selected helper',
      );
      await captureReliability(page, 'project-restored');
      const helper = await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()');
      assert(helper.includes('__draftHelper'), 'Reload restores the edited helper');
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export project', exact: true }).click();
      const download = await downloadPromise;
      const exported = unzipSync(new Uint8Array(await readFile((await download.path())!)));
      assert(strFromU8(exported['shared/runtime.ts']) === helper, 'Export preserves the selected edited helper');
      assert(strFromU8(exported[entryPath]).includes('__draftEntry'), 'Export preserves the unopened edited entry');
      await resetProjectFile(page);
      await page.waitForFunction("!window.monaco.editor.getEditors()[0].getValue().includes('__draftHelper')");
      assert(await page.evaluate(restored), 'Resetting one file leaves edits in other files intact');
      await openProjectFile(page, entryPath);
      await resetProjectFile(page);
      await page.waitForFunction("!window.monaco.editor.getEditors()[0].getValue().includes('__draftEntry')");
      await page.locator('[data-project-id] > header [data-status="saved"]').waitFor();
      await page.reload();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      assert(
        !(await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()')).includes('__draftEntry'),
        'The explicit entry Reset is persisted',
      );
      await previewFrame(page);
      assert((await page.locator('iframe').count()) === 1, 'Recovery retains one preview iframe');
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  for (const failure of [404, 500, 'network'] as const) {
    await check(`reliability: source ${failure} is a transport error with retry`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      watchPage(page);
      let broken = true;
      let requests = 0;
      await page.route(/\/examples\/getting-started\/hello-world\.ts(?:\?.*)?$/, async route => {
        requests++;

        if (broken) {
          if (failure === 'network') {
            await route.abort('failed');
          } else {
            await route.fulfill({ status: failure, contentType: 'text/html', body: '<h1>TRANSPORT_ERROR_BODY</h1>' });
          }
        } else {
          await route.continue();
        }
      });

      try {
        await page.goto(`${origin}${base}/en/playground/?version=current&example=getting-started/hello-world`);
        await page.getByRole('heading', { name: 'Project unavailable', exact: true }).waitFor();
        await captureReliability(page, `source-${failure}`);
        assert((await page.locator('iframe').count()) === 0, 'A transport failure is not executed');
        assert(
          !(await page.evaluate<string>('window.monaco?.editor.getEditors()[0]?.getValue() ?? ""')).includes('TRANSPORT_ERROR_BODY'),
          'An error body never reaches Monaco',
        );
        broken = false;
        await page.getByRole('button', { name: 'Retry', exact: true }).click();
        await page.waitForFunction("document.querySelector('iframe')?.contentDocument?.querySelector('canvas')");
        assert(requests === 2, `The authoritative TS source loads once per attempt, got ${requests}`);
        assert(
          (await page.getByRole('heading', { name: 'Project unavailable', exact: true }).count()) === 0,
          'Successful retry clears transport error',
        );
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await page.context().close();
      }
    });
  }

  await check('reliability: saved source survives an unavailable original example file', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      await typeEditorText(page, '\n// preserved without the original source server');
      await page.locator('[data-project-id] > header [data-status="saved"]').waitFor();
      let sourceRequests = 0;
      await page.route(/\/examples\/getting-started\/hello-world\.(?:ts|js)(?:\?.*)?$/, route => {
        sourceRequests++;

        return route.fulfill({ status: 404, contentType: 'text/html', body: '<h1>ORIGINAL_SOURCE_UNAVAILABLE</h1>' });
      });
      await page.reload();
      await page.waitForFunction(
        "window.monaco?.editor.getEditors()[0]?.getValue().includes('preserved without the original source server')",
      );
      await previewFrame(page);
      assert(sourceRequests === 0, 'The complete saved project does not refetch original source files');
      assert(
        (await page.getByRole('heading', { name: 'Project unavailable', exact: true }).count()) === 0,
        'Saved files remain editable and runnable',
      );
    } finally {
      await page.context().close();
    }
  });

  await check('reliability: current starts while the registry is stalled and its timeout can retry', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    watchPage(page);
    let broken = true;
    await page.route('**/registry.npmjs.org/**', async route => {
      if (!broken) {
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ versions: {}, 'dist-tags': {} }) });
      }
    });

    try {
      const started = Date.now();
      await page.goto(`${origin}${base}/en/playground/?version=current&example=getting-started/hello-world`);
      await page.waitForFunction("document.querySelector('iframe')?.contentDocument?.querySelector('canvas')", undefined, {
        timeout: 12000,
      });
      assert(Date.now() - started < 15000, 'Current runs before the registry timeout');
      await page.getByRole('button', { name: 'Retry release list', exact: true }).waitFor({ timeout: 20000 });
      broken = false;
      await page.getByRole('button', { name: 'Retry release list', exact: true }).click();
      await page.getByRole('button', { name: 'Retry release list', exact: true }).waitFor({ state: 'detached' });
      assert((await page.locator('iframe').count()) === 1, 'Registry recovery preserves one demo');
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  for (const { width, height, colorScheme } of [
    { width: 320, height: 740, colorScheme: 'light' },
    { width: 390, height: 844, colorScheme: 'dark' },
  ] as const) {
    await check(`reliability: compact registry recovery preserves mobile space at ${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, colorScheme });
      watchPage(page);
      let broken = true;
      await page.route('**/registry.npmjs.org/**', async route => {
        await route.fulfill({
          status: broken ? 503 : 200,
          contentType: 'application/json',
          body: JSON.stringify(broken ? { error: 'Unavailable' } : { versions: {}, 'dist-tags': {} }),
        });
      });

      try {
        await page.goto(`${origin}${base}/de/playground/?version=current&example=getting-started/hello-world`);
        const notice = page.locator('[data-release-notice]');
        const retry = page.getByRole('button', { name: 'Retry release list', exact: true });
        await retry.waitFor();
        await page.waitForFunction("document.querySelector('iframe')?.contentDocument?.querySelector('canvas')");
        await page.evaluate(() => document.fonts.ready);
        const geometry = await notice.evaluate(element => {
          const box = element.getBoundingClientRect();
          const message = element.querySelector('span')!;
          const messageBox = message.getBoundingClientRect();
          const buttonBox = element.querySelector('button')!.getBoundingClientRect();

          return {
            text: message.textContent,
            height: box.height,
            messageHeight: messageBox.height,
            lineHeight: Number.parseFloat(getComputedStyle(message).lineHeight),
            buttonWidth: buttonBox.width,
            buttonHeight: buttonBox.height,
            sameRow: messageBox.top < buttonBox.bottom && buttonBox.top < messageBox.bottom,
            fits: box.left >= 0 && box.right <= innerWidth && element.scrollWidth <= element.clientWidth,
            windowScroll: scrollY,
            mainScroll: element.parentElement!.scrollTop,
          };
        });
        assert(geometry.text?.includes('Release list unavailable'), 'Notice explains the unavailable release list');
        assert(geometry.text?.includes('Current Playground is available'), 'Notice confirms the current Playground remains usable');
        assert(geometry.height <= 60, `Recovery notice leaves room for the editor: ${JSON.stringify(geometry)}`);
        assert(geometry.messageHeight <= geometry.lineHeight * 2 + 1, 'The complete message uses at most two lines');
        assert(geometry.sameRow && geometry.fits, 'Retry shares the message row without clipping');
        assert(geometry.buttonWidth >= 44 && geometry.buttonHeight >= 44, 'Retry retains a 44px touch target');
        assert(geometry.windowScroll === 0 && geometry.mainScroll === 0, 'The fresh notice is measured without outer or inner scrolling');
        console.log('Mobile release notice:', JSON.stringify({ viewport: { width, height }, colorScheme, ...geometry }));
        await captureReliability(page, `registry-${width}-${colorScheme}`);

        const main = await notice.evaluateHandle(element => element.parentElement!);
        const frame = page.frames().find(candidate => candidate.url().includes('preview.html'))!;
        const frameUrl = frame.url();
        broken = false;
        await retry.click();
        await notice.waitFor({ state: 'detached' });
        assert(!frame.isDetached() && frame.url() === frameUrl, 'Registry recovery preserves the running preview frame');
        assert((await frame.locator('canvas').count()) === 1, 'The current demo remains mounted after registry recovery');
        assert(
          (await page.evaluate(() => scrollY === 0)) && (await main.evaluate(element => element.scrollTop === 0)),
          'Retry does not scroll the page or main content',
        );
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await page.context().close();
      }
    });
  }

  await check('reliability: missing required types retry without losing source edits', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page);
    let broken = true;
    await page.route('**/vendor/exojs-demo-assets/esm/index.d.ts', async route => {
      if (broken) {
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });

    try {
      await page.goto(`${origin}${base}/en/playground/?version=current&example=getting-started/hello-world`);
      await page.getByRole('button', { name: 'Retry editor types', exact: true }).waitFor();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await typeEditorText(page, '\n// retained through type retry');
      broken = false;
      await page.getByRole('button', { name: 'Retry editor types', exact: true }).click();
      await page.locator('[data-typings-status]').waitFor({ state: 'detached' });
      assert(
        await page.evaluate("window.monaco.editor.getEditors()[0].getValue().includes('retained through type retry')"),
        'Typing retry preserves edits',
      );
      const diagnostics = await page.evaluate<string[]>(`(async()=>{
        const model=window.monaco.editor.getEditors()[0].getModel();
        const factory=await window.monaco.languages.typescript.getTypeScriptWorker();
        const worker=await factory(model.uri);
        return (await worker.getSemanticDiagnostics(model.uri.toString())).map(item=>String(item.messageText));
      })()`);
      assert(diagnostics.length === 0, diagnostics.join('\n'));
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('reliability: storage denial keeps the newest working copy across navigation', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page);
    await page.addInitScript(() => {
      const put = IDBObjectStore.prototype.put;

      IDBObjectStore.prototype.put = function (...args): IDBRequest<IDBValidKey> {
        if (this.name === 'projects') {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }

        return Reflect.apply(put, this, args);
      };
    });

    try {
      await page.goto(`${origin}${base}/en/playground/?version=current&example=getting-started/hello-world`);
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await typeEditorText(page, '\n// memory-only working copy');
      await page.locator('[data-project-id] > header [data-status="unsaved"]').waitFor();
      await page
        .getByRole('alert')
        .filter({ hasText: 'Browser storage is full' })
        .getByRole('button', { name: 'Download recovery archive', exact: true })
        .waitFor({ state: 'visible' });
      await openExampleList(page);
      await page.locator('#playground-navigation a[href="#/current/scene-graph/nested-transforms"]').click();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('nested-transforms')");
      await page.goBack();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('memory-only working copy')");
      await page.locator('[data-project-id] > header [data-status="unsaved"]').waitFor();
      assert(
        (await page.locator('[data-project-id] > header').textContent())?.includes('Not saved'),
        'Retained edits never claim durable persistence',
      );
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await check('reliability: delayed source cannot replace a newer example selection', async () => {
    const { page } = await openPlayground(browser, origin, base, 'scene-graph/nested-transforms');
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    let delayed = 0;
    await page.route(/\/examples\/getting-started\/hello-world\.(?:ts|js)(?:\?.*)?$/, async route => {
      delayed++;
      await pending;
      await route.continue();
    });

    try {
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('nested-transforms')");
      await page.locator('#playground-navigation a[href="#/current/getting-started/hello-world"]').click();
      await waitFor(
        async () => delayed,
        count => count === 1,
        'the delayed authoritative source request',
      );
      await page.locator('#playground-navigation a[href="#/current/scene-graph/nested-transforms"]').click();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('nested-transforms')");
      const response = page.waitForResponse(url => url.url().includes('/hello-world.ts'));
      release();
      await response;
      await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      assert(page.url().includes('nested-transforms'), 'Late source leaves the current route unchanged');
      assert(
        await page.evaluate("window.monaco.editor.getEditors()[0].getModel().uri.path.includes('nested-transforms')"),
        'Late source leaves the current model unchanged',
      );
      await previewFrame(page);
      assert((await page.locator('iframe').count()) === 1, 'Only the current preview remains active');
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      release();
      await page.context().close();
    }
  });

  await check('reliability: delayed version work preserves invalid history', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page);
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    let requested = false;
    await page.route('**/examples/examples.json*', async route => {
      requested = true;
      await pending;
      await route.continue();
    });

    try {
      await page.goto(`${origin}${base}/en/playground/#/unknown-version/getting-started/hello-world`);
      await page.getByRole('button', { name: 'Open current Playground', exact: true }).click();
      await waitFor(
        async () => requested,
        value => value,
        'delayed current catalog',
      );
      await page.goBack();
      await page.getByText('The requested version "unknown-version" is not recognized.', { exact: false }).waitFor();
      const response = page.waitForResponse(url => url.url().includes('/examples/examples.json'));
      release();
      await (await response).finished();
      await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      assert(page.url().includes('unknown-version'), 'Late catalog must not rewrite an invalid history entry');
      assert((await page.locator('iframe').count()) === 0, 'Invalid version remains an error after the old catalog arrives');
      assert(
        (await page.getByRole('button', { name: 'Open starting example', exact: true }).count()) === 0,
        'Invalid versions only offer usable current recovery',
      );
      await page.goForward();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('/current/')");
      assert(page.url().includes('current'), 'Forward can recover into the now-loaded current catalog');
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      release();
      await page.context().close();
    }
  });

  await check('reliability: delayed version work cannot expose retired types', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page);
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    let registryRequested = false;
    let declarationsServed = 0;
    const declarationCount = (JSON.parse(readFileSync(join(distDir, 'vendor/exojs/esm-typings.json'), 'utf8')) as string[]).length;
    const pendingRequests = new Set<string>();
    page.on('request', request => {
      if (request.url().includes('/vendor/exojs/0.19.0/')) {
        pendingRequests.add(request.url());
      }
    });
    page.on('requestfinished', request => pendingRequests.delete(request.url()));
    page.on('requestfailed', request => pendingRequests.delete(request.url()));
    await page.route('**/raw.githubusercontent.com/**/v0.19.0/examples/**', route => {
      const path = new URL(route.request().url()).pathname.split('/examples/')[1];

      return route.fulfill({
        contentType: path.endsWith('.json') ? 'application/json' : 'text/plain',
        body: readFileSync(join(distDir, 'examples', path), 'utf8'),
      });
    });
    await page.route('**/vendor/exojs/0.19.0/**', async route => {
      const path = new URL(route.request().url()).pathname.split('/vendor/exojs/0.19.0/')[1];

      if (path === 'monaco-registry.json') {
        registryRequested = true;
        await pending;
      }

      let body = readFileSync(join(distDir, 'vendor/exojs', path), 'utf8');

      if (path === 'monaco-registry.json') {
        const registry = JSON.parse(body) as { packageJson: string };
        const packageJson = JSON.parse(registry.packageJson) as { version: string };
        packageJson.version = '0.19.0';
        registry.packageJson = JSON.stringify(packageJson);
        body = JSON.stringify(registry);
      }

      await route.fulfill({ contentType: path.endsWith('.json') ? 'application/json' : 'text/plain', body });

      if (path.endsWith('.d.ts')) {
        declarationsServed++;
      }
    });

    try {
      await page.goto(`${origin}${base}/en/playground/#/current/getting-started/hello-world`);
      await page.waitForFunction(
        "window.monaco?.languages.typescript.typescriptDefaults.getExtraLibs()['file:///node_modules/@codexo/exojs/package.json']",
      );
      const currentVersion = await page.evaluate<string>(
        "JSON.parse(window.monaco.languages.typescript.typescriptDefaults.getExtraLibs()['file:///node_modules/@codexo/exojs/package.json'].content).version",
      );
      await page.evaluate(
        "history.pushState(null, '', '#/0.19.0/getting-started/hello-world'); window.dispatchEvent(new PopStateEvent('popstate'));",
      );
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('/0.19.0/')");
      await waitFor(
        async () => registryRequested,
        value => value,
        'delayed historical type registry',
      );
      const libraries = await page.evaluate<number[]>(
        "['typescriptDefaults','javascriptDefaults'].map(name => Object.keys(window.monaco.languages.typescript[name].getExtraLibs()).length)",
      );
      assert(
        libraries.every(count => count === 0),
        `Previous version declarations must be unavailable while loading, got ${libraries.join('/')}`,
      );
      await page.goBack();
      await page.waitForFunction(
        "window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('/current/') && !!window.monaco.languages.typescript.typescriptDefaults.getExtraLibs()['file:///node_modules/@codexo/exojs/package.json']",
      );
      release();
      await waitFor(
        async () => declarationsServed,
        count => count === declarationCount,
        'retired declaration downloads',
      );
      await waitFor(
        async () => pendingRequests.size,
        count => count === 0,
        'retired type responses',
      );
      await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      const activeVersion = await page.evaluate<string>(
        "JSON.parse(window.monaco.languages.typescript.typescriptDefaults.getExtraLibs()['file:///node_modules/@codexo/exojs/package.json'].content).version",
      );
      assert(activeVersion === currentVersion, 'A retired historical request cannot replace current declarations');
      assert(page.url().includes('current'), 'A late typing response leaves the current route unchanged');
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      release();
      await page.context().close();
    }
  });

  await check('reliability: unknown paths stay explicit and historical source failures recover to current', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page);

    try {
      await page.goto(`${origin}${base}/en/playground/?version=current&example=unknown/not-an-example`);
      await page.getByRole('button', { name: 'Open starting example', exact: true }).waitFor();
      assert(page.url().includes('unknown'), 'Unknown route remains visible in the URL');
      assert((await page.locator('iframe').count()) === 0, 'Unknown route is not a silent default demo');
      await page.route('**/raw.githubusercontent.com/**', route =>
        route.fulfill({
          status: route.request().url().endsWith('examples.json') ? 200 : 404,
          contentType: 'application/json',
          body: route.request().url().endsWith('examples.json')
            ? readFileSync(resolve(repoRoot, 'examples/examples.json'), 'utf8')
            : 'HISTORICAL_SOURCE_MISSING',
        }),
      );
      await page.goto(`${origin}${base}/en/playground/?version=0.19.0&example=getting-started/hello-world`);
      await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
      assert(page.url().includes('0.19.0'), 'Historical failure retains the requested version');
      await page.getByRole('button', { name: 'Open current Playground', exact: true }).last().click();
      await page.waitForFunction("document.querySelector('iframe')?.contentDocument?.querySelector('canvas')");
      assert(page.url().includes('current'), 'Recovery explicitly selects current');
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });
};

/** The editor's go-to-end-of-document chord: macOS has no Control+End binding in the editor. */
const endOfDocumentKey = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

const galleryChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('gallery discovery, keyboard navigation, motion and responsive cards', async () => {
    const report = await runGalleryChecks(browser, `${origin}${base}/`, options.shots);
    console.log(`[e2e] Gallery: ${report.checks.join('; ')}`);
  });
};

const workspaceChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('workspace durable files, native TSX, diagnostics, assets and responsive editor', async () => {
    const report = await runWorkspaceChecks(browser, `${origin}${base}/`, options.shots);
    console.log(`[e2e] Workspace: ${report.checks.join('; ')}`);
  });
};

const main = async (): Promise<void> => {
  const build = options.origin ? resolveSiteChannel(process.env) : readSiteBuildManifest(distDir);
  const base = build.basePath.replace(/\/$/, '');
  const { server, origin } = options.origin ? { server: null, origin: new URL(options.origin).origin } : await startServer(distDir, base);
  assert(['chromium', 'firefox'].includes(options.browser!), 'Unsupported browser');
  const browser = await (options.browser === 'firefox'
    ? firefox.launch({ headless: !options.headed, firefoxUserPrefs: { 'dom.webgpu.enabled': true } })
    : chromium.launch({
        channel: 'chromium',
        headless: !options.headed,
        // Audio stays locked until a real gesture, as it does for a visitor.
        ignoreDefaultArgs: ['--autoplay-policy=no-user-gesture-required'],
        args: ['--autoplay-policy=user-gesture-required', '--enable-webgl', '--ignore-gpu-blocklist'],
      }));

  try {
    const groups: Record<PlaygroundGroup, () => Promise<void>> = {
      gallery: () => galleryChecks(browser, origin, base),
      workspace: () => workspaceChecks(browser, origin, base),
      'file-tabs': () => fileTabChecks(browser, origin, base),
      reliability: () => reliabilityChecks(browser, origin, base),
      header: () => headerChecks(browser, origin, base),
      'native-controls': () => nativeControlChecks(browser, origin, base),
      'responsive-preview': () => responsivePreviewChecks(browser, origin, base),
      crt: () => crtChecks(browser, origin, base),
      mask: () => maskChecks(browser, origin, base),
      'audio-bus': () => audioBusChecks(browser, origin, base),
      worker: () => workerChecks(browser, origin, base),
      'new-tab': () => newTabChecks(browser, origin, base),
      'example-lifecycle': () => exampleLifecycleChecks(browser, origin, base),
      console: () => consoleChecks(browser, origin, base),
      'widget-lab': () => widgetLabChecks(browser, origin, base),
      assets: async () => typecheckSnippets(await assetChecks(browser, origin, base)),
    };

    await runPlaygroundGroups(selectedGroups, groups);
  } finally {
    await browser.close();
    server?.close();
  }

  assertPlaygroundSuiteResults(options.suite, results.length);

  const failed = results.filter(result => result.error !== null);

  console.log(`[e2e] ${results.length - failed.length} passed, ${failed.length} failed`);
  process.exitCode = failed.length > 0 ? 1 : 0;
};

await main();
