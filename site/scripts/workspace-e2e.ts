import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import type * as Monaco from 'monaco-editor';
import type { Browser, Frame, Page } from 'playwright';

import { importProjectArchive } from '../src/lib/project-archive.ts';

type MonacoWindow = Window & { monaco?: typeof Monaco };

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
    await page.goto(new URL('en/playground/', baseUrl).href, { waitUntil: 'networkidle' });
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
      const factory = await (
        api.languages as unknown as {
          typescript: {
            getTypeScriptWorker(): Promise<
              (
                ...uris: Array<import('monaco-editor').Uri>
              ) => Promise<{ getEmitOutput(uri: string): Promise<{ outputFiles: Array<{ name: string; text: string }> }> }>
            >;
          };
        }
      ).typescript.getTypeScriptWorker();
      const worker = await factory(...models.map(model => model.uri));

      return Promise.all(
        models.map(async model => (await worker.getEmitOutput(model.uri.toString())).outputFiles.map(file => file.text).join('\n')),
      );
    });
    assert.equal(emitted.length, 2);
    assert(emitted.every(source => source.includes('@codexo/exojs/jsx-runtime') && !source.includes('react/jsx-runtime')));
    passed('The actual browser TypeScript worker emits native automatic JSX for both TSX modules');
    await shots('after-workspace-tsx');

    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const explorer = page.getByRole('navigation', { name: 'Project files' });
    await explorer.getByRole('button', { name: 'New file', exact: true }).click();
    await explorer.getByLabel('Project path').fill('src/widgets/message.ts');
    await explorer.getByRole('button', { name: 'Create', exact: true }).click();
    await page.waitForFunction(() =>
      (window as MonacoWindow).monaco?.editor.getEditors()[0]?.getModel()?.uri.path.endsWith('/src/widgets/message.ts'),
    );
    const moduleSource = "export const title = 'Workspace verified';\nconsole.info('workspace-module', title);\n";
    const typing = performance.now();
    await typeSource(page, moduleSource);
    await page.getByRole('status').filter({ hasText: 'Saved in this browser' }).waitFor();
    report.metrics.editAndSaveMs = performance.now() - typing;
    await explorer.getByRole('button', { name: 'Counter.tsx', exact: true }).click();
    const counter = await sourceText(page);
    await typeSource(page, `import { title } from './message';\n${counter.replace('text="Native ExoJS TSX"', 'text={title}')}`);
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.getByRole('tab', { name: /^Console/ }).click();
    await page
      .getByLabel('Preview output')
      .getByText(/workspace-module.*Workspace verified/)
      .waitFor({ timeout: 30_000 });
    passed('Create nested modules, edit with the keyboard, resolve relative imports and run with the shortcut');

    await explorer.getByRole('button', { name: 'message.ts', exact: true }).click();
    report.metrics.errorRecoveryAtSeconds = (performance.now() - initial) / 1000;
    const validFrame = (await runningFrame(page)).url();
    await typeSource(page, "export const title = 'Workspace verified';\nconst broken = ;\n");
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('tab', { name: /^Problems/ }).click();
    const problem = page.getByRole('button', { name: /message\.ts:2:/ }).first();
    await problem.waitFor({ timeout: 30_000 });
    await problem.click();
    await page.waitForFunction(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].getPosition()!.lineNumber === 2);
    assert((await activePath(page)).endsWith('/src/widgets/message.ts'));
    assert.equal(await page.evaluate(() => (window as MonacoWindow).monaco!.editor.getEditors()[0].getPosition()!.lineNumber), 2);
    assert.equal((await runningFrame(page)).url(), validFrame, 'A syntax failure must retain the previous valid preview.');
    await shots('after-problems-navigation');
    await typeSource(page, moduleSource);
    await run(page);
    passed('Syntax errors navigate to the correct file and line and retain the last valid preview');

    const media = resolve(import.meta.dirname, '../public/vendor/exojs-demo-assets/media/images/space-ship-blue.png');
    const chooser = page.waitForEvent('filechooser');
    await explorer.getByRole('button', { name: 'Import', exact: true }).click();
    await (await chooser).setFiles(media);
    await explorer.getByRole('button', { name: /space-ship-blue\.png/ }).waitFor();
    await explorer.getByRole('button', { name: 'main.ts entry', exact: true }).click();
    const main = await sourceText(page);
    await typeSource(
      page,
      `${main}\nconst localImage = new URL('/assets/space-ship-blue.png', import.meta.url);\nconsole.info('local-asset-bytes', (await (await fetch(localImage)).blob()).size);\n`,
    );
    await run(page);
    await page.getByRole('tab', { name: /^Console/ }).click();
    await page
      .getByLabel('Preview output')
      .getByText(/local-asset-bytes.*2698/)
      .waitFor();
    await page.getByRole('button', { name: 'Insert asset', exact: true }).click();
    await page.getByRole('combobox', { name: 'Find asset' }).fill('spaceShipBlue');
    await page.getByRole('option', { name: /spaceShipBlue/ }).click();
    await page.getByRole('img', { name: 'spaceShipBlue', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: /^Assets/ }).click();
    await page.getByRole('img', { name: 'public/assets/space-ship-blue.png', exact: true }).waitFor();
    passed('Import and execute local media references and inspect actual catalog and local asset previews');

    await page.getByRole('textbox', { name: 'Project name' }).fill('Workspace regression project');
    await page.getByRole('textbox', { name: 'Project name' }).press('Enter');
    await page.getByRole('status').filter({ hasText: 'Saved in this browser' }).waitFor();
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export project', exact: true }).click();
    const archivePath = await (await downloaded).path();
    assert(archivePath, 'Export must provide a complete downloadable project.');
    const archive = await importProjectArchive(new Blob([new Uint8Array(await readFile(archivePath))]));
    assert.equal(archive.files['src/widgets/message.ts'].kind, 'text');
    assert.equal(archive.files['public/assets/space-ship-blue.png'].kind, 'asset');
    assert.equal(archive.name, 'Workspace regression project');
    passed('Export a reimportable project archive with all editable files and the local asset');

    await explorer.getByRole('button', { name: 'Counter.tsx', exact: true }).click();
    await page.evaluate(() => {
      const editor = (window as MonacoWindow).monaco!.editor.getEditors()[0];
      editor.setPosition({ lineNumber: 7, column: 3 });
      editor.revealLineInCenter(7);
    });
    await page.getByRole('status').filter({ hasText: 'Saved in this browser' }).waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await waitForEditor(page);
    assert.equal(await page.getByRole('textbox', { name: 'Project name' }).inputValue(), 'Workspace regression project');
    assert((await activePath(page)).endsWith('/src/widgets/Counter.tsx'));
    assert((await sourceText(page)).includes("import { title } from './message';"));
    assert.equal(await page.locator('iframe').count(), 0, 'Resuming a project must wait for an explicit Run.');
    await run(page);
    passed('Reload restores project identity, files, active file and editor state without executing imported or resumed code');

    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('tab', { name: 'Code', exact: true }).click();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
      false,
      'The mobile page must not overflow horizontally.',
    );
    await shots('after-mobile-code');
    await page.getByRole('tab', { name: 'Demo', exact: true }).click();
    await shots('after-mobile-preview');
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('button', { name: 'Use light theme' }).click();
    await shots('after-workspace-light');
    await page.getByRole('button', { name: 'Use dark theme' }).click();
    await shots('after-workspace-dark');
    passed('Desktop and mobile layouts, keyboard views, and light/dark theme transitions remain usable');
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
