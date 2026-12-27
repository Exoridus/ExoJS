import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type * as Monaco from 'monaco-editor';
import type { Browser, Frame, Page } from 'playwright';

import { exportProjectArchive } from '../src/lib/project-archive';
import { createProject } from '../src/lib/project-files';

type MonacoWindow = Window & { monaco?: typeof Monaco };

type Check = (name: string, run: () => Promise<void>) => Promise<void>;

const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) {
    throw new Error(message);
  }
};

const ready = async (page: Page, url: string): Promise<Frame> => {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction('window.monaco?.editor.getEditors()[0]?.getModel()', undefined, { timeout: 60_000 });
  await page.waitForFunction(
    "document.querySelector('iframe[title^=\"Live demo:\"]')?.contentDocument?.querySelector('canvas')",
    undefined,
    {
      timeout: 60_000,
    },
  );

  const frame = page.frames().find(candidate => candidate.url().includes('preview.html'))!;
  await frame.waitForFunction("['active','fallback'].includes(window.__EXAMPLE_RENDERER_STATUS__?.phase)", undefined, { timeout: 60_000 });
  await page.locator('[data-run-status="updated"]').waitFor({ state: 'attached', timeout: 60_000 });
  await frame.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

  return frame;
};

const choosePresentation = async (page: Page, name: string): Promise<void> => {
  const summary = page.locator('summary[aria-label="Preview options"]');
  await summary.click();
  await page.getByRole('button', { name, exact: true }).click();

  if (await summary.isVisible()) {
    await summary.press('Escape');
  }
};

const settle = (page: Page): Promise<void> =>
  page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

const capture = async (page: Page, directory: string | undefined, name: string): Promise<void> => {
  if (directory) {
    await mkdir(directory, { recursive: true });
    await page.screenshot({ path: join(directory, `${name}.png`) });
  }
};

const sourceState = (page: Page): Promise<string> =>
  page.evaluate<string>(
    'JSON.stringify((() => { const e=window.monaco.editor.getEditors()[0]; return {value:e.getValue(),model:e.getModel().uri.toString(),position:e.getPosition()}; })())',
  );

const canvasGeometry = (page: Page) =>
  page.locator('iframe[title^="Live demo:"]').evaluate(element => {
    const iframe = element as HTMLIFrameElement;
    const box = iframe.getBoundingClientRect();
    const canvas = iframe.contentDocument!.querySelector('canvas')!;
    const actual = canvas.getBoundingClientRect();

    return {
      width: box.width,
      height: box.height,
      innerWidth: iframe.contentWindow!.innerWidth,
      innerHeight: iframe.contentWindow!.innerHeight,
      transform: getComputedStyle(iframe).transform,
      canvasWidth: actual.width,
      canvasHeight: actual.height,
      backingWidth: canvas.width,
      backingHeight: canvas.height,
    };
  });

/** Real presentation changes retain one iframe, canvas owner and application. */
export const runPresentationChecks = async (browser: Browser, baseUrl: string, check: Check, shots?: string): Promise<void> => {
  const exampleUrl = `${baseUrl}playground/#/current/getting-started/hello-world`;

  for (const theme of ['light', 'dark']) {
    await check(`experience: default desktop workspace and compact navigation in ${theme}`, async () => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      await context.addInitScript(value => {
        try {
          localStorage.setItem('exo-theme', value);
        } catch {
          // Initial about:blank frames do not yet have an origin's storage.
        }
      }, theme);
      const page = await context.newPage();

      try {
        const frame = await ready(page, exampleUrl);
        const code = (await page.locator('#playground-code').boundingBox())!;
        const preview = (await page.locator('#playground-demo').boundingBox())!;
        const tools = (await page.getByRole('region', { name: 'Developer tools', exact: true }).boundingBox())!;
        assert(code.x < preview.x && Math.abs(code.y - preview.y) < 3, 'desktop does not default to side-by-side editor then preview');
        assert(tools.y >= preview.y + preview.height - 2, 'Console is not under the preview');
        assert((await page.getByRole('combobox', { name: /version/i }).count()) === 0, 'a runtime version selector remains');
        assert((await page.getByRole('searchbox').count()) === 0, 'a duplicate local search field remains');
        assert((await page.locator('[data-example-header]').boundingBox())!.height <= 48, 'the workspace title is not compact');
        assert((await page.getByRole('button', { name: 'Show file explorer' }).count()) === 1, 'Explorer should begin collapsed');

        await capture(page, shots, `desktop-${theme}`);
        const original = frame.url();
        await frame.evaluate('window.__presentationCanvas = document.querySelector("canvas");');
        await choosePresentation(page, 'Stacked layout');
        const stackedCode = (await page.locator('#playground-code').boundingBox())!;
        const stackedPreview = (await page.locator('#playground-demo').boundingBox())!;
        assert(stackedCode.y > stackedPreview.y, 'optional stacked layout does not place source below the preview');
        await choosePresentation(page, 'Side-by-side layout');
        await page.getByRole('separator', { name: 'Resize preview and editor' }).focus();
        await page.keyboard.press('ArrowRight');
        await settle(page);
        assert(
          frame.url() === original && (await frame.evaluate('window.__presentationCanvas === document.querySelector("canvas")')),
          'layout resize replaced the preview runtime',
        );
        const geometry = await canvasGeometry(page);
        assert(geometry.transform === 'none', 'the iframe is resampled through a CSS transform');
        assert(Math.abs(geometry.width - geometry.innerWidth) <= 1, 'iframe viewport differs from its displayed width');
        assert(Math.abs(geometry.height - geometry.innerHeight) <= 1, 'iframe viewport differs from its displayed height');

        const navigation = page.locator('#playground-navigation');
        const projectId = await page.locator('[data-project-id]').getAttribute('data-project-id');
        assert(projectId, 'the example workspace has no durable identity');
        const next = navigation.locator('a[href*="#/current/"]:not([aria-current="page"])').first();
        const destination = await next.getAttribute('href');
        assert(destination, 'a direct example destination is missing');

        const leaveAndReturn = async (expectedStatus: string, expectedText: string): Promise<void> => {
          await next.click();
          await page.waitForURL(url => url.hash === new URL(destination, page.url()).hash);
          await page.goBack();
          await page.waitForURL(/hello-world/);
          // Do not wait for a save or the intervening example before going Back:
          // that would hide the acquisition/session handoff race this exercises.
          await page.waitForFunction(
            ([expectedId, wantedStatus, wantedText]) => {
              const status = document.querySelector('[data-example-header] [data-status]')?.getAttribute('data-status');

              if (status === 'conflict') {
                throw new Error('Rapid example navigation created a conflict without another tab.');
              }

              const iframe = document.querySelector<HTMLIFrameElement>('iframe[title^="Live demo:"]');

              return (
                status === wantedStatus &&
                document.querySelector('[data-project-id]')?.getAttribute('data-project-id') === expectedId &&
                (window as MonacoWindow).monaco?.editor.getEditors()[0]?.getValue().includes(wantedText!) &&
                document.querySelector('[data-run-status="updated"]') !== null &&
                Boolean(iframe?.contentDocument?.querySelector('canvas'))
              );
            },
            [projectId, expectedStatus, expectedText],
            { timeout: 60_000 },
          );
        };

        await leaveAndReturn('pristine', '@codexo/exojs');
        await page.evaluate(() => {
          const editor = (window as MonacoWindow).monaco!.editor.getEditors()[0]!;
          editor.setPosition({ lineNumber: 1, column: 1 });
          editor.focus();
        });
        await page.keyboard.insertText('// kept while leaving\n');
        await leaveAndReturn('saved', '// kept while leaving');

        await page.getByRole('button', { name: 'Toggle example navigation', exact: true }).click();
        assert(!(await navigation.isVisible()), 'example navigation did not collapse');
        await page.getByRole('button', { name: 'Toggle example navigation', exact: true }).click();
        await capture(page, shots, `example-navigation-${theme}`);
      } finally {
        await context.close();
      }
    });
  }

  for (const width of [320, 390]) {
    await check(`experience: mobile natural flow, sticky, floating and drawer at ${width}`, async () => {
      const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, deviceScaleFactor: 2 });
      const page = await context.newPage();

      try {
        const frame = await ready(page, exampleUrl);
        await frame.evaluate('window.__presentationCanvas = document.querySelector("canvas"); window.__presentationToken = Math.random();');
        const token = await frame.evaluate('window.__presentationToken');
        const generation = frame.url();
        const surface = (await page.locator('[data-preview-surface]').boundingBox())!;
        assert(surface.x === 0 && Math.abs(surface.width - width) <= 1, 'mobile preview does not use the available full width');
        assert(Math.abs(surface.height - (width * 9) / 16) <= 2, 'mobile preview does not use its default 16:9 surface');
        const editor = (await page.locator('#playground-code').boundingBox())!;
        assert(editor.y >= surface.y + surface.height, 'editor is not in the natural flow below the preview');
        assert((await page.getByRole('tab', { name: /^(Demo|Code)$/ }).count()) === 0, 'mobile still requires view switching');
        assert(
          (await page.locator('[data-tools-docked]').getAttribute('data-tools-docked')) === 'false',
          'Console is permanently docked before scrolling',
        );
        await capture(page, shots, `mobile-${width}-initial`);
        await page.getByRole('button', { name: 'Expand preview', exact: true }).click();
        const restore = page.getByRole('button', { name: 'Restore preview size', exact: true });
        assert(
          await restore.evaluate(button => {
            const box = button.getBoundingClientRect();
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);

            return hit !== null && button.contains(hit);
          }),
          'normal page chrome covers the expanded preview close control',
        );
        await frame.locator('canvas').focus();
        await page.keyboard.press('Escape');
        await page.locator('#playground-demo[data-expanded="false"]').waitFor();

        await page.locator('summary[aria-label="Preview options"]').click();
        await page.getByRole('checkbox', { name: 'Auto-run' }).uncheck();
        await page.locator('summary[aria-label="Preview options"]').press('Escape');
        const originalSource = await page.evaluate<string>('window.monaco.editor.getEditors()[0].getValue()');
        await page.evaluate(
          `window.monaco.editor.getEditors()[0].getModel().setValue(${JSON.stringify(
            `${originalSource}\n${'// Long source line\n'.repeat(150)}`,
          )})`,
        );
        await page.waitForTimeout(1000);
        await page.evaluate(() => window.scrollTo(0, 650));
        await settle(page);
        const sticky = (await page.locator('#playground-demo').boundingBox())!;
        assert(Math.abs(sticky.y) <= 2, 'sticky preview is not attached to the visible top');
        assert(
          (await page.locator('[data-tools-docked]').getAttribute('data-tools-docked')) === 'true',
          'Console did not dock after its origin passed',
        );
        assert((await page.locator('[data-editor-host]').boundingBox())!.height > 2000, 'mobile editor is constrained to the viewport');
        const options = await page.evaluate<{
          tabSize: number;
          indentSize: number;
          scrollLeft: number;
          decorations: number;
          lineNumbers: number;
          wrap: string;
        }>(
          '(() => {const e=window.monaco.editor.getEditors()[0],o=e.getModel().getOptions(),E=window.monaco.editor.EditorOption;return {tabSize:o.tabSize,indentSize:o.indentSize,scrollLeft:e.getScrollLeft(),decorations:e.getOption(E.lineDecorationsWidth),lineNumbers:e.getOption(E.lineNumbersMinChars),wrap:e.getOption(E.wordWrap)};})()',
        );
        assert(
          options.tabSize === 2 && options.indentSize === 2 && options.scrollLeft === 0,
          'mobile model indentation or initial horizontal position is wrong',
        );
        assert(
          options.decorations <= 6 && options.lineNumbers <= 3 && options.wrap === 'off',
          'mobile gutter or horizontal scrolling is wrong',
        );
        await capture(page, shots, `mobile-${width}-sticky`);

        await choosePresentation(page, 'Floating preview');
        await settle(page);
        const floating = page.locator('#playground-demo[data-floating="true"]');
        await floating.waitFor();
        const beforeDrag = (await floating.boundingBox())!;
        await floating.hover();
        const handle = page.getByRole('button', { name: 'Move floating preview' });
        const drag = (await handle.boundingBox())!;
        await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
        await page.mouse.down();
        await page.mouse.move(20, 90, { steps: 12 });
        await page.mouse.up();
        await settle(page);
        const moved = (await floating.boundingBox())!;
        assert(moved.x >= 0 && moved.y >= 0 && moved.x + moved.width <= width + 1, 'floating drag escaped viewport bounds');
        assert(
          Math.abs(moved.x - beforeDrag.x) + Math.abs(moved.y - beforeDrag.y) > 20,
          'the floating drag handle did not move the preview',
        );
        await floating.hover();
        await page.getByRole('button', { name: 'Stow floating preview' }).click();
        await page.getByRole('button', { name: 'Restore floating preview' }).click();
        await page.mouse.move(width - 1, 843);
        await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
        await page.waitForTimeout(3400);
        await capture(page, shots, `mobile-${width}-floating`);

        await floating.hover();
        await page.getByRole('button', { name: 'Expand preview' }).click();
        await page.locator('#playground-demo[data-expanded="true"]').waitFor();
        await page.getByRole('button', { name: 'Restore preview size' }).click();
        await floating.hover();
        await page.getByRole('button', { name: 'Return preview inline' }).click();
        await page.locator('[data-preview-mode="inline"]').waitFor();
        assert(
          frame.url() === generation && (await frame.evaluate('window.__presentationToken')) === token,
          'presentation changes reloaded the iframe',
        );
        assert(
          await frame.evaluate('window.__presentationCanvas === document.querySelector("canvas")'),
          'presentation changes created another canvas',
        );

        await page.evaluate(() => window.scrollTo(0, 900));
        const consoleToggle = page.getByRole('region', { name: 'Developer tools', exact: true }).locator('button[aria-expanded]');
        await consoleToggle.click();
        await page.getByRole('region', { name: 'Console messages', exact: true }).waitFor();
        await page.evaluate(
          'window.monaco.editor.getEditors()[0].setPosition({lineNumber:60,column:1}); window.monaco.editor.getEditors()[0].focus()',
        );
        await settle(page);
        await page.evaluate(() => window.scrollTo(0, 1300));
        await settle(page);
        const position = await page.evaluate(() => scrollY);
        await frame.evaluate("for(let i=0;i<80;i++) console.warn('DRAWER_LOG_' + i)");
        await page.waitForTimeout(150);
        assert(Math.abs((await page.evaluate(() => scrollY)) - position) <= 1, 'incoming logs scrolled the source');
        assert(await page.evaluate('window.monaco.editor.getEditors()[0].hasTextFocus()'), 'Console logs stole editor focus');
        assert((await page.locator('[aria-modal="true"]:visible').count()) === 0, 'Console opens a modal drawer');
        await capture(page, shots, `mobile-${width}-drawer`);
        await consoleToggle.click();
        assert(Math.abs((await page.evaluate(() => scrollY)) - position) <= 1, 'collapsing Console changed the code location');
        assert(!(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)), 'mobile page scrolls horizontally');

        await page.evaluate(() => window.scrollTo(0, 0));
        await choosePresentation(page, 'Sticky preview');
        // Layout-viewport resizing is also used by mobile browsers with a software keyboard.
        await page.setViewportSize({ width, height: 360 });
        await settle(page);
        await page.locator('[data-preview-mode="inline"]').waitFor();
        await choosePresentation(page, 'Floating preview');
        await settle(page);
        const state = await sourceState(page);
        await page.setViewportSize({ width: 844, height: width });
        await settle(page);
        await page.locator('#playground-demo[data-floating="true"]').waitFor();
        const landscape = (await floating.boundingBox())!;
        assert(landscape.y >= 0 && landscape.y + landscape.height <= width, 'floating preview escaped the rotated visible viewport');
        assert(frame.url() === generation, 'rotation restarted the preview runtime');
        await capture(page, shots, `mobile-${width}-landscape-floating`);
        assert((await sourceState(page)) === state, 'orientation or viewport resizing changed the source or cursor');
        const geometry = await canvasGeometry(page);
        assert(
          geometry.transform === 'none' && Math.abs(geometry.width - geometry.innerWidth) <= 1,
          'orientation reintroduced iframe CSS scaling',
        );
      } finally {
        await context.close();
      }
    });
  }

  await check('experience: import failures remain visible and incompatible source cannot be reset', async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();

    try {
      const frame = await ready(page, exampleUrl);
      const source = await sourceState(page);
      const generation = frame.url();
      await page.getByRole('button', { name: 'Editor options', exact: true }).click();
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('menuitem', { name: 'Import project...', exact: true }).click();
      await (await chooser).setFiles({ name: 'invalid.zip', mimeType: 'application/zip', buffer: Buffer.from('not a valid ZIP archive') });
      await page
        .getByRole('status')
        .filter({ hasText: /archive|zip/i })
        .first()
        .waitFor();
      assert((await sourceState(page)) === source && frame.url() === generation, 'failed import replaced the working source or runtime');
      await page.getByRole('button', { name: 'Dismiss', exact: true }).click();

      const previous = createProject({
        name: 'Preserved previous build',
        engine: { versionId: 'current', packageVersion: '0.21.0', sourceSha: '1111111111111111111111111111111111111111' },
        entryPath: 'getting-started/hello-world.ts',
        files: { 'getting-started/hello-world.ts': { kind: 'text', content: "console.log('ORIGINAL_PREVIOUS_BUILD');" } },
      });
      previous.origin = { examplePath: 'getting-started/hello-world.js' };
      const archive = await exportProjectArchive(previous, { recoveryOnly: true });
      await page.getByRole('button', { name: 'Editor options', exact: true }).click();
      const archiveChooser = page.waitForEvent('filechooser');
      await page.getByRole('menuitem', { name: 'Import project...', exact: true }).click();
      await (
        await archiveChooser
      ).setFiles({ name: 'previous-build.zip', mimeType: 'application/zip', buffer: Buffer.from(await archive.arrayBuffer()) });
      await page.getByRole('button', { name: 'Copy for this build', exact: true }).waitFor();
      await page.waitForFunction("window.monaco.editor.getEditors()[0]?.getValue().includes('ORIGINAL_PREVIOUS_BUILD')");
      assert((await page.locator('iframe').count()) === 0, 'an incompatible archive executed automatically');
      await page.getByRole('button', { name: 'Editor options', exact: true }).click();
      assert(
        await page.getByRole('menuitem', { name: 'Reset file', exact: true }).isDisabled(),
        'Reset can overwrite the incompatible original',
      );
      assert(
        await page.getByRole('button', { name: 'Run', exact: true }).isDisabled(),
        'incompatible source can execute against this deployment',
      );
      await capture(page, shots, 'incompatible-source-preserved');
    } finally {
      await context.close();
    }
  });
};
