// Default import on purpose: the package's ESM build exports the plugin as
// `default` only (the .d.ts advertises a named export it doesn't ship).
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, globSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import mdx from '@astrojs/mdx';
import react from '@astrojs/react';
import codecovAstroPlugin from '@codecov/astro-plugin';
import { defineConfig } from 'astro/config';

import { apiPatterns } from './scripts/api-cache';
import { isGeneratedAstroDirective } from './scripts/astro-warning-policy';
import { getGalleryRuntimeFingerprint } from './scripts/gallery-runtime-fingerprint';
import { guideMarkup } from './scripts/guide-markup';
import { installSiteBaseLinks } from './scripts/site-base-links';
import { pinBuildApi, resolveSiteBuild, writeProvisionalSiteBuild } from './scripts/write-site-build';
import { SHIKI_THEMES } from './src/lib/shiki-theme';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const apiCommand = ['--import', 'tsx', 'scripts/api-cache.ts'];

// The channel contract decides the base of every URL the build emits, so it is
// resolved and validated here, once, before anything renders.
const siteBuild = resolveSiteBuild(process.env);
let buildApi: string;

// Codecov Bundle Analysis for the site bundle - upload only when the token is
// present (CI); local builds stay offline. Placed after all other integrations
// per the plugin's docs.
const codecovIntegrations = process.env.CODECOV_TOKEN
  ? [
      codecovAstroPlugin({
        enableBundleAnalysis: true,
        bundleName: 'site',
        uploadToken: process.env.CODECOV_TOKEN,
        telemetry: false,
      }),
    ]
  : [];

export default defineConfig({
  integrations: [
    react(),
    mdx(),
    {
      name: 'exojs-site-build',
      hooks: {
        'astro:config:setup': ({ config, command }) => {
          installSiteBaseLinks(config.markdown.processor, siteBuild.basePath);

          if (command !== 'preview') {
            execFileSync(process.execPath, apiCommand, { cwd: __dirname, stdio: 'inherit' });
          }

          if (command !== 'preview') {
            const processor = config.markdown.processor as { options?: { hastPlugins?: unknown[] } };
            const plugins = processor.options?.hastPlugins;

            if (!plugins) {
              throw new Error('Guide markup requires the Satteri HTML processor.');
            }

            plugins.push(guideMarkup(path.join(__dirname, '.api-cache/api.json'), siteBuild.basePath));
          }

          if (command === 'build') {
            buildApi = pinBuildApi(path.join(__dirname, '.api-cache'));
            process.env['EXOJS_BUILD_API'] = `./.api-cache/${path.basename(buildApi)}`;
          } else {
            delete process.env['EXOJS_BUILD_API'];
          }
        },
        'astro:server:setup': ({ server, logger }) => {
          const root = path.resolve(__dirname, '..');
          const directories = globSync(['src', 'packages/*/src', 'packages/exojs-config/typescript'], { cwd: root });
          server.watcher.add(
            [
              ...directories,
              ...globSync(
                apiPatterns.filter(pattern => !pattern.endsWith('/**/*')),
                { cwd: root },
              ),
            ].map(file => path.join(root, file)),
          );
          let debounce: NodeJS.Timeout | undefined;
          server.watcher.on('all', (_, file) => {
            if (!apiPatterns.some(pattern => path.matchesGlob(path.relative(root, file), pattern))) {
              return;
            }

            clearTimeout(debounce);
            debounce = setTimeout(() => {
              execFile(process.execPath, apiCommand, { cwd: __dirname }, (error, stdout, stderr) => {
                if (error) {
                  logger.error(stderr || error.message);
                } else {
                  logger.info(stdout.trim());
                }
              });
            }, 300);
          });
        },
        'astro:build:done': ({ dir }) => {
          const output = fileURLToPath(dir);

          try {
            writeProvisionalSiteBuild(output, siteBuild, buildApi);
          } finally {
            delete process.env['EXOJS_BUILD_API'];
            rmSync(buildApi, { force: true });
          }
        },
      },
    },
    ...codecovIntegrations,
  ],
  output: 'static',
  base: siteBuild.basePath,
  redirects: {
    '/playground/tools': `${siteBuild.basePath}playground/`,
  },
  markdown: {
    syntaxHighlight: 'shiki',
    shikiConfig: {
      themes: SHIKI_THEMES,
    },
  },
  build: {
    assets: '_astro',
    // The static API reference repeats these styles across thousands of pages.
    inlineStylesheets: 'never',
  },
  vite: {
    // Serve the pre-composition Stable snapshot at the public address in
    // astro preview. Returning a path bypasses proxying entirely.
    preview: {
      proxy:
        siteBuild.basePath === '/ExoJS/' && existsSync(path.join(__dirname, 'dist/_publication/index.html'))
          ? {
              '/ExoJS/blog/': {
                bypass: request => (request.url ?? '/ExoJS/blog/').replace('/ExoJS/blog/', '/ExoJS/_publication/'),
              },
            }
          : undefined,
    },
    define: {
      __EXOJS_SITE_BUILD__: JSON.stringify(siteBuild),
      __EXOJS_GALLERY_FINGERPRINT__: JSON.stringify(getGalleryRuntimeFingerprint()),
    },
    resolve: {
      alias: {
        '~examples': path.resolve(__dirname, '../examples'),
      },
    },
    server: {
      fs: {
        allow: ['..'],
      },
      watch: {
        // Sync and build output, not sources: a site build or examples sync
        // beside the dev server rewrites thousands of files here, and watching
        // them exhausts the process's file handles (EMFILE) and hangs the server.
        ignored: ['**/dist/**', '**/public/examples/**', '**/public/assets/**', '**/public/vendor/**'],
      },
    },
    build: {
      target: 'es2022',
      // Monaco core is irreducibly large (~4.5 MB) and is now lazy-loaded via a
      // dynamic import in Editor.ts - it is not on the initial render path. The
      // default 500 kB limit would always fire for this lazy vendor chunk, which
      // is a false positive after the real code-splitting work has been done.
      chunkSizeWarningLimit: 5500,
      rollupOptions: {
        onwarn(warning, warn) {
          // Astro carries propagated styles and links in this generated module's exports.
          if (isGeneratedAstroDirective(warning, path.resolve(__dirname, 'src/content'))) {
            return;
          }

          warn(warning);
        },
        output: {
          manualChunks(id) {
            // Shared preload calls must not pull the editor into unrelated pages.
            if (id === '\0vite/preload-helper.js') {
              return 'shared-runtime';
            }

            // Monaco editor core - isolated so its hash is stable across
            // app-code changes and workers/language-packs are kept separate
            // by Monaco's own internal dynamic imports.
            if (id.includes('/node_modules/monaco-editor/')) {
              return 'vendor-monaco';
            }

            // React runtime - shared by all hydrated islands; stable vendor chunk.
            if (
              id.includes('/node_modules/react/') ||
              id.includes('/node_modules/react-dom/') ||
              id.includes('/node_modules/@astrojs/react/') ||
              id.includes('/node_modules/@monaco-editor/react/')
            ) {
              return 'vendor-react';
            }
          },
        },
      },
    },
    optimizeDeps: {
      // Monaco's ESM build is large and complex - exclude it from Vite's
      // pre-bundler (esbuild) so it's served directly from node_modules in
      // dev and code-split naturally by Rollup in production.
      exclude: ['monaco-editor'],
    },
  },
});
