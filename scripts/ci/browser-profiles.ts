/**
 * How each browser family is launched.
 *
 * `vitest.config.ts` runs the browser projects with these options and
 * `qualify.ts` probes the host with the very same ones, so a capability
 * preflight answers for the browser the suite is about to start rather than for
 * a browser that merely shares its name.
 *
 */

import { createRequire } from 'node:module';

import type { BrowserContextOptions, LaunchOptions } from 'playwright';

export type BrowserProfileId = 'chromium-webgl2' | 'chromium-webgpu' | 'firefox-webgl2' | 'firefox-webgpu';

export interface BrowserProfile {
  readonly id: BrowserProfileId;
  readonly browser: 'chromium' | 'firefox';
  readonly headless: boolean;
  readonly launchOptions: LaunchOptions;
}

/**
 * Chromium's WebGPU recipe. Both flags are load-bearing: `--enable-unsafe-webgpu`
 * (without it Linux resolves `requestAdapter()` to `null`, and it exposes optional
 * features such as `texture-compression-unaligned` everywhere) and
 * `--ignore-gpu-blocklist` (without it the adapter is granted but `requestDevice()`
 * rejects on a software or unrecognised GPU). The Linux runner ends up on Chromium's
 * bundled SwiftShader adapter (`isFallbackAdapter: true`); a developer machine gets
 * its own GPU.
 *
 * Deliberately absent: `--enable-features=Vulkan` and `--disable-vulkan-surface`
 * (no effect on the adapter or the results), `--no-sandbox` (Playwright launches
 * without the sandbox where the platform needs it) and the GPU-watchdog and
 * driver-bug-workaround switches, which only weaken the browser's own protections.
 * Forcing `--use-angle=vulkan` regressed `requestAdapter()` to `null` and is not used.
 */
export const CHROMIUM_WEBGPU_ARGS = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] as const;

export const CHROMIUM_WEBGL2_ARGS = ['--enable-webgl', '--use-angle=swiftshader'] as const;

/**
 * `webgl.force-enabled` overrides the driver blocklist that rejects unknown CI
 * hardware, `gfx.webrender.software` selects the software backend, and
 * `webgl.disable-angle` keeps Windows on native OpenGL (through ANGLE every
 * context spends seconds compiling shaders and WARP has no MSAA). Linux and
 * macOS use native OpenGL either way.
 */
export const FIREFOX_WEBGL2_PREFS = {
  'webgl.force-enabled': true,
  'webgl.disabled': false,
  'gfx.webrender.software': true,
  'webgl.disable-angle': true,
} as const;

const MUTE_CHROMIUM = '--mute-audio';
const FAKE_DEVICE = '--use-fake-device-for-media-stream';
const AUTO_ACCEPT = '--auto-accept-camera-and-microphone-capture';
const HIDE_CRASH_RESTORE = '--hide-crash-restore-bubble';

export const FIREFOX_AUTOMATION_PREFS = {
  'browser.shell.checkDefaultBrowser': false,
  'browser.startup.page': 0,
  'browser.sessionstore.resume_from_crash': false,
  'browser.translations.automaticallyPopup': false,
  'startup.homepage_welcome_url': 'about:blank',
  'startup.homepage_welcome_url.additional': '',
  'app.update.disabledForTesting': true,
  'app.update.checkInstallTime': false,
} as const;

const mergeChromiumFeatures = (args: string[]): string[] => {
  const switches = ['--enable-features=', '--disable-features='];

  if (!args.some(arg => switches.some(prefix => arg.startsWith(prefix)))) {
    return args;
  }

  // Chromium uses the last occurrence of a feature switch. Read the installed
  // Playwright's defaults for custom feature lists instead of pinning a copy.
  const resolvePlaywright = createRequire(import.meta.url);
  const requireCore = createRequire(resolvePlaywright.resolve('playwright/package.json'));
  const { server } = requireCore('playwright-core/lib/coreBundle') as {
    server: { createPlaywright(options: { sdkLanguage: string }): { chromium: { _innerDefaultArgs(options: LaunchOptions): string[] } } };
  };
  const defaults = server.createPlaywright({ sdkLanguage: 'javascript' }).chromium._innerDefaultArgs({});

  return switches.reduce((merged, prefix) => {
    const custom = merged.filter(arg => arg.startsWith(prefix));

    if (custom.length === 0) {
      return merged;
    }

    const features = [...defaults.filter(arg => arg.startsWith(prefix)), ...custom].flatMap(arg => arg.slice(prefix.length).split(','));

    return [...merged.filter(arg => !arg.startsWith(prefix)), prefix + [...new Set(features.filter(Boolean))].join(',')];
  }, args);
};

/**
 * Launch options for dedicated automated browsers. Use fake capture only with
 * controlled test pages. The permission mode keeps fake hardware and lets the
 * test set permission outcomes. Real devices use the browser's normal prompts.
 */
export const automatedBrowserOptions = (
  browser: string,
  options: LaunchOptions & BrowserContextOptions = {},
  capture: 'fake' | 'permission' | 'real' = 'fake',
): LaunchOptions & BrowserContextOptions => {
  if (browser === 'chromium') {
    const args = [...(options.args ?? [])];

    if (!args.includes(MUTE_CHROMIUM)) {
      args.push(MUTE_CHROMIUM);
    }

    if (!args.includes(HIDE_CRASH_RESTORE)) {
      args.push(HIDE_CRASH_RESTORE);
    }

    if (capture !== 'real' && !args.some(arg => arg === FAKE_DEVICE || arg.startsWith(`${FAKE_DEVICE}=`))) {
      args.push(FAKE_DEVICE);
    }

    if (capture === 'fake' && !args.includes(AUTO_ACCEPT)) {
      args.push(AUTO_ACCEPT);
    }

    return { ...options, args: mergeChromiumFeatures(args) };
  }

  if (browser === 'firefox') {
    return {
      ...options,
      firefoxUserPrefs: {
        'media.volume_scale': '0.0',
        'media.navigator.streams.fake': capture !== 'real',
        'media.navigator.permission.disabled': false,
        'media.navigator.permission.fake': capture === 'permission',
        ...(capture === 'fake' ? { 'permissions.default.microphone': 1, 'permissions.default.camera': 1 } : {}),
        ...options.firefoxUserPrefs,
      },
    };
  }

  return options;
};

export type BrowserEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * Headedness is part of the profile because it decides whether a context or an
 * adapter exists at all: Firefox on Linux has no WebGL headless, and Firefox
 * resolves `requestAdapter()` to `null` headless whatever the prefs say.
 */
export const browserProfile = (id: BrowserProfileId, env: BrowserEnvironment): BrowserProfile => {
  switch (id) {
    case 'chromium-webgl2':
      return {
        id,
        browser: 'chromium',
        headless: env['EXOJS_BROWSER_HEADED'] !== '1',
        launchOptions: automatedBrowserOptions('chromium', { channel: 'chromium', args: [...CHROMIUM_WEBGL2_ARGS] }),
      };
    case 'chromium-webgpu':
      return {
        id,
        browser: 'chromium',
        headless: env['EXOJS_WEBGPU_CI_HEADED'] !== '1',
        launchOptions: automatedBrowserOptions('chromium', { channel: 'chromium', args: [...CHROMIUM_WEBGPU_ARGS] }),
      };
    case 'firefox-webgl2':
      return {
        id,
        browser: 'firefox',
        headless: env['EXOJS_FIREFOX_CI_HEADED'] !== '1',
        launchOptions: automatedBrowserOptions('firefox', { firefoxUserPrefs: { ...FIREFOX_WEBGL2_PREFS } }),
      };
    case 'firefox-webgpu':
      return { id, browser: 'firefox', headless: false, launchOptions: automatedBrowserOptions('firefox') };
  }
};

export const BROWSER_PROFILE_IDS: readonly BrowserProfileId[] = ['chromium-webgl2', 'chromium-webgpu', 'firefox-webgl2', 'firefox-webgpu'];
