import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type { Application } from '@codexo/exojs';
import type { Container, RenderNode } from '@codexo/exojs/rendering';
import type { Button, Label } from '@codexo/exojs/ui';
import { unzipSync } from 'fflate';
import type * as Monaco from 'monaco-editor';
import type { Browser, Frame, Page } from 'playwright';

import { importProjectArchive } from '../src/lib/project-archive.ts';
import {
  withWorkspaceSkeleton,
  workspaceSkeletonMarker,
  workspaceSkeletonPath,
  workspaceSkeletonSource,
} from './workspace-skeleton-fixture.ts';

type MonacoWindow = Window & { monaco?: typeof Monaco };

interface WorkspaceTypeScriptWorker {
  getEmitOutput(uri: string): Promise<{ outputFiles: Array<{ name: string; text: string }> }>;
  getSemanticDiagnostics(uri: string): Promise<Array<{ code: number }>>;
  getCompletionsAtPosition(uri: string, position: number): Promise<{ entries: Array<{ name: string }> } | undefined>;
}

interface TypeScriptLanguages {
  typescript: {
    getTypeScriptWorker(): Promise<(...uris: Monaco.Uri[]) => Promise<WorkspaceTypeScriptWorker>>;
  };
}

interface CounterPreview {
  __workspaceApp: Application;
  __workspaceCounter: { root: Container; label: Label; increment: Button; reset: Button };
}

export interface WorkspaceCheckReport {
  checks: string[];
  metrics: Record<string, number>;
}

const waitForEditor = async (page: Page): Promise<void> => {
  await page.locator('[data-project-editor]').waitFor();
  await page.waitForFunction(() => Boolean((window as MonacoWindow).monaco?.editor.getEditors()[0]?.getModel()));
  await page.locator('[data-typings-status="loading"]').waitFor({ state: 'detached', timeout: 60_000 });
};

const sourceText = (page: Page): Promise<string> => page.evaluate(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].getValue());

/** Input goes through the editor's public focus API and the browser's real keyboard events. */
const typeSource = async (page: Page, source: string): Promise<void> => {
  await page.evaluate(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].focus());
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(source);
};

const activePath = (page: Page): Promise<string> =>
  page.evaluate(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].getModel()!.uri.path);

const openExplorer = async (page: Page): Promise<void> => {
  const toggle = page.getByRole('button', { name: /^(Show|Hide) file explorer$/ });

  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
};

const editorAction = async (page: Page, name: string): Promise<void> => {
  await page.getByRole('button', { name: 'Editor options', exact: true }).click();
  await page.getByRole('menu', { name: 'Editor options', exact: true }).getByRole('menuitem', { name, exact: true }).click();
};

const explorerAction = async (page: Page, name: string): Promise<void> => {
  await page.getByRole('button', { name: 'File explorer actions', exact: true }).click();
  await page.getByRole('menu', { name: 'File explorer actions', exact: true }).getByRole('menuitem', { name, exact: true }).click();
};

const waitForSourceDiagnostics = async (page: Page, invalid: boolean): Promise<void> => {
  const deadline = Date.now() + 30_000;
  let codes: number[] = [];

  while (Date.now() < deadline) {
    codes = await page.evaluate(async () => {
      const api = (window as MonacoWindow).monaco!;
      const model = api.editor.getEditors()[0].getModel()!;
      const factory = await (api.languages as unknown as TypeScriptLanguages).typescript.getTypeScriptWorker();
      const worker = await factory(model.uri);

      return (await worker.getSemanticDiagnostics(model.uri.toString())).map(diagnostic => diagnostic.code);
    });

    if (invalid ? codes.includes(2322) : codes.length === 0) {
      return;
    }

    await page.waitForTimeout(100);
  }

  throw new Error(`Expected ${invalid ? 'TS2322' : 'valid source'} from the actual worker; received ${JSON.stringify(codes)}.`);
};

const runningFrame = async (page: Page): Promise<Frame> => {
  await page.waitForFunction(
    () => [...document.querySelectorAll('iframe')].some(frame => frame.contentDocument?.querySelector('canvas')),
    undefined,
    { timeout: 60_000 },
  );
  const frame = page.frames().find(candidate => candidate.url().includes('preview.html'));
  assert(frame, 'A compiled project must own a preview frame.');

  return frame;
};

const run = async (page: Page): Promise<void> => {
  const before = page
    .frames()
    .find(frame => frame.url().includes('preview.html'))
    ?.url();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.waitForFunction(
    previous =>
      [...document.querySelectorAll('iframe')].some(frame => frame.src !== previous && frame.contentDocument?.querySelector('canvas')),
    before,
    { timeout: 60_000 },
  );
};

/** Integrated durable-workspace checks, reusable by the existing Playground suite and local review capture. */
export const runWorkspaceChecks = async (browser: Browser, baseUrl: string, evidenceDir?: string): Promise<WorkspaceCheckReport> => {
  const report: WorkspaceCheckReport = { checks: [], metrics: {} };
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    ...(evidenceDir ? { recordVideo: { dir: join(evidenceDir, 'recording'), size: { width: 1440, height: 1000 } } } : {}),
  });
  context.setDefaultTimeout(30_000);
  context.setDefaultNavigationTimeout(60_000);
  const page = await context.newPage();
  const fatal: string[] = [];

  const passed = (check: string): void => {
    report.checks.push(check);
    console.log(`Workspace: ${check}`);
  };

  page.on('pageerror', error => fatal.push(error.message));

  const shots = async (name: string): Promise<void> => {
    if (evidenceDir) {
      await mkdir(evidenceDir, { recursive: true });
      await page.screenshot({ path: join(evidenceDir, `${name}.png`), fullPage: true });
    }
  };

  try {
    const initial = performance.now();
    await page.goto(new URL('playground/', baseUrl).href, { waitUntil: 'networkidle' });
    await page.locator('[data-gallery-example]').first().waitFor({ timeout: 60_000 });
    report.metrics.galleryReadyMs = performance.now() - initial;
    assert.equal(await page.locator('iframe').count(), 0, 'The gallery must not instantiate example runtimes.');
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    await page.getByRole('radio', { name: /Native ExoJS TSX/ }).check();
    const created = performance.now();
    await page.getByRole('button', { name: 'Create project', exact: true }).click();
    await waitForEditor(page);
    await runningFrame(page);
    report.metrics.projectReadyMs = performance.now() - created;
    const projectUrl = page.url();
    assert(projectUrl.includes('?project='), 'A project must have a resumable identity in its URL.');
    passed('Create and automatically run a real native ExoJS TSX project');
    const emitted = await page.evaluate(async () => {
      const api = (window as MonacoWindow).monaco!;
      const models = api.editor.getModels().filter(model => model.uri.path.includes('/projects/') && model.uri.path.endsWith('.tsx'));
      const factory = await (api.languages as unknown as TypeScriptLanguages).typescript.getTypeScriptWorker();
      const worker = await factory(...models.map(model => model.uri));

      return Promise.all(
        models.map(async model => ({
          source: (await worker.getEmitOutput(model.uri.toString())).outputFiles.map(file => file.text).join('\n'),
          diagnostics: (await worker.getSemanticDiagnostics(model.uri.toString())).map(diagnostic => diagnostic.code),
        })),
      );
    });
    assert.equal(emitted.length, 2);
    assert(
      emitted.every(
        file =>
          file.source.includes('@codexo/exojs/jsx-runtime') && !file.source.includes('react/jsx-runtime') && file.diagnostics.length === 0,
      ),
    );
    passed('The actual browser TypeScript worker emits native automatic JSX for both TSX modules');
    await shots('after-workspace-tsx');

    await openExplorer(page);
    const explorer = page.getByRole('navigation', { name: 'Project files' });
    const previewOptions = page.locator('summary[aria-label="Preview options"]');
    await previewOptions.click();
    await page.getByRole('checkbox', { name: 'Auto-run', exact: true }).uncheck();
    await previewOptions.click();

    const widgetFolder = explorer.getByRole('treeitem', { name: 'Folder src/widgets', exact: true });

    if ((await widgetFolder.getAttribute('aria-expanded')) === 'true') {
      await widgetFolder.click();
    }

    await explorerAction(page, 'New folder');
    await explorer.getByLabel('New folder path', { exact: true }).fill('src/widgets/empty');
    await explorer.getByRole('button', { name: 'Create', exact: true }).click();
    const createdFolder = explorer.getByRole('treeitem', { name: 'Folder src/widgets/empty', exact: true });
    await createdFolder.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-tree-path') === 'src/widgets/empty');
    assert.equal(await widgetFolder.getAttribute('aria-expanded'), 'true');
    assert.equal(await explorer.locator('[role="treeitem"][tabindex="0"]').count(), 1);
    passed('Creating a nested folder reveals its collapsed parent and retains a focused keyboard tree stop');

    await explorer.getByTitle('src/main.ts', { exact: true }).click();
    assert((await activePath(page)).endsWith('/src/main.ts'));
    const originalMain = await sourceText(page);
    await typeSource(page, `${originalMain}\nObject.assign(globalThis, { __workspaceApp: app });\n`);
    await run(page);
    const counterFrame = await runningFrame(page);
    await counterFrame.waitForFunction(() => (globalThis as unknown as CounterPreview).__workspaceApp?.state === 'running');
    await counterFrame.evaluate(async () => {
      const { Button, Label } = await import('@codexo/exojs/ui');
      const { Container } = await import('@codexo/exojs/rendering');
      const state = globalThis as unknown as CounterPreview;
      const nodes: RenderNode[] = [state.__workspaceApp.scenes.currentScene!.ui];

      for (const node of nodes) {
        if (node instanceof Container) {
          nodes.push(...node.children);
        }
      }

      const label = nodes.find((node): node is Label => node instanceof Label && node.text === 'Count: 0')!;
      const buttons = nodes.filter((node): node is Button => node instanceof Button);
      state.__workspaceCounter = {
        root: label.parent!,
        label,
        increment: buttons.find(button => button.label === 'Add one')!,
        reset: buttons.find(button => button.label === 'Reset')!,
      };
    });
    const counterState = () =>
      counterFrame.evaluate(async () => {
        const { Container } = await import('@codexo/exojs/rendering');
        const state = globalThis as unknown as CounterPreview;
        const nodes: RenderNode[] = [state.__workspaceApp.scenes.currentScene!.ui];

        for (const node of nodes) {
          if (node instanceof Container) {
            nodes.push(...node.children);
          }
        }

        const counter = state.__workspaceCounter;

        return {
          text: counter.label.text,
          resetVisible: counter.reset.visible,
          sameNodes: Object.values(counter).every(node => nodes.includes(node)),
        };
      });

    const pressCounter = async (control: 'increment' | 'reset'): Promise<void> => {
      await counterFrame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const hit = await counterFrame.evaluate(key => {
        const state = globalThis as unknown as CounterPreview;
        const bounds = state.__workspaceCounter[key].getBounds();

        return {
          x: (bounds.x + bounds.width / 2) / state.__workspaceApp.width,
          y: (bounds.y + bounds.height / 2) / state.__workspaceApp.height,
        };
      }, control);
      const canvas = await counterFrame.locator('canvas').boundingBox();
      assert(canvas, 'The native counter must have a visible canvas.');
      await page.mouse.move(canvas.x + hit.x * canvas.width, canvas.y + hit.y * canvas.height);
      await page.mouse.down();

      try {
        await counterFrame.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      } finally {
        await page.mouse.up();
      }
    };

    assert.deepEqual(await counterState(), { text: 'Count: 0', resetVisible: false, sameNodes: true });
    await pressCounter('increment');
    await counterFrame.waitForFunction(() => (globalThis as unknown as CounterPreview).__workspaceCounter.label.text === 'Count: 1');
    assert.deepEqual(await counterState(), { text: 'Count: 1', resetVisible: true, sameNodes: true });
    await pressCounter('reset');
    await counterFrame.waitForFunction(() => (globalThis as unknown as CounterPreview).__workspaceCounter.label.text === 'Count: 0');
    assert.deepEqual(await counterState(), { text: 'Count: 0', resetVisible: false, sameNodes: true });

    await explorer.getByTitle('src/widgets/Counter.tsx', { exact: true }).click();
    const validCounter = await sourceText(page);

    for (const invalidCounter of [
      validCounter.replace('visible={count.map(value => value !== 0)}', 'visible={count}'),
      validCounter.replace(
        '<Label text="Native ExoJS TSX"',
        '<Label ref={(node: Button) => console.info(node.label)} text="Native ExoJS TSX"',
      ),
    ]) {
      assert.notEqual(invalidCounter, validCounter, 'The fixture must change the native prop or ref contract.');
      await typeSource(page, invalidCounter);
      await waitForSourceDiagnostics(page, true);
      assert.equal((await runningFrame(page)).url(), counterFrame.url(), 'Type diagnostics must retain the valid native preview.');
      await typeSource(page, validCounter);
      await waitForSourceDiagnostics(page, false);
    }

    await explorer.getByTitle('src/main.ts', { exact: true }).click();
    await typeSource(page, originalMain);
    await run(page);
    passed('Current observable JSX updates existing text and visibility; invalid observable props and ref callbacks remain type errors');

    const entryFrame = await runningFrame(page);
    const entryFrameUrl = entryFrame.url();
    await entryFrame.evaluate(() => Reflect.set(globalThis, '__workspaceEntryToken', 'existing-runtime'));
    const entryCursor = { lineNumber: 4, column: 2 };
    const seededEntryCursor = await page.evaluate(position => {
      const editor = (window as MonacoWindow).monaco!.editor.getEditors()[0];
      editor.setPosition(position);
      Reflect.set(window, '__workspaceEntryModel', editor.getModel());

      return editor.getPosition();
    }, entryCursor);
    assert.deepEqual(seededEntryCursor, entryCursor, 'The entry-selection fixture must seed a valid cursor position.');

    for (const path of ['src/widgets/Counter.tsx', 'src/main.ts']) {
      await explorer.getByRole('button', { name: `Actions for ${path}`, exact: true }).click();
      await page.getByRole('menuitem', { name: 'Use as entry', exact: true }).click();
      await explorer.getByRole('treeitem', { name: `${path}, entry file`, exact: true }).waitFor();
      // Observe a complete debounce interval: entry selection must remain inert with Auto-run off.
      await page.waitForTimeout(900);
      assert(
        await page.evaluate(
          () => Reflect.get(window, '__workspaceEntryModel') === (window as MonacoWindow).monaco!.editor.getEditors()[0].getModel(),
        ),
        'Changing the entry file must preserve the live Monaco model.',
      );
      assert.deepEqual(
        await page.evaluate(() => {
          const position = (window as MonacoWindow).monaco!.editor.getEditors()[0].getPosition()!;

          return { line: position.lineNumber, column: position.column };
        }),
        { line: entryCursor.lineNumber, column: entryCursor.column },
        'Changing the entry file must preserve the cursor.',
      );
      assert.equal(entryFrame.url(), entryFrameUrl, 'Changing the entry file must retain the running preview URL.');
      assert.equal(await entryFrame.evaluate(() => Reflect.get(globalThis, '__workspaceEntryToken')), 'existing-runtime');
    }

    await run(page);
    assert.notEqual((await runningFrame(page)).url(), entryFrameUrl, 'An explicit Run must replace the preceding preview generation.');
    assert.equal(await (await runningFrame(page)).evaluate(() => Reflect.get(globalThis, '__workspaceEntryToken')), undefined);
    passed('Entry selection with Auto-run off preserves model, cursor and runtime until an explicit Run');

    await explorerAction(page, 'New file');
    await explorer.getByLabel('New file path').fill('src/widgets/message.ts');
    await explorer.getByRole('button', { name: 'Create', exact: true }).click();
    await page.waitForFunction(() =>
      (window as MonacoWindow).monaco?.editor.getEditors()[0]?.getModel()?.uri.path.endsWith('/src/widgets/message.ts'),
    );
    const moduleSource = "export const title = 'Workspace verified';\nconsole.info('workspace-module', title);\n";
    await page.evaluate(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].focus());
    await page.keyboard.press('Tab');
    assert.equal(await sourceText(page), '  ', 'New models must insert two spaces on Tab.');
    const typing = performance.now();
    await typeSource(page, moduleSource);
    await page.locator('[data-example-header] [data-status="saved"]').waitFor();
    report.metrics.editAndSaveMs = performance.now() - typing;
    await explorer.getByTitle('src/widgets/Counter.tsx', { exact: true }).click();
    const counter = await sourceText(page);
    await typeSource(page, `import { title } from './message';\n${counter.replace('text="Native ExoJS TSX"', 'text={title}')}`);
    await page.keyboard.press('ControlOrMeta+Enter');
    const tools = page.getByRole('region', { name: 'Developer tools', exact: true });
    const toolsToggle = tools.locator('button[aria-expanded]');

    if ((await toolsToggle.getAttribute('aria-expanded')) !== 'true') {
      await toolsToggle.click();
    }

    await page.getByRole('tab', { name: /^Console/ }).click();
    await page
      .getByRole('region', { name: 'Console', exact: true })
      .getByText(/workspace-module.*Workspace verified/)
      .waitFor({ timeout: 30_000 });
    passed('Create nested modules, edit with the keyboard, resolve relative imports and run with the shortcut');

    await explorer.getByTitle('src/widgets/message.ts', { exact: true }).click();
    report.metrics.errorRecoveryAtSeconds = (performance.now() - initial) / 1000;
    const validFrame = (await runningFrame(page)).url();
    await typeSource(page, "export const title = 'Workspace verified';\nconst broken = ;\n");
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('tab', { name: /^Console/ }).click();
    const problem = page.getByRole('button', { name: /message\.ts:2:/ }).first();
    await problem.waitFor({ timeout: 30_000 });
    await problem.click();
    await page.waitForFunction(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].getPosition()!.lineNumber === 2);
    assert((await activePath(page)).endsWith('/src/widgets/message.ts'));
    assert.equal(await page.evaluate(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].getPosition()!.lineNumber), 2);
    assert.equal((await runningFrame(page)).url(), validFrame, 'A syntax failure must retain the previous valid preview.');
    await shots('after-diagnostic-navigation');
    await typeSource(page, moduleSource);
    await run(page);
    passed('Syntax errors navigate to the correct file and line and retain the last valid preview');

    await explorerAction(page, 'New file');
    await explorer.getByLabel('New file path').fill(workspaceSkeletonPath);
    await explorer.getByRole('button', { name: 'Create', exact: true }).click();
    await page.waitForFunction(
      path => (window as MonacoWindow).monaco?.editor.getEditors()[0]?.getModel()?.uri.path.endsWith(`/${path}`),
      workspaceSkeletonPath,
    );
    await typeSource(page, workspaceSkeletonSource);
    const authoredSkeletonSource = await sourceText(page);
    // Monaco can change indentation and line endings; the archive check still uses the exact authored bytes.
    assert.equal(
      authoredSkeletonSource.replaceAll('\r\n', '\n').replace(/^[\t ]+/gm, ''),
      workspaceSkeletonSource.replace(/^[\t ]+/gm, ''),
      'Keyboard insertion must preserve skeleton helper content across indentation and line endings.',
    );
    await waitForSourceDiagnostics(page, false);
    await explorer.getByTitle('src/main.ts', { exact: true }).click();
    await typeSource(page, withWorkspaceSkeleton(originalMain));
    await waitForSourceDiagnostics(page, false);
    await run(page);
    const skeletonFrame = await runningFrame(page);
    await skeletonFrame.waitForFunction(() => Reflect.has(globalThis, '__workspaceSkeleton'));
    assert.deepEqual(await skeletonFrame.evaluate(() => Reflect.get(globalThis, '__workspaceSkeleton')), workspaceSkeletonMarker);
    await previewOptions.click();
    const standalonePromise = context.waitForEvent('page');
    await page.getByRole('button', { name: 'Open preview in new tab', exact: true }).click();
    const standalone = await standalonePromise;

    try {
      await standalone.waitForFunction(() => Reflect.has(globalThis, '__workspaceSkeleton'));
      assert.deepEqual(await standalone.evaluate(() => Reflect.get(globalThis, '__workspaceSkeleton')), workspaceSkeletonMarker);
      assert(await standalone.evaluate(() => window.opener === null), 'The skeleton project must retain standalone-tab isolation.');
    } finally {
      await standalone.close();
    }

    if ((await previewOptions.locator('..').getAttribute('open')) !== null) {
      await previewOptions.click();
    }

    passed('Monaco resolves both skeleton subpaths through a relative module and preview and standalone tabs execute its native rig');

    const media = resolve(import.meta.dirname, '../dist/vendor/exojs-assets/media/images/space-ship-blue.png');
    const chooser = page.waitForEvent('filechooser');
    await explorerAction(page, 'Import files');
    await (await chooser).setFiles(media);
    await explorer.getByTitle('public/assets/space-ship-blue.png', { exact: true }).waitFor();
    await explorer.getByTitle('src/main.ts', { exact: true }).click();
    const main = await sourceText(page);
    const catalogSource = `${main}\nimport { assets } from '@codexo/exojs-assets';\nconst ship = assets.textures.ship;\nconsole.info('catalog-ship', ship.type);\n`;
    await typeSource(page, catalogSource);
    await waitForSourceDiagnostics(page, false);
    const groups = await page.evaluate(async () => {
      const api = (window as MonacoWindow).monaco!;
      const model = api.editor.getEditors()[0].getModel()!;
      const workerFactory = await (api.languages as unknown as TypeScriptLanguages).typescript.getTypeScriptWorker();
      const worker = await workerFactory(model.uri);
      const position = model.getValue().indexOf('assets.textures.ship') + 'assets.'.length;

      return (await worker.getCompletionsAtPosition(model.uri.toString(), position))?.entries.map(entry => entry.name) ?? [];
    });
    assert(
      groups.includes('textures') && groups.includes('tilemaps') && groups.includes('videos'),
      `Asset categories: ${groups.join(', ')}`,
    );
    await page.evaluate(() => {
      const editor = (window as MonacoWindow).monaco!.editor.getEditors()[0];
      const model = editor.getModel()!;
      editor.setPosition(model.getPositionAt(model.getValue().indexOf('assets.textures.ship') + 'assets.textures.sh'.length));
      editor.setScrollLeft(0);
      editor.focus();
      editor.trigger('keyboard', 'editor.action.showHover', {});
    });
    await page.getByRole('img', { name: 'Ship', exact: true }).waitFor();
    await shots('catalog-hover');
    await page.keyboard.press('Escape');
    passed('Monaco completes typed asset categories and shows the catalog thumbnail on hover');

    await typeSource(
      page,
      `${catalogSource}\nconst localImage = new URL('/assets/space-ship-blue.png', import.meta.url);\nconsole.info('local-asset-bytes', (await (await fetch(localImage)).blob()).size);\n`,
    );
    await run(page);
    await page.getByRole('tab', { name: /^Console/ }).click();
    await page
      .getByRole('region', { name: 'Console', exact: true })
      .getByText(/local-asset-bytes.*2698/)
      .waitFor();
    await editorAction(page, 'Insert asset');
    await page.getByRole('combobox', { name: 'Find asset' }).fill('spaceShipBlue');
    await page.getByRole('option', { name: /spaceShipBlue/ }).click();
    await page.getByRole('img', { name: 'Space Ship Blue', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: /^Assets/ }).click();
    await page.getByRole('img', { name: 'public/assets/space-ship-blue.png', exact: true }).waitFor();
    passed('Import and execute local media references and inspect actual catalog and local asset previews');

    page.once('dialog', dialog => void dialog.accept('Workspace regression project'));
    await editorAction(page, 'Rename project...');
    await page.getByRole('heading', { name: 'Workspace regression project', exact: true }).waitFor();
    await page.locator('[data-example-header] [data-status="saved"]').waitFor();
    const downloaded = page.waitForEvent('download');
    await editorAction(page, 'Export project');
    const archivePath = await (await downloaded).path();
    assert(archivePath, 'Export must provide a complete downloadable project.');
    const archiveBytes = new Uint8Array(await readFile(archivePath));
    const exported = unzipSync(archiveBytes);
    assert(exported['vendor/asset-media/images/ship.png'], 'The export should include the referenced catalog sprite.');
    assert(!exported['vendor/asset-media/video/high-res.mp4'], 'The export should omit unreferenced catalog media.');
    const archive = await importProjectArchive(new Blob([archiveBytes]));
    assert.equal(archive.files['src/widgets/message.ts'].kind, 'text');
    assert.equal(archive.files['public/assets/space-ship-blue.png'].kind, 'asset');
    const skeletonModule = archive.files[workspaceSkeletonPath];
    assert(skeletonModule.kind === 'text');
    assert.equal(
      skeletonModule.content,
      authoredSkeletonSource,
      'The project archive must preserve the exact editor-authored skeleton helper.',
    );
    const skeletonEntry = archive.files['src/main.ts'];
    assert.equal(skeletonEntry.kind, 'text');
    assert(skeletonEntry.kind === 'text' && skeletonEntry.content.includes("import { createWorkspaceSkeleton } from './rigs/hero';"));
    assert.equal(archive.name, 'Workspace regression project');
    passed('Export a reimportable project archive with all editable files, local media and the selected catalog sprite');

    await explorer.getByTitle('src/widgets/Counter.tsx', { exact: true }).click();
    await page.evaluate(() => {
      const editor = (window as MonacoWindow).monaco!.editor.getEditors()[0];
      editor.setPosition({ lineNumber: 7, column: 3 });
      editor.revealLineInCenter(7);
    });
    await page.locator('[data-example-header] [data-status="saved"]').waitFor();
    // Language workers can keep fetching declarations after the document is ready.
    // Wait for the restored editor model and typings below.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForEditor(page);
    await page.getByRole('heading', { name: 'Workspace regression project', exact: true }).waitFor();
    assert((await activePath(page)).endsWith('/src/widgets/Counter.tsx'));
    assert((await sourceText(page)).includes("import { title } from './message';"));
    assert.equal(await page.locator('iframe').count(), 0, 'Resuming a project must wait for an explicit Run.');
    await run(page);
    const resumedFrame = await runningFrame(page);
    await resumedFrame.waitForFunction(() => Reflect.has(globalThis, '__workspaceSkeleton'));
    assert.deepEqual(await resumedFrame.evaluate(() => Reflect.get(globalThis, '__workspaceSkeleton')), workspaceSkeletonMarker);
    passed('Reload restores project identity, files, active file and editor state without executing imported or resumed code');

    await page.getByRole('button', { name: 'Hide file explorer', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-project-editor][data-compact="true"]').waitFor();
    const compactSource = await sourceText(page);
    const naturalHeight = () =>
      page.evaluate(() => {
        const editor = (window as MonacoWindow).monaco!.editor.getEditors()[0];
        const host = document.querySelector('[data-editor-host]')!.getBoundingClientRect();

        return { host: host.height, content: editor.getContentHeight() };
      });
    const beforeGrowth = await naturalHeight();
    assert(Math.abs(beforeGrowth.host - Math.max(90, beforeGrowth.content)) <= 1, 'Compact editor must fit its content.');
    await typeSource(page, `${compactSource}${'\n'.repeat(80)}`);
    await page.waitForFunction(
      height => document.querySelector('[data-editor-host]')!.getBoundingClientRect().height > height + 1000,
      beforeGrowth.host,
    );
    await typeSource(page, compactSource);
    await page.waitForFunction(
      height => Math.abs(document.querySelector('[data-editor-host]')!.getBoundingClientRect().height - height) <= 1,
      beforeGrowth.host,
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
      false,
      'The mobile page must not overflow horizontally.',
    );
    await page.locator('[data-project-editor]').scrollIntoViewIfNeeded();
    await shots('after-mobile-code');
    await page.evaluate(() => window.scrollTo(0, 0));
    await shots('after-mobile-preview');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('button', { name: 'Use light theme' }).click();
    await shots('after-workspace-light');
    await page.getByRole('button', { name: 'Use dark theme' }).click();
    await shots('after-workspace-dark');
    passed('Desktop and mobile layouts, natural editor growth and shrinkage, and light/dark theme transitions remain usable');
    assert.deepEqual(fatal, [], 'The workspace must not produce uncaught shell errors.');

    if (evidenceDir) {
      await writeFile(join(evidenceDir, 'workspace-checks.json'), JSON.stringify(report, null, 2));
    }

    return report;
  } catch (error) {
    if (evidenceDir) {
      await mkdir(evidenceDir, { recursive: true });
      await page.screenshot({ path: join(evidenceDir, 'workspace-failure.png'), fullPage: true }).catch(() => undefined);
      await writeFile(
        join(evidenceDir, 'workspace-failure.json'),
        JSON.stringify({ ...report, error: String(error), fatal, url: page.url() }, null, 2),
      );
    }

    throw error;
  } finally {
    await context.close();

    if (evidenceDir) {
      await page.video()?.saveAs(join(evidenceDir, 'workspace-session.webm'));
    }
  }
};
