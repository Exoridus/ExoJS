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
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { strFromU8, unzipSync } from 'fflate';
import { type Browser, chromium, firefox, type Frame, type Page } from 'playwright';
import ts from 'typescript';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import { resolveSiteChannel } from '../../scripts/pages/site-channel.ts';
import { readSiteBuildManifest } from '../../scripts/pages/site-manifest.ts';
import { checkBlog } from './blog-e2e';
import { exampleSceneOwnershipChecks } from './example-scene-ownership';
import { runGalleryChecks } from './gallery-e2e';
import { runGuideChecks } from './guide-e2e';
import { runHomeChecks } from './home-e2e';
import { playgroundDiagnostics } from './playground-diagnostics';
import { runPresentationChecks } from './playground-presentation-e2e';
import { assertPlaygroundSuiteResults, type PlaygroundGroup, runPlaygroundGroups, selectPlaygroundGroups } from './playground-suites';
import { runSavedWorkChecks } from './saved-work-e2e';
import { serveBuiltSite } from './serve-built-site';
import { checkTransformGestures, transformExamples, transformProbe } from './transform-gestures';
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
    'executable-path': { type: 'string' },
    'browser-args-file': { type: 'string' },
  },
});
const selectedGroups = selectPlaygroundGroups(options.suite, options.only);

const startServer = async (root: string, base: string) => {
  const { server, port } = await serveBuiltSite(root, base);

  return { server, origin: `http://127.0.0.1:${port}` };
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
  await page.goto(`${origin}${base}/playground/?example=${encodeURIComponent(example)}`, { waitUntil: 'domcontentloaded' });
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
  page.$$eval('[aria-label="Console"] li[data-severity]:not([data-kind="diagnostic"]):not([data-kind="system"])', items =>
    items.map(item => ({
      severity: item.getAttribute('data-severity') ?? '',
      kind: item.getAttribute('data-kind') ?? '',
      text: item.querySelector('[data-message]')?.textContent ?? '',
      details: item.querySelector('pre')?.textContent ?? '',
    })),
  );

const outputToggle = (page: Page) => page.getByRole('region', { name: 'Developer tools', exact: true }).locator('button[aria-expanded]');

const outputOpen = async (page: Page): Promise<boolean> =>
  (await outputToggle(page).getAttribute('aria-expanded')) === 'true' &&
  (await page.getByRole('tab', { name: /^Console/ }).getAttribute('aria-selected')) === 'true';

const setOutputOpen = async (page: Page, open: boolean): Promise<void> => {
  if (open) {
    if ((await outputToggle(page).getAttribute('aria-expanded')) !== 'true') {
      await outputToggle(page).click();
    }

    await page.getByRole('tab', { name: /^Console/ }).click();
  } else if ((await outputToggle(page).getAttribute('aria-expanded')) === 'true') {
    await outputToggle(page).click();
  }
};

const openExampleList = async (page: Page): Promise<void> => {
  if (!(await page.locator('#playground-navigation').isVisible())) {
    await page.getByRole('button', { name: 'Toggle example navigation', exact: true }).click();
  }
};

const selectExample = async (page: Page, path: string): Promise<void> => {
  await openExampleList(page);
  const link = page.locator(`#playground-navigation a[href$="#/current/${path}"]`);
  const category = link.locator('xpath=ancestor::details[1]');

  if ((await category.getAttribute('open')) === null) {
    await category.locator('summary').click();
  }

  await link.click();
};

const editorAction = async (page: Page, name: string): Promise<void> => {
  const menu = page.getByRole('menu', { name: 'Editor options', exact: true });

  if (!(await menu.isVisible())) {
    await page.getByRole('button', { name: 'Editor options', exact: true }).click();
  }

  await menu.getByRole('menuitem', { name, exact: true }).click();
};

const openProjectFile = async (page: Page, path: string): Promise<void> => {
  const tab = page.getByRole('tablist', { name: 'Project files', exact: true }).locator(`[role="tab"][title="${path}"]`);

  if (await tab.count()) {
    await tab.click();

    return;
  }

  const files = page.getByRole('button', { name: /^(Show|Hide) file explorer$/ });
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
  await editorAction(page, 'Reset file');
};

/** Replaces the editor's source and reloads the preview, the way a visitor runs their own code. */
const runSource = async (page: Page, source: string): Promise<void> => {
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
  const runButton = page.getByRole('button', { name: 'Run', exact: true });
  // Auto-run can finish while Playwright waits for the real Run button to enable.
  // Capture this click's assigned and committed generations before React handles it.
  await runButton.evaluate(button => {
    button.addEventListener(
      'click',
      () => {
        const iframe = document.querySelector<HTMLIFrameElement>('iframe[src*="preview.html"]');
        button.setAttribute('data-run-source-assigned', iframe?.src ?? '');
        button.setAttribute('data-run-source-committed', iframe?.contentWindow?.location.href ?? '');
      },
      { once: true, capture: true },
    );
  });
  await runButton.click();
  const previousAssigned = await runButton.getAttribute('data-run-source-assigned');
  const previousCommitted = await runButton.getAttribute('data-run-source-committed');
  await runButton.evaluate(button => {
    button.removeAttribute('data-run-source-assigned');
    button.removeAttribute('data-run-source-committed');
  });
  assert(previousAssigned && previousCommitted, 'The actual Run click did not capture its iframe generations.');
  await waitFor(
    () =>
      page.evaluate(() => {
        const iframe = document.querySelector<HTMLIFrameElement>('iframe[src*="preview.html"]');

        return iframe?.contentWindow?.location.href === iframe?.src ? iframe?.src : undefined;
      }),
    url => Boolean(url && url !== previousAssigned && url !== previousCommitted),
    'the iframe generation committed after the actual Run click',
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
    // Failures update the access-bar count without opening the user's tools.
    // The preview reports the rejection before preventing native default handling;
    // Playwright's pageerror event is therefore not the Console's error contract.
    await page.locator('[data-run-status="error"]').waitFor({ state: 'attached' });
    assert(!(await outputOpen(page)), 'an uncaught rejection opened the Console');
    await setOutputOpen(page, true);

    const entries = await waitFor(
      () => outputEntries(page),
      entries => entries.some(entry => entry.kind === 'exception' && entry.text.includes('first rejection ')),
      'the first uncaught rejection in Console',
    );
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

    const diagnosticErrors = await page.locator('[data-kind="diagnostic"][data-severity="error"]').count();
    assert(badge?.startsWith(`${2 + diagnosticErrors} errors`), `error badge reads ${badge}`);
  });

  await check('a collapse holds for the rest of the run', async () => {
    const countBefore = Number(
      await page.getByRole('region', { name: 'Developer tools', exact: true }).locator('[data-error]').textContent(),
    );
    await outputToggle(page).click();
    assert(!(await outputOpen(page)), 'the panel did not collapse');
    const frame = await previewFrame(page);
    await frame.evaluate(marker => {
      queueMicrotask(() => void Promise.reject(new Error(`second rejection ${marker}`)));
    }, marker);
    await waitFor(
      () => page.getByRole('region', { name: 'Developer tools', exact: true }).locator('[data-error]').textContent(),
      text => Number(text) === countBefore + 1,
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

  await check('new messages keep Console dimensions and editor focus stable', async () => {
    await setOutputOpen(page, true);
    await page.evaluate('window.monaco.editor.getEditors()[0].focus()');
    await page.waitForFunction('window.monaco.editor.getEditors()[0].hasTextFocus()');
    const before = await panelLayout(page);
    const frame = await previewFrame(page);

    await frame.evaluate(() => console.warn('bounded Console probe', Array.from({ length: 60 }, (_, index) => `row ${index}`).join('\n')));
    await waitFor(
      () => outputEntries(page),
      entries => entries.some(entry => entry.text.startsWith('bounded Console probe')),
      'the bounded Console message',
    );
    const after = await panelLayout(page);

    for (const surface of ['preview', 'output', 'editor'] as const) {
      for (const dimension of ['x', 'y', 'width', 'height'] as const) {
        assert(Math.abs(after[surface][dimension] - before[surface][dimension]) < 1, `${surface} ${dimension} changed after logging`);
      }
    }

    const scrollable = await page.getByRole('region', { name: 'Console messages', exact: true }).evaluate(element => ({
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      overflow: getComputedStyle(element).overflowY,
    }));

    assert(scrollable.scrollHeight > scrollable.clientHeight, 'Console content did not overflow its bounded viewport');
    assert(scrollable.overflow === 'auto', `Console scroll overflow is ${scrollable.overflow}`);
    assert(await page.evaluate('window.monaco.editor.getEditors()[0].hasTextFocus()'), 'a runtime warning moved focus out of the editor');
  });

  await check('the Output panel works from the keyboard', async () => {
    await setOutputOpen(page, false);
    await outputToggle(page).focus();
    await page.keyboard.press('Enter');
    assert(await outputOpen(page), 'Enter did not expand the panel');

    const severity = page.getByRole('combobox', { name: 'Console severity' });

    await severity.focus();
    // macOS uses the arrow keys for the native select popup. Type-ahead works on the closed control.
    const typeAhead = process.platform === 'darwin';
    await page.keyboard.press(typeAhead ? 'e' : 'ArrowDown');
    assert((await severity.inputValue()) === 'error', 'the keyboard did not select the Errors filter');
    assert(
      (await outputEntries(page)).every(entry => entry.severity === 'error'),
      'non-error entries stayed visible behind the filter',
    );

    if (typeAhead) {
      // Leaving the select clears the search prefix before typing "All levels".
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
    }

    await page.keyboard.press(typeAhead ? 'a' : 'Home');
    assert((await severity.inputValue()) === 'all', 'the keyboard did not restore All levels');
    await outputToggle(page).focus();
    await page.keyboard.press('Space');
    assert(!(await outputOpen(page)), 'Space did not collapse the panel');
  });

  await check('Clear empties the list without stopping capture', async () => {
    await setOutputOpen(page, true);
    await page.locator('summary[aria-label="Console actions"]').click();
    await page.getByRole('button', { name: 'Clear runtime messages', exact: true }).click();
    await waitFor(
      () => outputEntries(page),
      entries => entries.length > 0 && entries.every(entry => entry.text.startsWith('tick ')),
      'ticks after the clear',
    );
  });

  await check('Console stays under the preview in the default editor-first split', async () => {
    await setOutputOpen(page, true);
    const { preview, output, editor } = await panelLayout(page);
    assert(output.y >= preview.y + preview.height - 1, 'Console overlaps the preview');
    assert(Math.abs(output.x - preview.x) < 2, 'Console is not in the preview column');
    assert(editor.x < preview.x, 'the editor is not left of the preview');
  });

  await check('Console stays between preview and editor in the optional stacked layout', async () => {
    const previewOptions = page.locator('summary[aria-label="Preview options"]');

    if ((await previewOptions.locator('..').getAttribute('open')) === null) {
      await previewOptions.click();
    }

    await page.getByRole('button', { name: 'Stacked layout', exact: true }).click();
    const { preview, output, editor } = await panelLayout(page);
    assert(output.y >= preview.y + preview.height - 1, 'Console overlaps the preview');
    assert(editor.y >= output.y + output.height - 1, 'the editor is not below Console');

    if ((await previewOptions.locator('..').getAttribute('open')) === null) {
      await previewOptions.click();
    }

    await page.getByRole('button', { name: 'Side-by-side layout', exact: true }).click();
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
  const catalog = JSON.parse(readFileSync(resolve(repoRoot, 'packages', 'exojs-assets', 'manifest.json'), 'utf8')) as {
    entries: CatalogEntry[];
  };

  return catalog.entries;
};

/** One asset of every preview kind, by the id the browser lists it under. */
const REPRESENTATIVES = [
  'textures.ship',
  'textures.iconPlay',
  'cinder',
  'platformerCharacters',
  'keyboardMouseInputPrompts',
  'tilemaps.harborPlazaMap',
  'tilemaps.isometricLandscape',
  'tilemaps.harborWorldProject',
  'sounds.uiClick',
  'sounds.uiSoundSprite',
  'music.lofiRhodes',
  'videos.highFps',
  'fonts.kenneyFuture',
  'fonts.kenneyBlocks',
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
  await page.goto(`${origin}${base}/tools/asset-browser/?asset=textures.ship`, { waitUntil: 'domcontentloaded' });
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
    await page.goto(`${origin}${base}/tools/widget-lab/`, { waitUntil: 'domcontentloaded' });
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

  await check('asset browser: paired spritesheet deep links preserve the descriptor', async () => {
    const linked = await browser.newPage({ viewport: { width: 1440, height: 900 } });

    try {
      for (const key of ['textures.platformerTilesImage', 'atlases.platformerTiles']) {
        await linked.goto(`${origin}${base}/tools/asset-browser/?asset=${key}`, { waitUntil: 'domcontentloaded' });
        const linkedFrame = await assetFrame(linked);
        await linkedFrame.locator('button[data-asset="platformerTiles"][aria-current="true"]').waitFor();
        await linkedFrame.locator('[data-state="ready"]').waitFor({ state: 'attached' });
        assert(new URL(linked.url()).searchParams.get('asset') === key, `The ${key} deep link changed`);
      }
    } finally {
      await linked.context().close();
    }
  });

  await check('asset browser lists the catalog by type', async () => {
    const tabs = await frame.$$eval('nav[aria-label="Demo assets"] [role="group"] button', buttons =>
      buttons.map(button => button.textContent ?? ''),
    );
    const total = tabs.reduce((sum, tab) => sum + Number(tab.split(' ').pop()), 0);
    const atlases = catalog.filter(
      entry =>
        (entry.category === 'atlases' && catalog.some(other => other.category === 'textures' && other.key === `${entry.key}Image`)) ||
        (entry.category === 'animations' && entry.key === 'cinderAtlas'),
    ).length;

    assert(
      tabs.map(tab => tab.replace(/ \d+$/, '')).join(',') === 'Effects,Materials,Models,Textures,Spritesheets,Maps,Audio,Video,Fonts,Data',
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

      const expected = id === 'cinder' ? 'animations.cinderAtlas' : id.includes('.') ? id : `textures.${id}Image`;
      assert(code.includes(`assets.${expected}`), `the snippet does not reference assets.${expected}: ${code.slice(0, 200)}`);
      snippets.push(`// ${id}\n${code}`);
      await frame.getByRole('button', { name: 'Close', exact: true }).click();

      if (options.shots) {
        await mkdir(options.shots, { recursive: true });
        await page.locator('section[aria-label="Asset Browser"]').screenshot({ path: join(options.shots, `${id}.png`) });
      }
    });
  }

  await check('asset browser: opt-in native previews, code and scoped packs', async () => {
    const ranges: string[] = [];
    page.on('response', response => {
      if (response.url().includes('/night-gate.') && response.status() === 206) {
        ranges.push(response.headers()['content-range'] ?? '');
      }
    });

    for (const [key, control] of [
      ['packs.nightGate', 'Glow'],
      ['effects.ionDrift', 'Intensity'],
      ['packs.alloy', 'Roughness'],
      ['models.hexagonShip', 'Orbit'],
    ] as const) {
      await selectAsset(frame, key);
      const slider = frame.getByRole('slider', { name: control, exact: true });
      await slider.waitFor();
      const before = await slider.inputValue();
      await slider.press('ArrowLeft');
      const value = await slider.inputValue();
      assert(value !== before, `${key} did not respond to the keyboard`);

      if (key === 'packs.alloy') {
        await frame.getByRole('button', { name: 'Ion orbit', exact: true }).click();
      }

      await frame.getByRole('button', { name: 'Code', exact: true }).click();
      const code = await frame.locator('section[aria-label="Code"] pre').innerText();

      if (key === 'packs.alloy') {
        assert(code.includes('ParticleSystem3D'), '3D preset missing from code');
      }

      assert(code.includes(`assets.${key}`) && code.includes(value), `${key} lost the edit in code`);
      snippets.push(`// ${key}\n${code}`);
      await frame.getByRole('button', { name: 'Close', exact: true }).click();

      if (key === 'packs.nightGate') {
        if (!options.origin) {
          const blocks = ranges.map(range => /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range));
          const fetched = blocks.reduce((bytes, block) => bytes + Number(block?.[2]) - Number(block?.[1]) + 1, 0);
          assert(fetched > 0 && fetched < Number(blocks[0]?.[3]) / 2, 'Night gate should fetch only the two projection maps');
        }

        for (const [name, signature] of [
          ['WGSL', '@fragment'],
          ['GLSL', '#version 300 es'],
        ] as const) {
          await frame.getByRole('button', { name, exact: true }).click();
          assert((await frame.locator('section[aria-label="Code"] pre').innerText()).includes(signature), 'native source unavailable');
          await page.keyboard.press('Escape');
        }
      }

      const errors = await frame.evaluate<string[]>('globalThis.__assetBrowserApp.recentErrors.map(error=>error.message)');
      assert(!errors.length && !session.pageErrors.length, `render errors for ${key}: ${errors} ${session.pageErrors}`);
    }
  });

  await check('asset browser: preset import validates before changing any control', async () => {
    await selectAsset(frame, 'packs.nightGate');
    const glow = frame.getByRole('slider', { name: 'Glow', exact: true });
    await glow.press('ArrowLeft');
    const changed = await glow.inputValue();
    await frame.getByRole('button', { name: 'Save preset', exact: true }).click();
    const text = await frame.locator('section[aria-label="Code"] pre').innerText();
    const download = page.waitForEvent('download');
    await frame.getByRole('button', { name: 'Save', exact: true }).click();
    const saved = await download;
    assert(
      saved.suggestedFilename() === 'packs.nightGate.json' && readFileSync(await saved.path(), 'utf8') === text,
      'preset download differs from displayed settings',
    );
    await page.keyboard.press('Escape');
    await glow.press('Home');
    const file = frame.locator('input[type="file"]');
    const importPreset = (contents: string) =>
      file.setInputFiles({ name: 'gate.json', mimeType: 'application/json', buffer: Buffer.from(contents) });
    const invalid = JSON.parse(text);
    invalid.controls.tint = 'absent';
    await importPreset(JSON.stringify(invalid));
    await frame.getByText('Choose a valid preset for this asset.').waitFor();
    assert(Number(await glow.inputValue()) === 0, 'part of an invalid preset was applied');
    await importPreset(text);
    await frame.getByText('Preset applied').waitFor();
    assert((await glow.inputValue()) === changed, 'saved control was not restored');
  });

  await check('asset browser: download-only assets and missing previews have a recovery path', async () => {
    await selectAsset(frame, 'models.meridianLightDay');
    await frame.getByText('No visual decoder', { exact: false }).waitFor();
    await page.keyboard.press('Escape');
    assert(await frame.getByRole('link', { name: 'Download', exact: true }).isVisible(), 'missing binary asset link');
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const path = '**/models/Triangle.gltf*';
    await page.route(path, async route => {
      await held;
      await route.fulfill({ status: 404, body: 'missing' });
    });

    try {
      await selectAsset(frame, 'models.triangle');
      await frame.locator('.ab-status[data-state="loading"]').waitFor();
      release();
      await frame.getByRole('button', { name: 'Retry' }).waitFor();
    } finally {
      release();
      await page.unroute(path);
    }

    await frame.getByRole('button', { name: 'Retry' }).click();
    await frame.getByRole('slider', { name: 'Orbit' }).waitFor();
    assert(
      (await residentRows(frame)).every(name => !name.includes('day.env')),
      'download-only file was loaded',
    );
  });

  await check('asset browser: mobile and embedded viewport stays usable', async () => {
    await selectAsset(frame, 'textures.ship');
    await frame.getByRole('button', { name: 'Fit', exact: true }).waitFor();

    try {
      for (const [width, height] of [
        [390, 844],
        [800, 500],
        [1440, 900],
        [1920, 1080],
      ] as const) {
        await page.setViewportSize({ width, height });
        await waitFor(
          () => frame.evaluate(() => window.innerWidth),
          value => value === width,
          'responsive iframe',
        );
        // The iframe can already report its new innerWidth before the engine's
        // resize handler submits the corresponding backing store and CSS size.
        await waitFor(
          () => frame.locator('canvas').boundingBox(),
          box =>
            !!box &&
            box.width >= width * 0.52 &&
            box.height >= height * 0.72 &&
            box.x >= 0 &&
            box.x + box.width <= width &&
            box.y >= 0 &&
            box.y + box.height <= height,
          `unclipped canvas at ${width} × ${height}`,
        );
        await frame.waitForFunction(() => {
          const canvas = document.querySelector('canvas')!;

          return Math.abs(canvas.width / canvas.height - canvas.clientWidth / canvas.clientHeight) < 0.01;
        });
        assert(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal page overflow');

        if (width < 1040) {
          await frame.getByRole('button', { name: 'Library', exact: true }).click();
          await frame.getByRole('searchbox').fill('absent-asset-for-test');
          await frame.getByText('No matches.', { exact: false }).waitFor();
          await frame.getByRole('searchbox').fill('');
          await page.keyboard.press('Escape');
          await frame.getByRole('button', { name: 'Inspect', exact: true }).click();
          await frame.getByRole('button', { name: 'Code', exact: true }).waitFor();
          await page.keyboard.press('Escape');
        }
      }
    } finally {
      await page.setViewportSize({ width: 1600, height: 1000 });
    }
  });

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
    await selectAsset(frame, 'textures.ship');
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

      await selectAsset(frame, 'videos.highRes');
      await waitFor(
        () => Promise.resolve(requested),
        value => value,
        'the held high-res video request',
      );
      await selectAsset(frame, 'textures.ship');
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

    await selectAsset(frame, 'textures.ship');
    await waitFor(
      () => inspectorHeading(frame),
      text => text === 'Ship',
      'the final selection',
    );
    await page.waitForTimeout(1500);
    await selectAsset(frame, 'textures.iconPlay');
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
    await selectAsset(frame, 'music.lofiRhodes');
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
    await selectAsset(frame, 'textures.ship');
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
      await selectAsset(frame, 'videos.highFps');
      await waitFor(
        () => Promise.resolve(requested),
        value => value,
        'the held high-fps video request',
      );

      const errorsBefore = session.pageErrors.length;

      await page.locator('nav[aria-label="Playground tools"]').getByRole('link', { name: 'Playground', exact: true }).click();
      await waitFor(
        () => Promise.resolve(page.url()),
        url => new URL(url).pathname.endsWith('/playground/'),
        'navigation away from the tool',
      );
      await page.locator('[data-playground-gallery]').waitFor();
      const example = page.locator('a[data-gallery-example="physics/sprite-follows-body.js"]');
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

    await selectAsset(lockedFrame, 'sounds.uiClick', { trusted: false });
    await lockedFrame.getByRole('button', { name: 'Play', exact: true }).waitFor();
    await lockedFrame.evaluate(clickPlay);
    await waitFor(
      () => lockedFrame.locator('aside[aria-label="Selected asset"]').innerText(),
      text => text.includes('Waiting for the browser to allow audio'),
      'the locked state',
    );
    await selectAsset(lockedFrame, 'textures.ship', { trusted: false });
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
    await selectAsset(lockedFrame, 'sounds.uiClick', { trusted: false });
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

const exampleCompilerConfig = (): ts.ParsedCommandLine => {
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

  return config;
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
    const config = exampleCompilerConfig();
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
  await check('example exports use the published engine declarations', async () => {
    const { fileNames, options } = exampleCompilerConfig();
    // Smoke runners receive the built site alone. Follow the public export map into
    // its declaration tree so a local engine build cannot mask missing types.
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
      exports: Record<string, { types?: string } | string>;
    };
    const paths = Object.fromEntries(
      Object.entries(options.paths ?? {}).filter(([name]) => name !== '@codexo/exojs' && !name.startsWith('@codexo/exojs/')),
    );

    for (const [key, entry] of Object.entries(pkg.exports)) {
      if (typeof entry !== 'string' && entry.types) {
        const name = `@codexo/exojs${key.slice(1)}`;
        const file = join(distDir, 'vendor/exojs', entry.types.replace(/^\.\/dist\//, ''));
        assert(ts.sys.fileExists(file), `Missing site declarations for ${name} at ${file}`);
        paths[name] = [file];
      }
    }

    const program = ts.createProgram(fileNames, { ...options, paths, customConditions: [], types: ['@webgpu/types'], noEmit: true });
    const diagnostics = ts.getPreEmitDiagnostics(program);

    assert(
      diagnostics.length === 0,
      ts.formatDiagnostics(diagnostics.slice(0, 10), {
        getCanonicalFileName: name => name,
        getCurrentDirectory: () => repoRoot,
        getNewLine: () => '\n',
      }),
    );
  });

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
                height: number;
                paused: boolean;
                position: { x: number; y: number };
              }>(`(() => {
              const app = globalThis.__acceptanceApp, scene = app.scenes.currentScene;
              const scale = app.canvas.getBoundingClientRect().width / app.width;
              const sprite = scene.sprite.getBounds();
              return { width: app.canvas.getBoundingClientRect().width, sprite: { x: sprite.x * scale, y: sprite.y * scale,
                right: (sprite.x + sprite.width) * scale, bottom: (sprite.y + sprite.height) * scale },
                height:app.height*scale, paused:scene.motionPaused, position:{...scene.position} };
            })()`);

            const contained = async (state: string): Promise<void> => {
              const layout = await geometry();
              observations.push({ state, ...layout });
              assert(
                layout.sprite.x >= 8 &&
                  layout.sprite.right <= layout.width * 0.6 &&
                  layout.sprite.y >= 32 &&
                  layout.sprite.bottom <= layout.height - 8,
                `${state}: full actor must remain inside its column: ${JSON.stringify(layout)}`,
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
                const canvas=globalThis.__acceptanceApp.canvas.getBoundingClientRect();
                return {x:canvas.x+36,y:canvas.y+18};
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

            const easeButton = await page.evaluate<{ x: number; y: number }>(`(() => {
              const canvas=globalThis.__acceptanceApp.canvas.getBoundingClientRect();
              return {x:canvas.x+canvas.width*.8,y:canvas.y+canvas.height*.5};
            })()`);
            const previousEase = await page.evaluate<string>('globalThis.__acceptanceApp.scenes.currentScene.easing');
            await (phone ? page.touchscreen.tap(easeButton.x, easeButton.y) : page.mouse.click(easeButton.x, easeButton.y));
            await frames();
            assert(
              (await page.evaluate<string>('globalThis.__acceptanceApp.scenes.currentScene.easing')) !== previousEase,
              'Clicking Ease must change the curve',
            );

            for (let step = 0; step < 2; step++) {
              await (phone ? page.touchscreen.tap(easeButton.x, 18) : page.mouse.click(easeButton.x, 18));
              await frames();
            }

            await page.waitForFunction('globalThis.__acceptanceApp.scenes.currentScene.mode === "Route"');
            await clickTarget(0.01, 0.99);
            await page.waitForFunction('globalThis.__acceptanceApp.scenes.currentScene.leg === 4');
            await page.waitForFunction('!globalThis.__acceptanceApp.scenes.currentScene.moving');
            await contained('completed route');
            await shot('route');

            // Sample a curve that leaves [0, 1] throughout the real move.
            await page.evaluate(
              'globalThis.__acceptanceApp.scenes.currentScene.mode="One-way"; globalThis.__acceptanceApp.scenes.currentScene.easing="elasticOut"',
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
                const bounds = scene.sprite.getBounds();
                escaped ||= bounds.x * scale < 8 || (bounds.x + bounds.width) * scale > app.width * scale * 0.6 ||
                  bounds.y * scale < 32 || bounds.y + bounds.height > app.height - 8 / scale;
              } while (scene.moving);
              return escaped;
            })()`);
            assert(!escaped, 'Elastic overshoot must keep the complete actor inside its column');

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
            await page.evaluate('globalThis.__acceptanceApp.scenes.currentScene.easing="elasticOut"');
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
              // CSS presentation precedes the debounced logical/backing resize.
              // Observe the native geometry commit before checking the next scene layout.
              await page.waitForFunction(`(() => {
                const app = globalThis.__acceptanceApp, box = app.canvas.getBoundingClientRect();
                return box.width === 390 && box.height === 440 && Math.abs(app.width / app.height - box.width / box.height) < 1e-6;
              })()`);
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
  await check('Wind Shrine: impact point, shard ownership and reset', async () => {
    const page = await browser.newPage({ viewport: { width: 960, height: 540 }, hasTouch: true });
    watchPage(page);

    try {
      await page.goto(`${origin}${base}/preview.html?v=current`, { waitUntil: 'domcontentloaded' });
      await page.evaluate(`(async () => {
        await window.__EXO_PROJECT_PREVIEW_READY__;
        const { app } = await import('./examples/spatial/wind-shrine.js');
        const scene = globalThis.shrine = app.scenes.currentScene;
        // Freeze gravity so we can compare the cut faces with the exact picked point.
        scene.playing = false;
        globalThis.impact = scene.view.pick(656 * 4 / 3, 228 * 4 / 3).point;
      })()`);
      await page.mouse.click(656, 228);
      await page.waitForFunction('shrine.pieces.size === 4');
      const meetsHit = await page.evaluate<boolean>(`[...shrine.pieces].every(([mesh, { body }]) => {
        const local = mesh.getWorldMatrix().clone().invert().transformPoint(impact, impact.clone());
        return body.shape.vertices.some(vertex => local.distanceTo(vertex) < 1e-4);
      })`);
      assert(meetsHit, 'All four pieces must meet at the selected surface point.');
      await page.evaluate('globalThis.targetShard = shrine.pieces.get(shrine.view.pick(800, 360).node)');
      await page.touchscreen.tap(600, 270);
      await page.waitForFunction('shrine.pieces.size === 5');
      assert(
        await page.evaluate(`targetShard.destroyed && targetShard.body.destroyed && targetShard.node.destroyed &&
          targetShard.node.geometry.destroyed && shrine.world.bodies.length === 6 &&
          [...shrine.pieces].every(([mesh, binding]) => binding.node === mesh && shrine.world.bodies.includes(binding.body))`),
        'Only the tapped shard should be consumed and each live mesh must own a live binding.',
      );
      await page.mouse.click(80, 60);
      assert(await page.evaluate('shrine.pieces.size === 5'), 'A miss should leave the shards alone.');
      // press() waits for the page between down and up. With slow frames that outlasts the 300 ms tap window.
      await Promise.all([page.keyboard.down('r'), page.keyboard.up('r')]);
      await page.waitForFunction('shrine.pieces.size === 1 && shrine.world.bodies.length === 2');
    } finally {
      await page.close();
    }
  });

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

      const pressUntil = async (key: string, condition: string): Promise<void> => {
        // Commands act on press. A slow render or a held key must not turn
        // Play/Pause into a timing-dependent tap gesture.
        await page.keyboard.down(key);

        try {
          await frame.waitForFunction(condition);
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
          `(() => {
            const scene = globalThis.__videoApp.scenes.currentScene;
            return scene.videoIdx === ${expected} && !scene.loading && scene.video.duration > 0;
          })()`,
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
      // The responsive shell and Canvas sizing settle after the viewport event.
      await waitFor(
        () => canvas.boundingBox(),
        resized => resized !== null && resized.width <= 390 && resized.height > 0,
        'Video preview must fit the resized viewport',
      );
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
        await page.locator('summary[aria-label="Preview options"]').click();
        const popupPromise = page.waitForEvent('popup');
        await page.getByRole('button', { name: 'Open preview in new tab', exact: true }).click();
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
        await page.locator('summary[aria-label="Preview options"]').click();
        const popupPromise = page.waitForEvent('popup');
        await page.getByRole('button', { name: 'Open preview in new tab', exact: true }).click();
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
  await check('native fullscreen keeps the running canvas and restores the editor', async () => {
    const { page, pageErrors } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      const frame = await previewFrame(page);
      const canvas = frame.locator('canvas').first();
      await canvas.waitFor({ state: 'visible' });
      const original = await canvas.elementHandle();
      await page.getByRole('button', { name: 'Fullscreen canvas' }).click();
      await frame.waitForFunction(() => document.fullscreenElement === document.querySelector('canvas'));
      // Responsive examples can resize their backing store after the fullscreen event.
      const originalWidth = await canvas.evaluate(element => {
        const target = element as HTMLCanvasElement;
        const width = target.width;
        target.width = target.height;

        return width;
      });
      await frame.waitForFunction(() => {
        const box = document.querySelector('canvas')!.getBoundingClientRect();

        return Math.abs(box.width - box.height) < 1;
      });
      await canvas.evaluate((element, width) => {
        (element as HTMLCanvasElement).width = width;
      }, originalWidth);
      await frame.waitForFunction(() => {
        const element = document.querySelector('canvas')!;
        const box = element.getBoundingClientRect();

        return Math.abs(box.width / box.height - element.width / element.height) < 0.01;
      });
      await frame.evaluate(() => document.exitFullscreen());
      await page.waitForFunction(() => !document.fullscreenElement);
      assert(await original?.evaluate(element => element.isConnected), 'fullscreen must preserve the live application');
      assert(pageErrors.length === 0, pageErrors.join('\n'));
    } finally {
      await page.context().close();
    }
  });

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

      const tune = async (x: number, y: number): Promise<void> => {
        const bounds = (await canvas.boundingBox())!;
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(bounds.x + x * (bounds.width - 2) + 1, bounds.y + y * (bounds.height - 2) + 1, { steps: 5 });
        await page.mouse.up();
      };

      const on = await capture();
      await canvas.click();
      assert((await difference(on, await capture())) > 500, 'CRT toggle changed no meaningful scene pixels');
      await canvas.click();
      assert((await difference(on, await capture())) === 0, 'CRT toggle did not restore the frozen scene');
      await tune(0, 1);
      const clean = await capture();
      await tune(0, 0);
      const strong = await capture();
      assert((await difference(clean, strong)) > 500, 'CRT strength changed no meaningful scene pixels');
      await tune(1, 0);
      assert((await difference(strong, await capture())) > 500, 'CRT RGB separation changed no meaningful scene pixels');
      await tune(0, 0);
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
        const { AudioBus, getAudioContext } = await import('@codexo/exojs/audio');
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
  await check('guide: a legacy chapter reveals its destination below the header', async () => {
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });

    try {
      await page.goto(`${origin}${base}/guide/debugging/backend-comparison/?keep=1`);
      await page.waitForURL(`${origin}${base}/guide/debugging/performance/?keep=1#compare-webgpu-and-webgl2`);
      await page.waitForFunction(() => {
        const heading = document.querySelector(':target')?.getBoundingClientRect();
        const header = document.querySelector('[data-app-header]')?.getBoundingClientRect();

        return heading && header && heading.top >= header.bottom && heading.bottom < window.innerHeight;
      });
    } finally {
      await page.context().close();
    }
  });

  await check('guide: stopping the orbit resets both controls and permits a fresh start', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });

    try {
      await page.goto(`${origin}${base}/guide/`);
      const orbit = page.locator('[data-orbit]');
      const speed = orbit.getByRole('slider');
      const spin = orbit.getByRole('button', { name: 'Spin in place' });
      const run = orbit.getByRole('button', { name: 'Run scene' });
      const stop = orbit.getByRole('button', { name: 'Stop & reset' });
      const canvas = orbit.locator('canvas');

      await run.tap();
      await canvas.waitFor({ state: 'visible' });
      await speed.press('End');
      await spin.tap();
      assert((await spin.getAttribute('aria-pressed')) === 'true' && (await speed.inputValue()) === '90', 'controls did not change');
      await stop.tap();
      await run.waitFor();
      assert(!(await canvas.isVisible()), 'stopped canvas still visible');
      assert((await speed.inputValue()) === '45' && (await spin.getAttribute('aria-pressed')) === 'false', 'stale orbit controls');
      await run.tap();
      await canvas.waitFor({ state: 'visible' });
      assert((await orbit.locator('figcaption').innerText()).includes('8 s per turn'), 'restarted with stale motion');
      await stop.tap();
      await run.waitFor();
    } finally {
      await page.context().close();
    }
  });

  await check('blog navigation, version independence and inline comparisons', () =>
    checkBlog(browser, `${origin + base}/`, resolve(repoRoot, '.workspace/reports/playground-e2e/blog')),
  );

  await check('legacy example listing redirects to the canonical Playground without JavaScript', async () => {
    const page = await browser.newPage({ javaScriptEnabled: false });
    watchPage(page);

    try {
      const playground = `${origin}${base}/playground/`;
      await page.goto(`${playground}tools/`);
      await page.waitForURL(playground, { timeout: 5000 });
      assert((await page.locator('html').getAttribute('lang')) === 'en', 'the Playground must declare English');
      assert((await page.locator('[data-app-header]').boundingBox())?.y === 0, 'the site header has space above it');
    } catch (error) {
      await reportFailure(page, error);

      throw error;
    } finally {
      await page.context().close();
    }
  });

  await runPresentationChecks(browser, `${origin + base}/`, check, options.shots);

  await check('experience: mobile source tabs, file tree and editor menu provide keyboard navigation', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world', { width: 390, height: 844 });

    try {
      const files = page.getByRole('button', { name: /^(Show|Hide) file explorer$/ });
      await files.focus();

      if ((await files.getAttribute('aria-expanded')) !== 'true') {
        await page.keyboard.press('Enter');
      }

      const shared = page.getByRole('treeitem', { name: 'Folder shared', exact: true });
      await shared.focus();
      await page.keyboard.press('ArrowLeft');
      assert((await shared.getAttribute('aria-expanded')) === 'false', 'ArrowLeft did not collapse the folder');
      await page.keyboard.press('ArrowRight');
      assert((await shared.getAttribute('aria-expanded')) === 'true', 'ArrowRight did not expand the folder');
      await page.keyboard.press('ArrowRight');
      assert(
        await page.evaluate(() => document.activeElement?.getAttribute('data-tree-path')?.startsWith('shared/')),
        'ArrowRight did not enter the folder',
      );
      await files.click();
      await openProjectFile(page, 'shared/runtime.ts');
      const tabs = page.getByRole('tablist', { name: 'Project files', exact: true });
      const helper = tabs.getByRole('tab', { name: 'runtime.ts', exact: true });
      const entry = tabs.getByRole('tab', { name: 'hello-world.ts', exact: true });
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
      const options = page.getByRole('button', { name: 'Editor options', exact: true });
      await options.focus();
      await page.keyboard.press('ArrowDown');
      const copy = page.getByRole('menu', { name: 'Editor options', exact: true }).getByRole('menuitem', { name: 'Copy', exact: true });
      await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitem');
      assert(await copy.evaluate(node => node === document.activeElement), 'The editor menu did not focus its first action');
      await page.keyboard.press('End');
      await page.keyboard.press('Home');
      assert(await copy.evaluate(node => node === document.activeElement), 'Home did not return to the first menu action');
      await page.keyboard.press('Escape');
      assert(await options.evaluate(node => node === document.activeElement), 'Escape did not return focus to Editor options');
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
      const previewOptions = page.locator('summary[aria-label="Preview options"]');
      await previewOptions.click();
      await page.getByRole('checkbox', { name: 'Auto-run', exact: true }).uncheck();
      await previewOptions.click();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await page.locator('.monaco-editor [role="textbox"]').focus();
      await page.keyboard.press(endOfDocumentKey);
      await page.keyboard.type('\ndocument.body.dataset.experienceRun = "updated";');
      await page.locator('[data-run-status="idle"][title="Changed — Run to update the demo"]').waitFor({ state: 'attached' });
      const snapshot = () =>
        page.evaluate<string>(
          'JSON.stringify({uri:window.monaco.editor.getEditors()[0].getModel().uri.toString(),source:window.monaco.editor.getEditors()[0].getValue(),cursor:window.monaco.editor.getEditors()[0].getPosition()})',
        );
      const before = await snapshot();
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.locator('[data-run-status="updated"]').waitFor({ state: 'attached' });
      assert(await page.locator('[data-project-editor]').isVisible(), 'Run unexpectedly hid the source editor');
      await page.evaluate(() => window.scrollTo(0, 0));
      await (await previewFrame(page)).waitForFunction(() => document.body.dataset.experienceRun === 'updated');
      await page.locator('[data-project-editor]').scrollIntoViewIfNeeded();
      assert((await snapshot()) === before, 'scrolling between preview and source changed the file or cursor');

      const previousUrl = (await previewFrame(page)).url();
      const editorGeometry = () =>
        page.locator('[data-editor-host]').evaluate(node => {
          const rect = node.getBoundingClientRect();

          return { top: rect.top + window.scrollY, height: rect.height };
        });
      const beforeFailure = await editorGeometry();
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
      const afterFailure = await editorGeometry();
      assert(
        Math.abs(afterFailure.top - beforeFailure.top) < 1 && Math.abs(afterFailure.height - beforeFailure.height) < 1,
        'A compilation failure moved or resized the source editor',
      );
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
      await page.locator('[data-run-status="updated"]').waitFor({ state: 'attached' });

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
      await page.locator('[data-run-status="updated"]').waitFor({ state: 'attached' });
      assert((await awaiting.locator('body').getAttribute('data-after-await')) === 'complete', 'completion preceded the final statement');

      await runSource(page, "await Promise.reject(new Error('EXPERIENCE_AWAIT_REJECTION'));");
      await page.locator('[data-run-status="error"]').waitFor();
      const lastPreview = (await previewFrame(page)).url();
      await page.evaluate('window.monaco.editor.getEditors()[0].getModel().setValue("import \'./missing-experience-module.js\';")');
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.locator('[data-run-status="error"]').waitFor();
      await setOutputOpen(page, true);
      await page
        .getByRole('region', { name: 'Console', exact: true })
        .getByText('Cannot find project file ./missing-experience-module.js', { exact: false })
        .first()
        .waitFor();
      assert((await previewFrame(page)).url() === lastPreview, 'An unresolved project import retains the preceding preview');

      await runSource(page, "document.body.dataset.pendingGeneration = 'older-await'; await new Promise(() => {});");
      const olderPreview = await previewFrame(page);
      await olderPreview.waitForFunction(
        "document.body.dataset.pendingGeneration === 'older-await' && typeof window.onerror === 'function'",
      );
      await page.locator('[data-run-status="running"]').waitFor({ state: 'attached' });
      await olderPreview.evaluate('window.parent.__olderPreviewError = window.onerror');
      await runSource(page, "document.body.dataset.newGeneration = 'complete';");
      await page.locator('[data-run-status="updated"]').waitFor({ state: 'attached' });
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
      await page.goto(`${origin}${base}/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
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
      await page.goto(`${origin}${base}/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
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

  await check('experience: example navigation and global search preserve modal focus', async () => {
    for (const width of [900, 390]) {
      const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world', { width, height: 900 });

      try {
        const opener = page.getByRole('button', { name: 'Toggle example navigation', exact: true });
        await opener.click();
        const dialog = page.getByRole('dialog', { name: 'Examples', exact: true });
        await dialog.waitFor();
        await waitFor(() => dialog.evaluate(node => node.contains(document.activeElement)), Boolean, 'initial navigation focus');
        await page.keyboard.press('Shift+Tab');
        assert(await dialog.evaluate(node => node.contains(document.activeElement)), 'reverse Tab escaped navigation');
        await page.keyboard.press('Tab');
        assert(await dialog.evaluate(node => node.contains(document.activeElement)), 'Tab escaped navigation');
        await page.keyboard.press('Control+k');
        assert((await page.locator('dialog[open][aria-label="Search site"]').count()) === 0, 'search opened behind navigation');
        await page.keyboard.press('Escape');
        await waitFor(() => opener.evaluate(node => node === document.activeElement), Boolean, 'navigation return focus');
        await page.keyboard.press('Control+k');
        const search = page.getByRole('dialog', { name: width === 900 ? 'Search site' : 'Search', exact: true });
        await search.waitFor();
        assert(
          await search.evaluate(node => !node.closest('[inert], [aria-hidden="true"]')),
          'search is hidden behind an inactive surface',
        );
        await page.keyboard.press('Escape');
        await search.waitFor({ state: 'hidden' });
      } finally {
        await page.context().close();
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
        await page.goto(`${origin}${base}/playground/?example=getting-started/hello-world`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('heading', { name: 'Project unavailable', exact: true }).waitFor();
        assert((await page.locator('iframe').count()) === 0, 'A failed source load cannot leave an active preview');
        failSource = false;
        await page.getByRole('button', { name: 'Retry', exact: true }).click();
        await (await previewFrame(page)).locator('canvas').waitFor({ state: 'visible' });
        await page.getByRole('heading', { name: 'First Animated Sprite', exact: true }).waitFor();
        await page.locator('[data-run-status="updated"]').waitFor({ state: 'attached' });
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

  await check('compact title and navigation retain focus across a late preview load', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      const header = page.locator('[data-example-header]');
      const height = (await header.boundingBox())!.height;
      const opener = page.getByRole('button', { name: 'Toggle example navigation' });
      await opener.click();
      await opener.click();
      await opener.focus();
      let release!: () => void;
      let requested = false;
      const pending = new Promise<void>(resolve => {
        release = resolve;
      });
      await page.route(
        '**/preview.html?*',
        async route => {
          requested = true;
          await pending;
          await route.continue();
        },
        { times: 1 },
      );
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await waitFor(async () => requested, Boolean, 'preview request');
      await opener.focus();
      release();
      await page.waitForFunction("document.querySelector('iframe')?.contentDocument?.body?.tabIndex === -1");
      assert(await opener.evaluate(node => node === document.activeElement), 'a late preview stole navigation focus');
      assert(Math.abs((await header.boundingBox())!.height - height) < 1, 'preview completion moved the workspace title');
      assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)), 'workspace overflows horizontally');
    } finally {
      await page.context().close();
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

  for (const path of transformExamples) {
    await check(`transform gestures pause and step on the canvas: ${path}`, async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      watchPage(page);

      try {
        await page.route(`**/examples/${path}.ts*`, async route => {
          const response = await route.fetch();
          await route.fulfill({ response, body: (await response.text()) + transformProbe });
        });
        await page.goto(`${origin}${base}/playground/?version=current&example=${path}`);
        // The editor can replace its initial iframe while staging the example.
        await page.waitForFunction(() => document.querySelector('iframe')?.contentWindow?.__transformScene?.state === 'active');
        await checkTransformGestures(await previewFrame(page), path);
      } catch (error) {
        await reportFailure(page, error);

        throw error;
      } finally {
        await page.close();
      }
    });
  }

  await check('native control gestures run only their own action', async () => {
    for (const [path, kind] of [
      ['sprites-textures/blendmodes', 'choice'],
      ['particles/cursor-attractor-particles', 'choice'],
      ['scene-graph/parallax-starfield', 'pause'],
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
        await page.goto(`${origin}${base}/playground/?version=current&example=${path}`);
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
  await check('Monaco package completions, auto-imports and language service', async () => {
    const { page } = await openPlayground(browser, origin, base, 'getting-started/hello-world');

    try {
      await page.waitForFunction(
        "window.monaco?.editor.getEditors()[0]?.getModel() && window.monaco.languages.typescript.typescriptDefaults.getExtraLibs()['file:///node_modules/@codexo/exojs/assets/streaming.d.ts']",
        undefined,
        { timeout: 90000 },
      );

      for (const [source, name, expected] of [
        ["import { } from '@codexo/exojs/assets/str", '@codexo/exojs/assets/streaming', "import { } from '@codexo/exojs/assets/streaming"],
        ['new PhysicsWorld3', 'PhysicsWorld3D', "import { PhysicsWorld3D } from '@codexo/exojs/physics/3d';"],
        ['new Vector3', 'Vector3', "import { Vector3 } from '@codexo/exojs/math';"],
        ['let ticket: RefinementTick', 'RefinementTicket', "import type { RefinementTicket } from '@codexo/exojs/assets/streaming';"],
        ['new StreamingBudg', 'StreamingBudget', "import { StreamingBudget } from '@codexo/exojs/assets/streaming';"],
      ] as const) {
        await page.evaluate(`(() => {
          const editor = window.monaco.editor.getEditors()[0];
          editor.setValue(${JSON.stringify(source)});
          editor.setPosition({lineNumber: 1, column: ${source.length + 1}});
          editor.focus();
          editor.trigger('test', 'editor.action.triggerSuggest', {});
        })()`);
        await page.locator('.suggest-widget.visible .monaco-list-row.focused .label-name').filter({ hasText: name }).first().waitFor();
        await page.keyboard.press('Enter');
        await page.waitForFunction(`window.monaco.editor.getEditors()[0].getValue().startsWith(${JSON.stringify(expected)})`);
      }

      const result = await page.evaluate<{ docs: string; signature: string; errors: number[] }>(`(async () => {
        const m = window.monaco;
        const model = m.editor.getEditors()[0].getModel();
        model.setValue(model.getValue() + "('bad')");
        const worker = await (await m.languages.typescript.getTypeScriptWorker())(model.uri);
        const file = model.uri.toString();
        const pos = model.getValue().lastIndexOf('StreamingBudget');
        const hover = await worker.getQuickInfoAtPosition(file, pos + 1);
        const help = await worker.getSignatureHelpItems(file, model.getValue().lastIndexOf('(') + 1, {});
        const errors = await worker.getSemanticDiagnostics(file);
        return { docs: hover.documentation.map(part => part.text).join(''), signature: help.items[0].parameters[0].name, errors: errors.map(error => error.code) };
      })()`);
      assert(result.docs.length > 0 && result.signature === 'limitBytes', 'missing hover or constructor signature');
      assert(result.errors.includes(2345) && !result.errors.includes(2307), 'incorrect streaming diagnostics');

      const collisions = await page.evaluate<string[]>(`(async () => {
        const m = window.monaco;
        const model = m.editor.getEditors()[0].getModel();
        const file = model.uri.toString();
        const lookup = async source => {
          model.setValue(source);
          const worker = await (await m.languages.typescript.getTypeScriptWorker())(model.uri);
          const items = await worker.getPackageSuggestions(file, source.length, 'Text', false);
          return items.filter(item => item.name === 'Text').map(item => item.source);
        };
        return [...await lookup('new Text'), ...await lookup('export {}; class Text {} new Text')];
      })()`);
      assert(
        collisions.join() === '@codexo/exojs/rendering',
        `DOM globals should allow imports and local declarations should hide them: ${collisions.join()}`,
      );

      const historical = await page.evaluate<string[]>(`(async () => {
        const m = window.monaco;
        const defaults = m.languages.typescript.typescriptDefaults;
        const root = 'file:///node_modules/@codexo/exojs/';
        defaults.setExtraLibs([
          { filePath: root + 'package.json', content: JSON.stringify({ types: './dist/esm/index.d.ts' }) },
          { filePath: root + 'dist/esm/index.d.ts', content: 'export declare class Sprite {}' },
          { filePath: root + 'pathfinding.d.ts', content: 'export declare class Pathfinder {}' },
        ]);
        const model = m.editor.createModel('new Sprit', 'typescript', m.Uri.parse('file:///examples/legacy/main.ts'));
        try {
          const worker = await (await m.languages.typescript.getTypeScriptWorker())(model.uri);
          const file = model.uri.toString();
          const symbols = await worker.getPackageSuggestions(file, 9, 'Sprit', false);
          const packages = await worker.getPackageSuggestions(file, 9, '@codexo/exojs/', true);
          return [...symbols, ...packages].map(item => item.source);
        } finally {
          model.dispose();
        }
      })()`);
      assert(historical.join(',') === '@codexo/exojs,@codexo/exojs/pathfinding', 'version switch leaked modern imports');
    } finally {
      await page.context().close();
    }
  });

  await check('file tabs preserve edits and run the entry while a helper is open', async () => {
    const session = await openPlayground(browser, origin, base, 'getting-started/hello-world');
    const { page } = session;
    let diagnostics: ReturnType<typeof playgroundDiagnostics> | undefined;
    page.on('dialog', dialog => void dialog.accept());

    try {
      diagnostics = watchPage(page);
      // Entry and helper edits execute only on Run in this manual-execution scenario.
      const previewOptions = page.locator('summary[aria-label="Preview options"]');
      await previewOptions.click();
      const autoRun = page.getByRole('checkbox', { name: 'Auto-run', exact: true });
      await autoRun.uncheck();
      await waitFor(
        () => autoRun.isChecked(),
        checked => !checked,
        'Auto-run disabled for manual file-tab checks',
      );
      await previewOptions.click();
      diagnostics.mark('auto-run-disabled');
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await diagnostics.observeEditor();
      const tabs = page.getByRole('tablist', { name: 'Project files' });
      const entry = tabs.getByRole('tab', { name: 'hello-world.ts', exact: true });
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
      await editorAction(page, 'Copy');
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
      await page.locator('summary[aria-label="Preview options"]').click();
      const popupPromise = page.context().waitForEvent('page');
      await page.getByRole('button', { name: 'Open preview in new tab', exact: true }).click();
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
      await editorAction(page, 'View compiled JavaScript');
      await page.waitForFunction("window.monaco.editor.getEditors()[0].getModel().uri.query === 'compiled-output'");
      diagnostics.mark('compiled-selected');
      assert(
        await page.evaluate("document.querySelector('iframe')?.contentWindow?.__fileTabRun === 'entry'"),
        'Viewing compiled output preserves the last explicitly run preview',
      );
      const runButton = page.getByRole('button', { name: 'Run', exact: true });
      await waitFor(
        () => runButton.isEnabled(),
        enabled => enabled,
        'Run on compiled output in manual mode',
      );
      assert(await runButton.isEnabled(), 'Run stays available on compiled output');
      await runButton.click();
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
      await waitFor(
        () => page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()'),
        source => !source.includes('__helperRun'),
        'Reset restores helper source',
      );
      await entry.click();
      assert(
        (await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()')).includes('__fileTabRun'),
        'Resetting the helper preserves the edited entry',
      );
      await resetProjectFile(page);
      await waitFor(
        () => page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()'),
        source => !source.includes('__fileTabRun'),
        'Resetting the entry restores its original source',
      );
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.waitForFunction(
        "document.querySelector('iframe')?.contentDocument?.querySelector('canvas') && !('__helperRun' in document.querySelector('iframe').contentWindow)",
      );
      await selectExample(page, 'filters/crt-scanlines');
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel()?.uri.path.includes('crt-scanlines')");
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
      await setOutputOpen(page, true);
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
      await setOutputOpen(page, true);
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
        const search = page.getByRole('combobox', { name: 'Search site', exact: true });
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
      await selectExample(page, 'tweens-animation/frame-animation');
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('frame-animation')");
      await page.goBack();
      await page.waitForFunction(restored);
      await page.goForward();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('frame-animation')");
      await page.goBack();
      await page.waitForFunction(restored);
      await page.reload();
      await page.waitForFunction(restored);
      await page.locator('[data-example-header] [data-status="saved"]').waitFor();
      assert(
        await page.evaluate("window.monaco.editor.getEditors()[0].getModel().uri.path.endsWith('/shared/runtime.ts')"),
        'Reload restores the selected helper',
      );
      await captureReliability(page, 'project-restored');
      const helper = await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()');
      assert(helper.includes('__draftHelper'), 'Reload restores the edited helper');
      const downloadPromise = page.waitForEvent('download');
      await editorAction(page, 'Export project');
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
      await page.locator('[data-example-header] [data-status="saved"]').waitFor();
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
        await page.goto(`${origin}${base}/playground/?version=current&example=getting-started/hello-world`);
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
      await page.locator('[data-example-header] [data-status="saved"]').waitFor();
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

  await check('reliability: deployed examples require no release registry or remote runtime', async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    watchPage(page);
    const acquisitions: string[] = [];
    await page.route(/https:\/\/(?:registry.npmjs.org|cdn.jsdelivr.net|raw.githubusercontent.com)\//, async route => {
      acquisitions.push(route.request().url());
      await route.abort();
    });

    try {
      await page.goto(`${origin + base}/playground/?version=current&example=getting-started/hello-world`);
      await page.waitForFunction("document.querySelector('iframe')?.contentDocument?.querySelector('canvas')");
      assert(acquisitions.length === 0, `the deployed Playground acquired remote version dependencies: ${acquisitions.join(', ')}`);
      assert((await page.getByRole('combobox', { name: /version/i }).count()) === 0, 'a version selector remains');
      assert((await page.getByRole('button', { name: 'Retry release list' }).count()) === 0, 'obsolete release acquisition UI remains');
    } finally {
      await context.close();
    }
  });

  await check('reliability: missing required types retry without losing source edits', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page);
    let broken = true;
    await page.route('**/vendor/exojs-assets/esm/index.d.ts', async route => {
      if (broken) {
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });

    try {
      await page.goto(`${origin}${base}/playground/?version=current&example=getting-started/hello-world`);
      await page.locator('[data-typings-status="error"]').waitFor();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await typeEditorText(page, '\n// retained through type retry');
      broken = false;
      await editorAction(page, 'Retry editor types');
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
      await page.goto(`${origin}${base}/playground/?version=current&example=getting-started/hello-world`);
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('await startExample')");
      await typeEditorText(page, '\n// memory-only working copy');
      await page.locator('[data-example-header] [data-status="unsaved"]').waitFor();
      await page
        .getByRole('alert')
        .filter({ hasText: 'Browser storage is full' })
        .getByRole('button', { name: 'Download recovery archive', exact: true })
        .waitFor({ state: 'visible' });
      await openExampleList(page);
      await selectExample(page, 'tweens-animation/frame-animation');
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('frame-animation')");
      await page.goBack();
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getValue().includes('memory-only working copy')");
      await page.locator('[data-example-header] [data-status="unsaved"]').waitFor();
      assert(
        (await page.locator('[data-example-header]').textContent())?.includes('Not saved'),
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
    const { page } = await openPlayground(browser, origin, base, 'tweens-animation/frame-animation');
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
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('frame-animation')");
      await selectExample(page, 'getting-started/hello-world');
      await waitFor(
        async () => delayed,
        count => count === 1,
        'the delayed authoritative source request',
      );
      await selectExample(page, 'tweens-animation/frame-animation');
      await page.waitForFunction("window.monaco?.editor.getEditors()[0]?.getModel().uri.path.includes('frame-animation')");
      const response = page.waitForResponse(url => url.url().includes('/hello-world.ts'));
      release();
      await response;
      await page.evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
      assert(page.url().includes('frame-animation'), 'Late source leaves the current route unchanged');
      assert(
        await page.evaluate("window.monaco.editor.getEditors()[0].getModel().uri.path.includes('frame-animation')"),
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

  await check('reliability: historical destinations stay explicit and recover only on deliberate navigation', async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    watchPage(page);
    const remote: string[] = [];
    await page.route(/https:\/\/(?:registry.npmjs.org|cdn.jsdelivr.net|raw.githubusercontent.com)\//, async route => {
      remote.push(route.request().url());
      await route.abort();
    });

    try {
      for (const version of ['unknown-version', '0.19.0']) {
        await page.goto(`${origin + base}/playground/#/${version}/getting-started/hello-world`);
        await page.getByRole('heading', { name: 'This Playground runs the deployed Engine' }).waitFor();
        assert(page.url().includes(version), 'historical URL was silently rewritten');
        assert((await page.locator('iframe').count()) === 0, 'historical source was run against the deployed runtime');
        assert(remote.length === 0, 'historical link acquired incompatible runtime dependencies');
        assert(
          (await page.getByRole('link', { name: 'Find the matching release artifact' }).count()) === 1,
          'matching artifact recovery is missing',
        );
        await page.getByRole('button', { name: 'Open this deployment instead' }).click();
        await page.waitForFunction("document.querySelector('iframe')?.contentDocument?.querySelector('canvas')");
        await page.goBack();
        await page.getByRole('heading', { name: 'This Playground runs the deployed Engine' }).waitFor();
      }

      await page.goto(`${origin + base}/playground/?version=current&example=unknown/not-an-example`);
      await page.getByRole('button', { name: 'Open starting example', exact: true }).waitFor();
      assert(page.url().includes('unknown'), 'unknown example URL was silently changed');
      assert((await page.locator('iframe').count()) === 0, 'unknown example silently started a different demo');
    } finally {
      await page.context().close();
    }
  });
};

/** The editor's go-to-end-of-document chord: macOS has no Control+End binding in the editor. */
const endOfDocumentKey = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

const galleryChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('gallery discovery, keyboard navigation, motion and responsive cards', async () => {
    const report = await runGalleryChecks(browser, `${origin}${base}/`, options.shots, {
      executablePath: options.browser === 'chromium' ? options['executable-path'] : undefined,
      browserArgsFile: options['browser-args-file'],
    });
    console.log(`[e2e] Gallery: ${report.checks.join('; ')}`);
    console.log(`[e2e] Gallery playback provenance: ${JSON.stringify(report.motionCapture)}`);
  });

  await check('gallery offers saved work and never browsing history', async () => {
    console.log(`[e2e] Saved work: ${(await runSavedWorkChecks(browser, `${origin}${base}/`)).join('; ')}`);
  });
};

const workspaceChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('workspace durable files, native TSX, diagnostics, assets and responsive editor', async () => {
    const report = await runWorkspaceChecks(browser, `${origin}${base}/`, options.shots);
    console.log(`[e2e] Workspace: ${report.checks.join('; ')}`);
  });
};

const guideChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('guide lessons, deep links, previews and sources', async () => {
    console.log(`[e2e] Guide: ${(await runGuideChecks(browser, `${origin}${base}/`)).join('; ')}`);
  });
};

const homeChecks = async (browser: Browser, origin: string, base: string): Promise<void> => {
  await check('homepage scene start, suspension, loss, recovery and play', async () => {
    const passed = await runHomeChecks(browser, `${origin}${base}/`, 'webgl2');
    console.log(`[e2e] Homepage: ${passed.length} checks`);
  });
};

const main = async (): Promise<void> => {
  const build = options.origin ? resolveSiteChannel(process.env) : readSiteBuildManifest(distDir);
  const base = build.basePath.replace(/\/$/, '');
  const { server, origin } = options.origin ? { server: null, origin: new URL(options.origin).origin } : await startServer(distDir, base);
  assert(['chromium', 'firefox'].includes(options.browser!), 'Unsupported browser');
  const extraBrowserArgs: unknown = options['browser-args-file'] ? JSON.parse(await readFile(options['browser-args-file'], 'utf8')) : [];
  assert(
    Array.isArray(extraBrowserArgs) && extraBrowserArgs.every(value => typeof value === 'string'),
    'Browser arguments must be a JSON string array',
  );
  const browser = await (options.browser === 'firefox'
    ? firefox.launch(automatedBrowserOptions('firefox', { headless: !options.headed, firefoxUserPrefs: { 'dom.webgpu.enabled': true } }))
    : chromium.launch(
        automatedBrowserOptions('chromium', {
          ...(options['executable-path'] ? { executablePath: options['executable-path'] } : { channel: 'chromium' }),
          headless: !options.headed,
          // Audio stays locked until a real gesture, as it does for a visitor.
          ignoreDefaultArgs: ['--autoplay-policy=no-user-gesture-required'],
          args: ['--autoplay-policy=user-gesture-required', '--enable-webgl', '--ignore-gpu-blocklist', ...extraBrowserArgs],
        }),
      ));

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
      guide: () => guideChecks(browser, origin, base),
      assets: async () => typecheckSnippets(await assetChecks(browser, origin, base)),
      home: () => homeChecks(browser, origin, base),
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
