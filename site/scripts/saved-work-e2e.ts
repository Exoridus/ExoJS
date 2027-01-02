import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type * as Monaco from 'monaco-editor';
import type { Browser, BrowserContext, Locator, Page } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';

type MonacoWindow = Window & { monaco?: typeof Monaco };

interface StoredProject {
  id: string;
  name: string;
  updatedAt: number;
  engine: { sourceSha: string };
  origin?: { digest?: string };
  files: Record<string, { kind: string; content?: string; blob?: Blob }>;
}

/** Runs in the page: every stored project of the only Playground database of this origin. */
const readStore = (page: Page): Promise<StoredProject[]> =>
  page.evaluate(async () => {
    const names = (await indexedDB.databases()).map(({ name }) => name!).filter(name => name.includes('playground-projects'));

    if (names.length === 0) {
      return [];
    }

    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(names[0]!);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    try {
      return await new Promise<StoredProject[]>((resolve, reject) => {
        const request = database.transaction('projects').objectStore('projects').getAll() as IDBRequest<StoredProject[]>;
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      database.close();
    }
  });

/** Runs in the page: how many stored assets there are, and which of them cannot be read any more. */
const readAssets = (page: Page): Promise<{ count: number; lost: string[] }> =>
  page.evaluate(async () => {
    const name = (await indexedDB.databases()).map(entry => entry.name!).find(entry => entry.includes('playground-projects'))!;
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    try {
      const projects = await new Promise<StoredProject[]>((resolve, reject) => {
        const request = database.transaction('projects').objectStore('projects').getAll() as IDBRequest<StoredProject[]>;
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const assets = projects.flatMap(project => Object.entries(project.files)).filter(([, file]) => file.blob);
      const lost: string[] = [];

      for (const [path, file] of assets) {
        try {
          await file.blob!.arrayBuffer();
        } catch {
          lost.push(path);
        }
      }

      return { count: assets.length, lost };
    } finally {
      database.close();
    }
  });

/** Rewrites the stored projects the way an earlier build would have left them behind. */
const ageStore = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const name = (await indexedDB.databases()).map(entry => entry.name!).find(entry => entry.includes('playground-projects'))!;
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    try {
      const projects = await new Promise<StoredProject[]>((resolve, reject) => {
        const request = database.transaction('projects').objectStore('projects').getAll() as IDBRequest<StoredProject[]>;
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      // WebKit loses the blobs of a record that is replaced by a copy still referring to them.
      for (const project of projects) {
        for (const file of Object.values(project.files)) {
          if (file.blob) {
            file.blob = new Blob([await file.blob.arrayBuffer()], { type: file.blob.type });
          }
        }

        delete project.origin?.digest;
        project.updatedAt++;
        project.engine.sourceSha = 'an-earlier-build';
      }

      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('projects', 'readwrite');

        for (const project of projects) {
          transaction.objectStore('projects').put(project);
        }

        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      database.close();
    }
  });

const waitForSource = (page: Page, text: string): Promise<unknown> =>
  page.waitForFunction(
    expected => (window as MonacoWindow).monaco?.editor.getEditors()[0]?.getModel()?.getValue().includes(expected),
    text,
    { timeout: 60_000 },
  );

/** Input goes through the editor's public focus API and the browser's real keyboard events. */
const typeAtStart = async (page: Page, text: string): Promise<void> => {
  await page.evaluate(() => {
    const editor = (window as MonacoWindow).monaco!.editor.getEditors()[0]!;
    editor.setPosition({ lineNumber: 1, column: 1 });
    editor.focus();
  });
  await page.keyboard.insertText(text);
};

/** Which projects the gallery offers to continue, and which of them only the visitor can have made. */
export const runSavedWorkChecks = async (browser: Browser, baseUrl: string): Promise<string[]> => {
  const checks: string[] = [];
  // A private WebKit window cannot store the local font files that belong to an example.
  const profile = browser.browserType().name() === 'webkit' ? await mkdtemp(join(tmpdir(), 'exojs-saved-work-')) : null;
  const viewport = { width: 1440, height: 1000 };
  const context: BrowserContext = profile
    ? await browser.browserType().launchPersistentContext(profile, automatedBrowserOptions(browser.browserType().name(), { viewport }))
    : await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => void dialog.accept());
  const gallery = page.locator('[data-playground-gallery]');
  const section = gallery.getByRole('region', { name: 'Pick up where you left off', exact: true });
  const card = (path: string): Locator => gallery.locator(`[data-gallery-example="${path}"]`);
  const status = page.locator('[data-project-id] > header [role="status"]');
  const saved = page.locator('[data-project-id] > header [data-status="saved"]');
  const [first, second, third] = ['spatial/tide-runner.js', 'vfx/arcane-portal.js', 'spatial/ragdoll-lab.js'] as const;

  /** A missing saved-work section is meaningful only after the current listing completes. */
  const settle = async (): Promise<void> => {
    await page.locator('[data-playground-gallery][data-saved-work-ready="true"]').waitFor();
  };

  const openGallery = async (): Promise<void> => {
    await page.goto(new URL('playground/', baseUrl).href, { waitUntil: 'domcontentloaded' });
    await card(first).waitFor();
    await settle();
  };

  const openExample = async (path: string): Promise<void> => {
    await card(path).click();
    await page.locator('iframe[src*="preview.html"]').first().waitFor({ state: 'visible', timeout: 60_000 });
    await waitForSource(page, '@codexo/exojs');
  };

  const back = async (): Promise<void> => {
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await card(first).waitFor();
    await settle();
  };

  try {
    await openGallery();

    for (const path of [first, second]) {
      await openExample(path);
      assert.equal(await status.innerText(), '', 'An untouched example has no saved state to report.');
      await page.getByRole('button', { name: 'Run', exact: true }).click();
      await page.evaluate(() => {
        const editor = (window as MonacoWindow).monaco!.editor.getEditors()[0]!;
        editor.setPosition({ lineNumber: 8, column: 1 });
        editor.revealLineInCenter(30);
      });
      const tabs = page.getByRole('tablist', { name: 'Project files', exact: true }).getByRole('tab');

      for (let index = (await tabs.count()) - 1; index >= 0; index--) {
        await tabs.nth(index).click();
      }

      // Longer than the delay with which a change is saved.
      await page.waitForTimeout(400);
      await back();
      assert.equal(await section.count(), 0, `Opening, running and reading ${path} is not work to continue.`);
    }

    await page.reload({ waitUntil: 'domcontentloaded' });
    await card(first).waitFor();
    await settle();
    assert.equal(await section.count(), 0);
    assert.deepEqual(await readStore(page), [], 'Browsing must not store projects.');
    checks.push('Opening, running, reading and switching examples stores nothing and offers nothing to continue');

    await openExample(first);
    const title = await page.locator('[data-project-id] > header h1').innerText();
    await typeAtStart(page, '// my own change\n');
    await saved.waitFor();
    await back();
    const project = section.getByRole('link', { name: new RegExp(`^${title}`) });
    await project.waitFor();
    assert.equal(await section.getByRole('listitem').count(), 1);
    assert.equal((await readStore(page)).length, 1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await project.click();
    await waitForSource(page, '// my own change');
    checks.push('An edited example is saved by itself, listed once and reopened with its edits after a reload');

    await typeAtStart(page, '// a later change\n');

    // The marker returns to "saved" too quickly to watch it leave; the store shows when the change arrived.
    for (let attempt = 0; !JSON.stringify(await readStore(page)).includes('// a later change'); attempt++) {
      assert(attempt < 100, 'The later change was not saved.');
      await page.waitForTimeout(100);
    }

    const assets = await readAssets(page);
    assert(assets.count > 0, 'The edited example must hold assets.');
    assert.deepEqual(assets.lost, [], 'Saving a reopened project must keep its assets.');
    checks.push('A project that is reopened and saved again keeps its assets');

    await back();
    await openExample(first);
    await waitForSource(page, '// my own change');
    await page.getByRole('button', { name: 'Editor options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Reset file', exact: true }).click();
    await page.waitForFunction(() => !(window as MonacoWindow).monaco!.editor.getEditors()[0]!.getValue().includes('// my own change'));
    await saved.waitFor();
    await back();
    assert.equal(await section.count(), 0, 'An example without its edits is an example again.');
    checks.push('Taking all edits back removes the example from the section');

    // The stored copy equals the example now: exactly what earlier builds saved for everyone who only looked.
    await ageStore(page);
    await openGallery();
    assert.equal(await section.count(), 0, 'Copies that an earlier build stored on opening are not work either.');
    await openExample(second);
    await typeAtStart(page, '// another change\n');
    await saved.waitFor();
    await ageStore(page);
    await openGallery();
    await section.getByText('from another build').waitFor();
    assert.equal(await section.getByRole('listitem').count(), 1);
    checks.push('Copies from earlier builds count only when they differ from the example, and say that they belong to another build');

    await section.getByRole('button', { name: /^Delete / }).click();
    await section.waitFor({ state: 'detached' });
    assert.equal((await readStore(page)).length, 1, 'Deleting removes the chosen project and nothing else.');
    await gallery.getByRole('button', { name: 'New project', exact: true }).click();
    await page.getByRole('button', { name: 'Create project', exact: true }).click();
    await page.locator('iframe[src*="preview.html"]').first().waitFor({ state: 'visible', timeout: 60_000 });
    await back();
    await section.getByRole('link', { name: /^Untitled project/ }).waitFor();
    await section.getByRole('button', { name: 'Delete Untitled project', exact: true }).click();
    await section.waitFor({ state: 'detached' });
    checks.push('A created project is listed without an edit, and deleting the last one removes the whole section');

    // From here on nothing can be written any more, as in a full storage.
    await page.addInitScript(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException('Full.', 'QuotaExceededError');
      };
    });
    await openGallery();
    const unsaved = gallery.getByText(/^Your changes to .* are not saved\.$/);
    const warning = page.locator('[data-project-id] > header [data-status="unsaved"]');
    await openExample(third);
    await typeAtStart(page, '// cannot be saved\n');
    await warning.waitFor();
    await back();
    assert.equal(await section.count(), 0, 'What is not saved does not appear among the saved projects.');
    await unsaved.waitFor();
    await gallery.getByRole('button', { name: 'Open project', exact: true }).click();
    await waitForSource(page, '// cannot be saved');
    await warning.waitFor();
    await page.getByRole('button', { name: 'Editor options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete project...', exact: true }).click();
    await card(first).waitFor();
    await settle();
    assert.equal(await unsaved.count(), 0);
    checks.push('Changes that cannot be saved are named as such, stay within reach and can be discarded');
    assert.deepEqual(errors, [], 'Working with projects must not raise uncaught page errors.');

    return checks;
  } finally {
    await context.close();

    if (profile) {
      await rm(profile, { recursive: true, force: true });
    }
  }
};
