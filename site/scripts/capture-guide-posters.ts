import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { chromium } from 'playwright';

import { GUIDE_PROJECTS } from '../src/lib/guide-projects';

const base = new URL(process.argv[2] ?? 'http://localhost:4321/ExoJS/');
const root = resolve(import.meta.dirname, '..');
const refs = new Set<string>();

for (const project of GUIDE_PROJECTS) {
  for (const task of project.tasks) {
    if (task.example) {
      refs.add(task.example);
    }
  }
}

for (const file of globSync('src/content/guide/**/*.mdx', { cwd: root })) {
  const guide = readFileSync(resolve(root, file), 'utf8');

  for (const [, chapter, slug] of guide.matchAll(/<ExamplePreview\s+chapter="([\w-]+)"\s+slug="([\w-]+)"/gu)) {
    refs.add(`${chapter}/${slug}`);
  }
}

// Hide controls in the captured frame only. Preserve the actual interactive source and bindings.
const omitControls = new Map([
  ['guide-fixtures/basic-hud', ['this.ui.addChild(score, health, damage);', 'damage.visible = false;']],
  ['guide-fixtures/name-form', ['this.ui.addChild(menu);', 'save.visible = false;']],
  ['ui/player-stats', ['this.ui.addChild(this.hud);', 'commands.visible = false;']],
  ['spatial/imported-character', ['this.createControls();', 'this.ui.visible = false;']],
]);

const browser = await chromium.launch({ executablePath: process.env['CHROMIUM'] });

try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  // Omit shared controls from the photograph. The running example keeps its normal UI.
  await page.route('**/examples/shared/runtime.js*', async route => {
    const response = await route.fetch();
    const runtime = await response.text();
    const attach = 'scene.ui.addChild(element);';

    if (!runtime.includes(attach)) {
      throw new Error('Review the poster capture after the panel mount changed.');
    }

    await route.fulfill({ response, body: runtime.replace(attach, `${attach} element.visible = false;`) });
  });
  const url = new URL('preview.html', base);
  await page.goto(url.href);

  for (const ref of refs) {
    if (process.argv[3] && !ref.includes(process.argv[3])) {
      continue;
    }

    const errors: string[] = [];

    const onError = (err: Error) => {
      errors.push(err.message);
    };

    page.on('pageerror', onError);

    try {
      const response = await page.request.get(new URL(`examples/${ref}.js`, base).href);

      if (!response.ok()) {
        throw new Error(response.statusText());
      }

      let program = await response.text();
      const rule = omitControls.get(ref);

      if (rule) {
        const [mount, hide] = rule;

        if (!program.includes(mount)) {
          throw new Error(`Review the control mount for ${ref}`);
        }

        program = program.replace(mount, `${mount} ${hide}`);
      }

      await page.evaluate(source => sessionStorage.setItem('guide-poster', source), program);
      await page.goto(`${url.href}?v=current&source-key=guide-poster`);
      await page.locator('canvas').first().waitFor({ timeout: 8000 });
      await page.waitForTimeout(1400);

      if (errors.length) {
        throw new Error(errors.join(', '));
      }

      await page.addStyleTag({ content: 'body > :not(canvas):not(:has(canvas)) { visibility: hidden !important }' });
      const output = resolve(root, 'public/guide-posters', `${ref}.webp`);
      mkdirSync(resolve(output, '..'), { recursive: true });
      execFileSync('cwebp', ['-quiet', '-q', '82', '-o', output, '--', '-'], { input: await page.screenshot() });
      console.log(ref);
    } catch (error) {
      console.error(ref, String(error));
      process.exitCode = 1;
    } finally {
      page.off('pageerror', onError);
    }
  }
} finally {
  await browser.close();
}
