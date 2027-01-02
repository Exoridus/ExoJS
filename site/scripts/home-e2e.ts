import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { type Browser, type BrowserContextOptions, chromium, firefox, type Page, webkit } from 'playwright';

import { automatedBrowserOptions, CHROMIUM_WEBGL2_ARGS } from '../../scripts/ci/browser-profiles.ts';
import { readSiteBuildManifest } from '../../scripts/pages/site-manifest.ts';
import { serveBuiltSite } from './serve-built-site';

type Renderer = 'webgpu' | 'webgl2';

/** What the page is told about itself, and what it did. Installed before any script of the page. */
interface Probe {
  hidden: boolean;
  /** Work handed to the GPU. */
  draws: number;
  frames: number;
  breakDraws: boolean;
  /** Frames in which picture and scene were shown together, or neither of them. */
  mixed: number;
  canvases: HTMLCanvasElement[];
  loseDevice: (() => void) | null;
  restore: (() => void) | null;
  noAdapter: boolean;
}

declare global {
  interface Window {
    __home: Probe;
    __resize: {
      observed: number;
      emptied: number;
      longest: number;
      css: number[];
      backing: number[];
      frames: number;
      draws: number;
    };
  }
}

const install = (options: { hidden: boolean; graphics: boolean }): void => {
  const probe: Probe = {
    hidden: options.hidden,
    draws: 0,
    frames: 0,
    breakDraws: false,
    mixed: 0,
    canvases: [],
    loseDevice: null,
    restore: null,
    noAdapter: false,
  };
  window.__home = probe;
  Object.defineProperty(document, 'hidden', { get: () => probe.hidden });
  Object.defineProperty(document, 'visibilityState', { get: () => (probe.hidden ? 'hidden' : 'visible') });
  const context = HTMLCanvasElement.prototype.getContext;

  if (!options.graphics) {
    Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined });
    delete (Navigator.prototype as { gpu?: unknown }).gpu;
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof context;

    return;
  }

  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...given: unknown[]) {
    if (this.isConnected && !probe.canvases.includes(this)) {
      probe.canvases.push(this);
    }

    return Reflect.apply(context, this, given) as RenderingContext | null;
  } as typeof context;

  const count = (target: object, name: string): void => {
    const original = Reflect.get(target, name) as (...given: unknown[]) => unknown;
    Reflect.set(target, name, function (this: unknown, ...given: unknown[]) {
      if (probe.breakDraws) {
        throw new Error('The test breaks this frame.');
      }

      probe.draws++;

      return Reflect.apply(original, this, given);
    });
  };

  for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
    count(WebGL2RenderingContext.prototype, name);
  }

  if ('GPUQueue' in window) {
    count(GPUQueue.prototype, 'submit');
    const { requestAdapter } = GPU.prototype;

    GPU.prototype.requestAdapter = function (this: GPU, ...given) {
      return probe.noAdapter ? Promise.resolve(null) : Reflect.apply(requestAdapter, this, given);
    };

    const losses = new WeakMap<GPUDevice, Promise<GPUDeviceLostInfo>>();
    const lost = Object.getOwnPropertyDescriptor(GPUDevice.prototype, 'lost')?.get;
    Object.defineProperty(GPUDevice.prototype, 'lost', {
      get(this: GPUDevice) {
        const known =
          losses.get(this) ??
          new Promise<GPUDeviceLostInfo>(done => {
            probe.loseDevice = () => done({ reason: 'unknown', message: 'The test takes the device away.' } as GPUDeviceLostInfo);
            void (lost?.call(this) as Promise<GPUDeviceLostInfo>).then(done);
          });
        losses.set(this, known);

        return known;
      },
    });
  }

  const request = window.requestAnimationFrame.bind(window);

  const watch = (): void => {
    probe.frames++;
    const home = document.querySelector('[data-status]');
    const poster = home?.querySelector('canvas + div');

    if (home && poster) {
      const covered = getComputedStyle(poster).visibility === 'visible';

      if (covered === (home.getAttribute('data-status') === 'live')) {
        probe.mixed++;
      }
    }

    request(watch);
  };

  request(watch);
};

interface OpenOptions extends BrowserContextOptions {
  hidden?: boolean;
  graphics?: boolean;
}

/** Real browser checks of the homepage scene. The caller owns the browser and the server. */
export const runHomeChecks = async (browser: Browser, baseUrl: string, renderer: Renderer, only?: string): Promise<string[]> => {
  const passed: string[] = [];

  const check = async (name: string, options: OpenOptions, run: (page: Page) => Promise<void>, expected: RegExp[] = []): Promise<void> => {
    if (only && !name.includes(only)) {
      return;
    }

    const { hidden = false, graphics = true, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...contextOptions });
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    const problems: string[] = [];
    page.on('pageerror', error => problems.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' && !expected.some(pattern => pattern.test(message.text()))) {
        problems.push(message.text());
      }
    });
    // tsx keeps function names through a helper the page does not have.
    await page.addInitScript('globalThis.__name = value => value');
    await page.addInitScript(install, { hidden, graphics });
    await page.goto(`${baseUrl}?backend=${renderer === 'webgl2' ? 'webgl2' : 'auto'}`);

    try {
      await run(page);
      assert.deepEqual(problems, [], 'the page reports no errors');

      if (graphics) {
        assert.equal(await page.evaluate(() => window.__home.mixed), 0, 'picture and scene are never shown together, nor both missing');
      }

      passed.push(`${renderer}: ${name}`);
      console.log(`  ok  ${renderer}: ${name}`);
    } catch (error) {
      console.error(`  FAILED  ${renderer}: ${name}`);

      throw error;
    } finally {
      await context.close();
    }
  };

  // The engine frees what belonged to the lost context after it has a new one. WebKit reports that as an error.
  const LEFTOVERS = [/^WebGL: INVALID_OPERATION: delete\w*: object does not belong to this context$/];

  const reach = (page: Page, status: string): Promise<void> => page.locator(`[data-status="${status}"]`).waitFor({ state: 'attached' });
  const status = (page: Page): Promise<string | null> => page.locator('[data-status]').getAttribute('data-status');

  const setHidden = (page: Page, value: boolean): Promise<void> =>
    page.evaluate(next => {
      window.__home.hidden = next;
      document.dispatchEvent(new Event('visibilitychange'));
    }, value);

  /** Work for the GPU per frame of the browser, over 700 ms and at least twelve frames. */
  const pace = async (page: Page): Promise<number> => {
    const from = await page.evaluate(() => ({ draws: window.__home.draws, frames: window.__home.frames }));
    await page.waitForTimeout(700);
    await page.waitForFunction(frames => window.__home.frames >= frames + 12, from.frames);

    return page.evaluate(({ draws, frames }) => (window.__home.draws - draws) / (window.__home.frames - frames), from);
  };

  /** Waits for the camera and the lamps to settle, so that two measurements can be compared. */
  const rest = (page: Page): Promise<void> => page.waitForTimeout(1500);

  const look = async (page: Page): Promise<string> => (await page.screenshot()).toString('base64');

  /** Share of the pixels that are clearly darker or brighter in the second picture. */
  const difference = (page: Page, first: string, second: string): Promise<number> =>
    page.evaluate(
      async pictures => {
        const [before, after] = await Promise.all(
          pictures.map(async picture => {
            const image = new Image();
            image.src = `data:image/png;base64,${picture}`;
            await image.decode();
            const context = new OffscreenCanvas(image.width, image.height).getContext('2d');
            context?.drawImage(image, 0, 0);

            return context?.getImageData(0, 0, image.width, image.height).data;
          }),
        );

        if (!before || !after) {
          throw new Error('The pictures cannot be read.');
        }

        let changed = 0;

        for (let i = 0; i < before.length; i += 4) {
          const light = (pixels: Uint8ClampedArray): number => (pixels[i] ?? 0) + (pixels[i + 1] ?? 0) + (pixels[i + 2] ?? 0);
          changed += Math.abs(light(before) - light(after)) > 180 ? 1 : 0;
        }

        return changed / (before.length / 4);
      },
      [first, second],
    );

  /** The picture once nothing but the figure moves. A slow machine first draws fewer and fewer pixels. */
  const settle = async (page: Page): Promise<string> => {
    let last = await look(page);

    for (let quiet = 0, i = 0; quiet < 3 && i < 60; i++) {
      await page.waitForTimeout(500);
      const next = await look(page);
      quiet = (await difference(page, last, next)) < 0.0005 ? quiet + 1 : 0;
      last = next;
    }

    return last;
  };

  await check('the picture stays until the first frame, then the scene runs', {}, async page => {
    await reach(page, 'live');
    assert.match(await page.locator('body').innerText(), renderer === 'webgpu' ? /Running live on WebGPU/ : /Running live on WebGL2/);
    assert.ok((await pace(page)) > 0);
  });

  await check('a page opened in the background starts when it is shown', { hidden: true }, async page => {
    await page.waitForTimeout(2500);
    assert.equal(await status(page), 'loading');
    assert.equal(await page.evaluate(() => window.__home.canvases.length), 0, 'no graphics are taken in the background');
    await setHidden(page, false);
    await reach(page, 'live');
  });

  await check('nothing is drawn in the background, and one loop goes on afterwards', {}, async page => {
    await reach(page, 'live');
    await rest(page);
    const before = await pace(page);

    for (let i = 0; i < 4; i++) {
      await setHidden(page, true);
      await setHidden(page, false);
    }

    await setHidden(page, true);
    assert.equal(await pace(page), 0);
    await setHidden(page, false);
    const after = await pace(page);
    assert.ok(after > before * 0.6 && after < before * 1.4, `work per frame ${before.toFixed(2)} before, ${after.toFixed(2)} after`);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    assert.equal(await pace(page), 0);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    assert.ok((await pace(page)) > 0);
    assert.equal(await status(page), 'live');
  });

  await check('nothing is drawn once the scene is scrolled away', {}, async page => {
    await reach(page, 'live');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
    assert.equal(await pace(page), 0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(400);
    assert.ok((await pace(page)) > 0);
  });

  const lose = (page: Page): Promise<void> =>
    page.evaluate(webgpu => {
      if (webgpu) {
        window.__home.loseDevice?.();
      } else {
        window.__home.canvases[0]?.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }, renderer === 'webgpu');

  /** Keeps WebGL2 lost. The engine asks for its context back at once, and a browser may take its time. */
  const holdRestore = (page: Page): Promise<void> =>
    page.evaluate(() => {
      const extension = window.__home.canvases[0]?.getContext('webgl2')?.getExtension('WEBGL_lose_context');

      if (!extension) {
        throw new Error('The scene has no WebGL2 context.');
      }

      const restore = extension.restoreContext.bind(extension);
      extension.restoreContext = () => (window.__home.restore = restore);
    });

  /** The states the scene passes on the way from here back to live. */
  const statesUntilLive = (page: Page): Promise<string[]> =>
    page.evaluate(
      () =>
        new Promise<string[]>((done, give) => {
          const home = document.querySelector<HTMLElement>('[data-status]');
          const states: string[] = [];
          setTimeout(() => give(new Error(`The scene did not come back: ${states.join(', ')}`)), 30_000);
          const observer = new MutationObserver(() => {
            states.push(home?.dataset.status ?? '');

            if (states.at(-1) === 'live') {
              observer.disconnect();
              done(states);
            }
          });

          if (home) {
            observer.observe(home, { attributeFilter: ['data-status'] });
          }
        }),
    );

  await check(
    'a loss of the graphics brings back the picture, and the scene returns by itself',
    {},
    async page => {
      await reach(page, 'live');
      await rest(page);
      const before = await pace(page);

      // Three times in a row, because a second loop or a second set of resources would add up.
      for (let i = 0; i < 3; i++) {
        const states = statesUntilLive(page);
        await lose(page);
        assert.deepEqual(await states, ['lost', 'loading', 'live']);
      }

      await rest(page);
      const after = await pace(page);
      assert.ok(after > before * 0.6 && after < before * 1.4, `work per frame ${before.toFixed(2)} before, ${after.toFixed(2)} after`);
    },
    LEFTOVERS,
  );

  if (renderer === 'webgl2') {
    await check(
      'a loss that lasts shows the picture and a way to start again',
      {},
      async page => {
        await reach(page, 'live');
        await holdRestore(page);
        await lose(page);
        await reach(page, 'lost');
        assert.equal(await pace(page), 0);
        await page.getByRole('button', { name: 'Start again' }).waitFor();
        await page.evaluate(() => window.__home.restore?.());
        await reach(page, 'live');
        await holdRestore(page);
        await lose(page);
        await page.getByRole('button', { name: 'Start again' }).click();
        await reach(page, 'live');
      },
      LEFTOVERS,
    );
  }

  await check(
    'a loss while playing leads back to the page',
    {},
    async page => {
      await reach(page, 'live');
      const walk = page.getByRole('button', { name: 'Walk into the scene' });
      await walk.click();
      await page.getByRole('application').waitFor();
      await lose(page);
      await page.getByRole('application').waitFor({ state: 'detached' });
      await reach(page, 'live');
      assert.ok(await walk.evaluate(button => button === document.activeElement), 'the focus is back on the button');
      await walk.click();
      await page.getByRole('application').waitFor();
      await page.keyboard.press('Escape');
    },
    LEFTOVERS,
  );

  if (renderer === 'webgpu') {
    await check(
      'a device that never comes back leaves the picture and a way to start again',
      {},
      async page => {
        await reach(page, 'live');
        await page.evaluate(() => (window.__home.noAdapter = true));
        await lose(page);
        await reach(page, 'failed');
        await page.evaluate(() => (window.__home.noAdapter = false));
        await page.getByRole('button', { name: 'Start again' }).click();
        await reach(page, 'live');
      },
      [/device/i, /adapter/i, /recover/i],
    );
  }

  await check(
    'a loop that stops leaves the picture and a way to start again',
    {},
    async page => {
      await reach(page, 'live');
      await page.evaluate(() => (window.__home.breakDraws = true));
      await reach(page, 'failed');
      await page.evaluate(() => (window.__home.breakDraws = false));
      await page.getByRole('button', { name: 'Start again' }).click();
      await reach(page, 'live');
    },
    [/The test breaks this frame/, /frame/i],
  );

  await check('the canvas follows the window', {}, async page => {
    await reach(page, 'live');
    // A canvas that takes a new size between two frames is shown empty.
    await page.evaluate(() => {
      const canvas = document.querySelector('[data-status] canvas') as HTMLCanvasElement;
      const seen: Window['__resize'] = { observed: 0, emptied: 0, longest: 0, css: [], backing: [], frames: 0, draws: 0 };
      window.__resize = seen;
      let width = canvas.width;
      let height = canvas.height;
      let stretched = 0;

      const note = (): void => {
        width = canvas.width;
        height = canvas.height;
        stretched = Math.abs(width / height - canvas.clientWidth / canvas.clientHeight) >= 0.02 ? stretched + 1 : 0;
        seen.longest = Math.max(seen.longest, stretched);
        requestAnimationFrame(note);
      };

      note();
      new ResizeObserver(([entry]) => {
        seen.observed++;
        seen.css = [Math.round(entry.contentRect.width), Math.round(entry.contentRect.height)];
        seen.backing = [canvas.width, canvas.height];
        seen.frames = window.__home.frames;
        seen.draws = window.__home.draws;
        seen.emptied += Number(canvas.width !== width || canvas.height !== height);
      }).observe(canvas);
    });
    // Consume the initial delivery before counting viewport changes.
    await page.waitForFunction(() => window.__resize.observed > 0);

    const snapshot = () =>
      page.evaluate(() => {
        const canvas = document.querySelector('[data-status] canvas') as HTMLCanvasElement;

        return {
          delivery: window.__resize,
          css: [canvas.clientWidth, canvas.clientHeight],
          backing: [canvas.width, canvas.height],
          frames: window.__home.frames,
          draws: window.__home.draws,
          over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });

    for (const [width, height] of [
      [390, 844],
      [834, 1112],
      [844, 390],
      [1600, 900],
    ] as const) {
      const before = await snapshot();
      await page.setViewportSize({ width, height });
      // Refit marks the canvas dirty. Only the next rendered frame may resize its backing store.
      await page
        .waitForFunction(
          ({ width, height, observed }) => {
            const canvas = document.querySelector('[data-status] canvas') as HTMLCanvasElement;
            const { __resize: delivery, __home: loop } = window;

            return (
              innerWidth === width &&
              innerHeight === height &&
              delivery.observed > observed &&
              delivery.css[0] === canvas.clientWidth &&
              delivery.css[1] === canvas.clientHeight &&
              loop.frames > delivery.frames &&
              loop.draws > delivery.draws &&
              (canvas.width !== delivery.backing[0] || canvas.height !== delivery.backing[1]) &&
              Math.abs(canvas.width / canvas.height - canvas.clientWidth / canvas.clientHeight) < 0.02
            );
          },
          { width, height, observed: before.delivery.observed },
          { timeout: 60_000 },
        )
        .catch(async (cause: Error) => {
          throw new Error(`Resize stalled at ${width}x${height}: ${JSON.stringify({ before, after: await snapshot() })}`, { cause });
        });
      const seen = await snapshot();
      console.log(`  resize ${width}x${height}: ${JSON.stringify(seen)}`);
      assert.notDeepEqual(seen.backing, before.backing);
      assert.ok(Math.abs(seen.backing[0] / seen.backing[1] - seen.css[0] / seen.css[1]) < 0.02);
      assert.equal(seen.over, 0, `${width}x${height} scrolls sideways`);
      assert.equal(await status(page), 'live');
    }

    const seen = (await snapshot()).delivery;
    assert.ok(seen.observed >= 5);
    assert.equal(seen.emptied, 0);
    assert.ok(seen.longest <= 3, `the old picture stays stretched for ${seen.longest} frames`);
  });

  await check('every chapter keeps its content to itself on small windows', {}, async page => {
    for (const [width, height] of [
      [667, 375],
      [640, 360],
      [568, 320],
      [320, 480],
      [320, 256],
    ] as const) {
      await page.setViewportSize({ width, height });
      const spilled = await page.evaluate(() =>
        [...document.querySelectorAll('[data-status] section')].flatMap((section, i) => {
          const box = section.getBoundingClientRect();
          const parts = [...section.querySelectorAll('h1, h2, p, a, button, input, dl')].map(part => part.getBoundingClientRect());

          return parts.some(({ width: wide, top, bottom }) => wide && (top < box.top - 1 || bottom > box.bottom + 1)) ? [i] : [];
        }),
      );
      assert.deepEqual(spilled, [], `${width}x${height}`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.equal(over, 0, `${width}x${height} scrolls sideways`);
      await page.getByRole('button', { name: /copy/i }).first().click({ trial: true });
    }
  });

  await check('the scene can be stopped and goes on later', {}, async page => {
    await reach(page, 'live');
    await page.getByRole('button', { name: 'Stop', exact: true }).focus();
    await page.keyboard.press('Enter');
    await reach(page, 'waiting');
    assert.equal(await pace(page), 0);
    const run = page.getByRole('button', { name: 'Run the scene' });
    assert.ok(await run.evaluate(button => button === document.activeElement));
    await page.keyboard.press('Enter');
    await reach(page, 'live');
    assert.equal(await page.evaluate(() => window.__home.canvases.length), 1);
  });

  await check('wheel scrolling survives canvas focus and re-entry', {}, async page => {
    await reach(page, 'live');
    const canvas = page.locator('[data-status] canvas');

    const wheel = async (delta: number): Promise<void> => {
      const before = await page.evaluate(() => scrollY);
      await page.mouse.wheel(0, delta);
      await page.waitForFunction(y => scrollY > y, before);
    };

    await page.mouse.move(640, 450);
    await wheel(120);
    const other = await page.context().newPage();
    await other.bringToFront();
    await page.bringToFront();
    await other.close();
    await page.mouse.click(640, 450);
    assert.ok(await canvas.evaluate(element => element === document.activeElement));
    assert.ok(await page.evaluate(() => !document.pointerLockElement));
    await wheel(120);
    await wheel(5.5);
    await page.keyboard.press('Tab');
    assert.ok(await canvas.evaluate(element => element !== document.activeElement));
    await page.mouse.move(640, 450);
    await wheel(120);
  });

  await check('live code edits without a second block action', { locale: 'de-DE', reducedMotion: 'reduce' }, async page => {
    await page.getByRole('button', { name: 'Run the scene' }).click();
    await reach(page, 'live');
    const hour = page.getByRole('spinbutton', { name: 'Hour of the day' });
    await hour.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await hour.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('16,5');
    assert.equal(await hour.inputValue(), '16.5');
    await page.keyboard.press('ArrowUp');
    assert.equal(await hour.getAttribute('aria-valuenow'), '16.75');
    const box = await hour.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 44, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.equal(await hour.inputValue(), '17.75');
    await page.keyboard.press('Tab');
    const colour = page.getByLabel('Colour of the letters');
    assert.ok(await colour.evaluate(element => element === document.activeElement));
    await colour.fill('#439db5');
    assert.equal(await colour.inputValue(), '#439db5');
    await page.keyboard.press('Tab');
    const lens = page.getByRole('spinbutton', { name: 'Lens factor' });
    await page.keyboard.press('ArrowDown');
    assert.equal(await lens.inputValue(), '0.9');
    const code = page.getByRole('group', { name: 'Live code' });
    assert.equal(await code.getByRole('spinbutton').count(), 2);
    assert.equal(await code.getByRole('button').count(), 0);
  });

  await check('the physics button drops blocks only on activation', { reducedMotion: 'reduce' }, async page => {
    await page.getByRole('button', { name: 'Run the scene' }).click();
    await reach(page, 'live');
    const drop = page.getByRole('button', { name: 'Drop some blocks', exact: true });
    await drop.evaluate(element => element.closest('section')?.scrollIntoView({ behavior: 'instant' }));

    // Sample the exposed scene beside the card with a stationary camera.
    const scene = async (): Promise<string> =>
      (await page.screenshot({ clip: { x: 600, y: 80, width: 650, height: 360 } })).toString('base64');

    await rest(page);
    const before = await scene();
    await drop.focus();
    await page.waitForTimeout(150);
    assert.ok((await difference(page, before, await scene())) < 0.001, 'focus leaves the scene alone');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    assert.ok((await difference(page, before, await scene())) > 0.005, 'the drop is visible beside the panel');
    await drop.click();
  });

  await check('an hour typed into the live code turns the page with the scene', { colorScheme: 'light' }, async page => {
    await reach(page, 'live');
    const typed = page.getByRole('spinbutton', { name: 'Hour of the day' });
    await typed.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.documentElement.dataset.scene === 'reading');
    const theme = (value: string): Promise<unknown> => page.waitForFunction(want => document.documentElement.dataset.theme === want, value);
    await typed.fill('22');
    await theme('dark');
    assert.equal(await typed.inputValue(), '22');
    await typed.fill('12.1');
    await theme('light');
    assert.equal(await typed.inputValue(), '12.1');
    // The field can be typed into while the page already counts as the next chapter.
    await page.mouse.wheel(0, 900);
    await page.waitForFunction(() => document.querySelector('nav[aria-label="Chapters"] button[aria-current]')?.textContent === 'S');
    await typed.fill('12');
    assert.equal(await typed.inputValue(), '12');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForFunction(() => document.documentElement.dataset.scene === 'top');
    assert.equal(await page.getByRole('slider', { name: 'Time of day' }).inputValue(), '12');
    // Far away the sun goes on, and the field says so although it was never left.
    assert.equal(await typed.inputValue(), await typed.getAttribute('aria-valuenow'));
    assert.equal(await typed.inputValue(), '18');
  });

  await check('both worlds can be entered and left with the keyboard', {}, async page => {
    await reach(page, 'live');
    const walk = page.getByRole('button', { name: 'Walk into the scene' });
    await walk.focus();
    await page.keyboard.press('Enter');
    await page.getByText('Walk up to each letter to light it.').waitFor();
    assert.equal(await page.locator('[data-app-header]').evaluate(header => (header as HTMLElement).inert), true);
    await page.keyboard.press('Escape');
    await page.getByRole('application').waitFor({ state: 'detached' });
    assert.ok(await walk.evaluate(button => button === document.activeElement));
    const step = page.getByRole('button', { name: 'Step through' });
    await step.scrollIntoViewIfNeeded();
    await step.focus();
    await page.keyboard.press('Enter');
    await page.getByText(/^\d of 5 stars$/).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('application').waitFor({ state: 'detached' });
    assert.ok(await step.evaluate(button => button === document.activeElement));
  });

  await check('the hour and the theme are one setting', { colorScheme: 'dark' }, async page => {
    await reach(page, 'live');
    const theme = (): Promise<string | undefined> => page.evaluate(() => document.documentElement.dataset.theme);
    assert.equal(await theme(), 'dark', 'the page opens at dusk');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="Time of day"]')?.value !== '20');
    assert.equal(await theme(), 'light', 'the scene follows the system');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="Time of day"]')?.value === '20');
    const slider = page.getByRole('slider', { name: 'Time of day' });
    await slider.fill('12');
    assert.equal(await theme(), 'light');
    await page.getByRole('button', { name: 'Use dark theme' }).click();
    assert.equal(await slider.inputValue(), '20');
    await page.getByRole('button', { name: 'Use light theme' }).click();
    assert.equal(await slider.inputValue(), '12');
    await page.reload();
    assert.equal(await theme(), 'light');
    await page.waitForFunction(() => document.querySelector<HTMLInputElement>('input[aria-label="Time of day"]')?.value === '12');
  });

  if (renderer === 'webgl2') {
    await check('every page opens in the chosen theme, or else in the one of the system', {}, async page => {
      // Leaving in the middle of loading would be reported as an error of the page.
      await reach(page, 'live');
      const theme = (): Promise<string | undefined> => page.evaluate(() => document.documentElement.dataset.theme);
      // Themes the page had whenever the browser was about to paint.
      await page.addInitScript(() => {
        const painted = new Set<string | undefined>();
        Object.assign(window, { __painted: painted });

        const note = (): void => {
          if (document.body) {
            painted.add(document.documentElement.dataset.theme);
          }

          requestAnimationFrame(note);
        };

        note();
      });

      const painted = async (): Promise<string[]> => {
        // A busy machine can finish loading before the page is painted at all.
        await page.waitForFunction(() => (window as unknown as { __painted: Set<string> }).__painted.size > 0);

        return page.evaluate(() => [...(window as unknown as { __painted: Set<string> }).__painted]);
      };

      // This suite serves just the Next build. Supply the one Stable HEAD
      // response the version switch needs. The composed site suite serves both.
      if (new URL(baseUrl).pathname === '/ExoJS/next/') {
        await page.route(new URL('/ExoJS/api/sprite/', baseUrl).href, route =>
          route.request().method() === 'HEAD' ? route.fulfill({ status: 200 }) : route.continue(),
        );
      }

      for (const path of ['', 'guide/', 'api/sprite/', 'playground/', 'tools/music-studio/', '404.html']) {
        // Reloading in the middle of a request would be reported as an error of the page.
        await page.goto(baseUrl + path, { waitUntil: 'networkidle' });
        await page.evaluate(() => localStorage.removeItem('exo-theme'));

        for (const [system, other] of [
          ['light', 'dark'],
          ['dark', 'light'],
        ] as const) {
          await page.emulateMedia({ colorScheme: system });
          await page.reload({ waitUntil: 'networkidle' });
          assert.deepEqual(await painted(), [system], `${path} opens in the theme of the system`);
          await page.emulateMedia({ colorScheme: other });
          await page.waitForFunction(value => document.documentElement.dataset.theme === value, other);
          await page.evaluate(value => localStorage.setItem('exo-theme', value), system);
          await page.reload({ waitUntil: 'networkidle' });
          assert.deepEqual(await painted(), [system], `${path} opens in the chosen theme`);
          await page.emulateMedia({ colorScheme: system });
          await page.emulateMedia({ colorScheme: other });
          assert.equal(await theme(), system, `${path} keeps the chosen theme`);
          await page.evaluate(() => localStorage.removeItem('exo-theme'));
        }
      }

      await page.addInitScript(() => Object.assign(window, { matchMedia: undefined }));
      await page.goto(`${baseUrl}404.html`);
      assert.equal(await theme(), 'dark', 'dark is the fallback without a known preference');
    });

    await check('a chosen theme lasts without storage, and reaches other tabs with it', { colorScheme: 'dark' }, async page => {
      const theme = (tab: Page): Promise<string | undefined> => tab.evaluate(() => document.documentElement.dataset.theme);
      await reach(page, 'live');
      const other = await page.context().newPage();
      await other.goto(`${baseUrl}guide/`);
      await page.goto(`${baseUrl}guide/`);
      await page.getByRole('button', { name: 'Use light theme' }).click();
      await other.waitForFunction(() => document.documentElement.dataset.theme === 'light');
      await other.close();
      await page.addInitScript(() => {
        Object.defineProperty(window, 'localStorage', {
          get: () => {
            throw new Error('Storage is blocked.');
          },
        });
      });
      await page.reload();
      assert.equal(await theme(page), 'dark', 'the system decides without storage');
      await page.getByRole('button', { name: 'Use light theme' }).click();
      await page.emulateMedia({ colorScheme: 'light' });
      await page.emulateMedia({ colorScheme: 'dark' });
      assert.equal(await theme(page), 'light');
    });
  }

  await check('with reduced motion the scene waits to be asked for', { reducedMotion: 'reduce' }, async page => {
    await page.waitForTimeout(2500);
    assert.equal(await status(page), 'waiting');
    await page.getByRole('button', { name: 'Run the scene' }).click();
    await reach(page, 'live');
  });

  if (renderer === 'webgl2') {
    await check('without graphics the page is complete with its pictures', { graphics: false }, async page => {
      await reach(page, 'unsupported');
      await page.getByRole('heading', { level: 1 }).waitFor();
      assert.ok(await page.getByRole('button', { name: 'Walk into the scene' }).isDisabled());
      const picture = await page.locator('[data-status] canvas + div').evaluate(async poster => {
        const [, url = ''] = /url\("(.+?)"\)/.exec(getComputedStyle(poster).backgroundImage) ?? [];
        const image = new Image();
        image.src = url;
        await image.decode();

        return image.naturalWidth;
      });
      assert.ok(picture > 0);
    });
  }

  // Last, because it takes the graphics of the whole browser away. A simulated loss leaves the pixels of
  // images and 2D canvases alone, a real one does not.
  if (browser.browserType().name() === 'chromium') {
    await check(
      'the scene looks the same after the graphics process ended',
      {},
      async page => {
        await reach(page, 'live');
        const before = await settle(page);
        const states = statesUntilLive(page);
        const session = await browser.newBrowserCDPSession();
        await session.send('Browser.crashGpuProcess').catch(() => undefined);
        assert.deepEqual(await states, ['lost', 'loading', 'live']);
        const change = await difference(page, before, await settle(page));
        assert.ok(change < 0.002, `${(change * 100).toFixed(2)} % of the picture changed`);
      },
      [...LEFTOVERS, /context|device|gpu/i],
    );
  }

  return passed;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      /** Checks a running site instead of the built one. */
      origin: { type: 'string' },
      browser: { type: 'string', default: 'chromium' },
      renderer: { type: 'string', multiple: true },
      only: { type: 'string' },
      /** Draws on the processor, like the machines of CI. */
      software: { type: 'boolean', default: false },
    },
  });
  const type = { chromium, firefox, webkit }[values.browser];
  assert.ok(type, `Unknown browser ${values.browser}.`);
  const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
  const base = values.origin ? '' : readSiteBuildManifest(dist).basePath.replace(/\/$/, '');
  const served = values.origin ? null : await serveBuiltSite(dist, base);
  const baseUrl = values.origin ?? `http://127.0.0.1:${served?.port}${base}/`;
  const angle = process.platform === 'darwin' ? ['--use-angle=metal'] : [];
  const hardware = ['--enable-gpu', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...angle];
  const browser = await type.launch(
    automatedBrowserOptions(
      type.name(),
      values.browser === 'chromium' ? { channel: 'chromium', args: values.software ? [...CHROMIUM_WEBGL2_ARGS] : hardware } : {},
      values.origin ? 'permission' : 'fake',
    ),
  );

  try {
    const passed: string[] = [];

    for (const renderer of values.renderer ?? ['webgl2', 'webgpu']) {
      assert.ok(renderer === 'webgl2' || renderer === 'webgpu', `Unknown renderer ${renderer}.`);
      passed.push(...(await runHomeChecks(browser, baseUrl, renderer, values.only)));
    }

    assert.ok(passed.length > 0, 'No check matched.');
    console.log(`${passed.length} homepage checks passed in ${values.browser} ${browser.version()}.`);
  } finally {
    await browser.close();
    served?.server.close();
  }
}
