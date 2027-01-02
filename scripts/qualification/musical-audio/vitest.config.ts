/** Run the unchanged native audio contract with an explicitly selected installed browser. */
import { playwright } from '@vitest/browser-playwright';
import { defineConfig, type ViteUserConfig as UserConfig } from 'vitest/config';

import configuration from '../../../vitest.config.ts';
import { automatedBrowserOptions } from '../../ci/browser-profiles.ts';

const root = configuration as UserConfig;
const audio = root.test?.projects?.find(
  project => typeof project === 'object' && project !== null && 'test' in project && project.test?.name === 'browser-audio-chromium',
) as UserConfig | undefined;

if (!audio?.test) {
  throw new Error('The native audio test project is missing.');
}

const browser = process.env.EXOJS_AUDIO_BROWSER ?? 'chromium';

if (browser !== 'chromium' && browser !== 'firefox' && browser !== 'webkit') {
  throw new Error('EXOJS_AUDIO_BROWSER must be chromium, firefox or webkit.');
}

const executablePath = process.env.EXOJS_AUDIO_EXECUTABLE;

export default defineConfig({
  ...root,
  test: {
    ...root.test,
    projects: [
      {
        ...audio,
        test: {
          ...audio.test,
          name: `browser-audio-${browser}`,
          browser: {
            ...audio.test.browser,
            enabled: true,
            headless: true,
            provider: playwright({
              launchOptions: automatedBrowserOptions(
                browser,
                executablePath ? { executablePath } : browser === 'chromium' ? { channel: 'chromium' } : {},
              ),
            }),
            instances: [{ browser }],
          },
        },
      },
    ],
  },
});
