/**
 * Automated hardware qualification, correctness, benchmark, bundle-size, and
 * visual-evidence runner for `experiments/spatial-next`.
 *
 * Usage (from repository root or worktree root):
 *   node --import tsx experiments/spatial-next/bench/run-suite.ts --mode all
 *   node --import tsx experiments/spatial-next/bench/run-suite.ts --mode correctness
 *   node --import tsx experiments/spatial-next/bench/run-suite.ts --mode bench
 *   node --import tsx experiments/spatial-next/bench/run-suite.ts --mode visuals
 *   node --import tsx experiments/spatial-next/bench/run-suite.ts --mode three --three <path/to/three.module.js>
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { chromium } from 'playwright';
import { build, createServer, type Plugin, type ViteDevServer } from 'vite';

import { correctnessExitCode } from './qualificationStatus';

const HERE = dirname(fileURLToPath(import.meta.url));
const EXP_ROOT = resolve(HERE, '..');
const REPO_ROOT = resolve(EXP_ROOT, '..', '..');
const ENGINE_SRC = resolve(REPO_ROOT, 'src');

const EXTENSION_ROOTS = [
  resolve(REPO_ROOT, 'packages/exojs-vfx'),
  resolve(REPO_ROOT, 'packages/exojs-physics'),
  resolve(REPO_ROOT, 'packages/exojs-particles'),
  resolve(REPO_ROOT, 'packages/exojs-lighting'),
  resolve(REPO_ROOT, 'packages/exojs-tilemap'),
];

const PACKAGE_ALIASES: Array<{ find: string; replacement: string }> = [
  { find: '@codexo/exojs/vfx/lighting', replacement: resolve(REPO_ROOT, 'packages/exojs-vfx/src/lighting/index.ts') },
  { find: '@codexo/exojs/vfx/formats', replacement: resolve(REPO_ROOT, 'packages/exojs-vfx/src/formats/index.ts') },
  { find: '@codexo/exojs/vfx', replacement: resolve(REPO_ROOT, 'packages/exojs-vfx/src/index.ts') },
  { find: '@codexo/exojs/lighting', replacement: resolve(REPO_ROOT, 'packages/exojs-lighting/src/index.ts') },
  { find: '@codexo/exojs/particles', replacement: resolve(REPO_ROOT, 'packages/exojs-particles/src/index.ts') },
  { find: '@codexo/exojs/tilemap', replacement: resolve(REPO_ROOT, 'packages/exojs-tilemap/src/index.ts') },
  { find: '@codexo/exojs/physics', replacement: resolve(REPO_ROOT, 'packages/exojs-physics/src/index.ts') },
  { find: '@codexo/exojs/renderer-sdk', replacement: resolve(ENGINE_SRC, 'renderer-sdk.ts') },
  { find: '@codexo/exojs/extensions', replacement: resolve(ENGINE_SRC, 'extensions/index.ts') },
  { find: '@codexo/exojs', replacement: resolve(ENGINE_SRC, 'index.ts') },
];

const shaderTextPlugin = (): Plugin => ({
  name: 'spatial-next-shaders',
  enforce: 'pre',
  load(id) {
    const clean = id.split('?')[0]!;

    if (clean.endsWith('.vert') || clean.endsWith('.frag') || clean.endsWith('.glsl') || clean.endsWith('.wgsl')) {
      const text = readFileSync(clean, 'utf8');

      return `export default ${JSON.stringify(text)};`;
    }

    return null;
  },
});

const engineHashPlugin = (): Plugin => ({
  name: 'spatial-next-engine-hash',
  enforce: 'pre',
  resolveId(source, importer) {
    if (!source.startsWith('#')) {
      return null;
    }

    const tail = source.slice(1);
    const resolveInRoot = (srcRoot: string): string | null => {
      const candidates =
        tail.endsWith('.vert') || tail.endsWith('.frag') || tail.endsWith('.wgsl') || tail.endsWith('.glsl')
          ? [resolve(srcRoot, tail)]
          : [`${resolve(srcRoot, tail)}.ts`, resolve(srcRoot, tail, 'index.ts')];

      for (const candidate of candidates) {
        if (candidate.startsWith(`${srcRoot}${sep}`) && statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
          return candidate;
        }
      }

      return null;
    };

    if (importer !== undefined) {
      const cleanImporter = resolve(importer.split('?')[0]!);

      for (const pkgRoot of EXTENSION_ROOTS) {
        if (cleanImporter.startsWith(`${pkgRoot}${sep}`)) {
          const hit = resolveInRoot(resolve(pkgRoot, 'src'));

          if (hit !== null) {
            return hit;
          }
        }
      }
    }

    return resolveInRoot(ENGINE_SRC);
  },
});

const createViteConfig = (threeModulePath?: string) => ({
  root: HERE,
  server: {
    host: '127.0.0.1',
    port: 0,
    fs: { allow: [REPO_ROOT, ...(threeModulePath ? [dirname(resolve(threeModulePath))] : [])] },
  },
  resolve: {
    conditions: ['@codexo/exojs-source', 'browser', 'module', 'import', 'default'],
    alias: PACKAGE_ALIASES,
  },
  define: {
    __DEV__: 'false',
    __VERSION__: JSON.stringify('0.22.0-research'),
    __REVISION__: JSON.stringify('spatial-next'),
  },
  plugins: [engineHashPlugin(), shaderTextPlugin()],
  logLevel: 'error' as const,
});

const startLabServer = async (threeModulePath?: string): Promise<{ server: ViteDevServer; baseUrl: string }> => {
  const server = await createServer(createViteConfig(threeModulePath));
  await server.listen();
  const baseUrl = server.resolvedUrls!.local[0]!.replace(/\/$/, '');

  return { server, baseUrl };
};

const parseArgs = (): {
  mode: string;
  outDir: string;
  threePath: string | undefined;
  warmup: number;
  frames: number;
  software: boolean;
  filter: string[];
} => {
  const args = process.argv.slice(2);
  let mode = 'all';
  let outDir = resolve(REPO_ROOT, '.workspace/visual-review/current/spatial-next');
  let threePath: string | undefined;
  let warmup = 18;
  let frames = 60;
  let software = false;
  let filter: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i];

    if (a === '--mode' && args[i + 1]) {
      mode = args[++i]!;
    } else if ((a === '--out' || a === '--out-dir') && args[i + 1]) {
      outDir = resolve(args[++i]!);
    } else if (a === '--three' && args[i + 1]) {
      threePath = resolve(args[++i]!);
    } else if (a === '--warmup' && args[i + 1]) {
      warmup = Number(args[++i]);
    } else if (a === '--frames' && args[i + 1]) {
      frames = Number(args[++i]);
    } else if (a === '--software') {
      software = true;
    } else if (a === '--filter' && args[i + 1]) {
      filter = args[++i]!.split(',').filter(Boolean);
    } else {
      throw new Error(`Unknown or incomplete argument: ${a}`);
    }
  }

  if (!['all', 'correctness', 'bench', 'pure2d', 'bundle', 'three', 'visuals'].includes(mode)) {
    throw new Error(`Unknown mode: ${mode}`);
  }
  if (!Number.isInteger(warmup) || warmup < 0 || !Number.isInteger(frames) || frames < 1) {
    throw new Error('warmup must be a nonnegative integer and frames a positive integer.');
  }

  return { mode, outDir, threePath, warmup, frames, software, filter };
};

const launchChromium = async (software: boolean) =>
  chromium.launch({
    ...(process.env.EXOJS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.EXOJS_CHROMIUM_EXECUTABLE } : { channel: 'chromium' }),
    headless: true,
    args: [
      '--force-device-scale-factor=1',
      '--enable-unsafe-webgpu',
      ...(software
        ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--use-vulkan=swiftshader', '--enable-features=Vulkan']
        : []),
    ],
  });

const sourceProvenance = (outDir: string) => {
  const paths = execFileSync(
    'git',
    [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      'src',
      'packages',
      'experiments/spatial-next',
      'package.json',
      'pnpm-lock.yaml',
    ],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter(Boolean)
    .sort();
  const files = paths.map(path => ({
    path,
    sha256: createHash('sha256')
      .update(readFileSync(resolve(REPO_ROOT, path)))
      .digest('hex'),
  }));
  const manifest = JSON.stringify(files);
  writeFileSync(resolve(outDir, 'source-manifest.json'), JSON.stringify(files, null, 2));
  const patch = execFileSync('git', ['diff', '--binary', 'HEAD'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  writeFileSync(resolve(outDir, 'source.patch'), patch);

  return {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(),
    trackedChanges: execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(),
    manifestSha256: createHash('sha256').update(manifest).digest('hex'),
    trackedSourcePatchSha256: createHash('sha256').update(patch).digest('hex'),
    files: files.length,
    node: process.version,
  };
};

const convertToGif = (webmPath: string, gifPath: string): boolean => {
  try {
    execFileSync(
      'ffmpeg',
      [
        '-y',
        '-i',
        webmPath,
        '-vf',
        'fps=15,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=192[p];[s1][p]paletteuse=dither=bayer',
        gifPath,
      ],
      { stdio: 'ignore' },
    );

    return true;
  } catch {
    return false;
  }
};

const measureBundleImpact = async (outDir: string) => {
  const tmpBase = resolve(outDir, '_bundle_pristine');
  const tmpWith = resolve(outDir, '_bundle_with_spatial');
  const sumJsBytes = async (entryHtml: string, out: string) => {
    const res = await build({
      ...createViteConfig(),
      build: {
        outDir: out,
        emptyOutDir: true,
        minify: 'esbuild',
        rollupOptions: { input: entryHtml },
      },
    });
    let raw = 0;
    let gzip = 0;
    const outputs = Array.isArray(res) ? res : [res];

    for (const o of outputs) {
      if ('output' in o) {
        for (const chunk of o.output) {
          if (chunk.type === 'chunk') {
            const buf = Buffer.from(chunk.code, 'utf8');
            raw += buf.byteLength;
            gzip += gzipSync(buf).byteLength;
          }
        }
      }
    }

    return { raw, gzip };
  };

  const pristine = await sumJsBytes(resolve(HERE, 'pure2d.html'), tmpBase);
  const withSpatial = await sumJsBytes(resolve(HERE, 'pure2d-with-import.html'), tmpWith);

  return {
    pristineRawBytes: pristine.raw,
    pristineGzipBytes: pristine.gzip,
    withSpatialRawBytes: withSpatial.raw,
    withSpatialGzipBytes: withSpatial.gzip,
    deltaRawBytes: withSpatial.raw - pristine.raw,
    deltaGzipBytes: withSpatial.gzip - pristine.gzip,
  };
};

const main = async (): Promise<void> => {
  const { mode, outDir, threePath, warmup, frames, software, filter } = parseArgs();
  mkdirSync(outDir, { recursive: true });

  const autoThree = resolve(REPO_ROOT, '.workspace/spatial-bench-three/node_modules/three/build/three.module.js');
  const resolvedThree = threePath ?? (existsSync(autoThree) ? autoThree : undefined);

  const { server, baseUrl } = await startLabServer(resolvedThree);
  const browser = await launchChromium(software);
  const report: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    mode,
    inspectedProductionBaselineRevision: 'e96da18a200a8b32fca191f794d6266eddf714ae',
    provenance: sourceProvenance(outDir),
    browser: browser.version(),
    requestedAdapter: software ? 'software' : 'hardware',
    warmupFrames: warmup,
    measureFrames: frames,
    filter,
  };

  try {
    const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
    page.on('pageerror', err => console.error('[PAGEERROR]', err.message));
    page.on('console', msg => {
      if (msg.type() === 'error' || msg.text().startsWith('[BENCH]')) {
        console.log(`[PAGE ${msg.type()}]`, msg.text());
      }
    });

    await page.goto(`${baseUrl}/lab.html`, { waitUntil: 'networkidle' });

    const adapter = await page.evaluate(() =>
      (window as unknown as { __SPATIAL_LAB__: { probeAdapter(): Promise<unknown> } }).__SPATIAL_LAB__.probeAdapter(),
    );
    report.adapter = adapter;
    console.log('Actual Adapter Provenance:', JSON.stringify(adapter, null, 2));
    const adapterText = JSON.stringify(adapter);
    if (!software && /swiftshader|llvmpipe|lavapipe|software/i.test(adapterText)) {
      throw new Error('Software adapter detected in a hardware run. Re-run with --software to record software-only evidence.');
    }

    if (mode === 'all' || mode === 'correctness') {
      console.log('\n=== Running Dual-Backend Correctness Suite ===');
      const glCorr = await page.evaluate(() =>
        (window as unknown as { __SPATIAL_LAB__: { runCorrectness(b: string): Promise<unknown> } }).__SPATIAL_LAB__.runCorrectness(
          'webgl2',
        ),
      );
      const gpuCorr = await page.evaluate(() =>
        (window as unknown as { __SPATIAL_LAB__: { runCorrectness(b: string): Promise<unknown> } }).__SPATIAL_LAB__.runCorrectness(
          'webgpu',
        ),
      );
      report.correctness = { webgl2: glCorr, webgpu: gpuCorr };
      process.exitCode = correctnessExitCode(report.correctness);
      console.log('WebGL2 Correctness:', JSON.stringify(glCorr, null, 2));
      console.log('WebGPU Correctness:', JSON.stringify(gpuCorr, null, 2));
    }

    if (mode === 'all' || mode === 'bench') {
      console.log(`\n=== Running ${software ? 'Software-Adapter' : 'Hardware'} Benchmarks (warmup=${warmup}, frames=${frames}) ===`);
      const glBench = await page.evaluate(
        opts =>
          (
            window as unknown as { __SPATIAL_LAB__: { runBenchmarks(b: string, o: unknown): Promise<unknown> } }
          ).__SPATIAL_LAB__.runBenchmarks('webgl2', opts),
        { warmupFrames: warmup, measureFrames: frames, filter },
      );
      const gpuBench = await page.evaluate(
        opts =>
          (
            window as unknown as { __SPATIAL_LAB__: { runBenchmarks(b: string, o: unknown): Promise<unknown> } }
          ).__SPATIAL_LAB__.runBenchmarks('webgpu', opts),
        { warmupFrames: warmup, measureFrames: frames, filter },
      );
      report.benchmarks = { webgl2: glBench, webgpu: gpuBench };
      console.log('Benchmarks completed:', (glBench as unknown[]).length, 'WebGL2 +', (gpuBench as unknown[]).length, 'WebGPU workloads.');
    }

    if (mode === 'all' || mode === 'pure2d') {
      console.log('\n=== Running Pure-2D Control & Unused-Import Verification ===');
      const pure2dResults: unknown[] = [];

      for (const b of ['webgl2', 'webgpu'] as const) {
        const p1 = await browser.newPage({ viewport: { width: 960, height: 600 } });
        await p1.goto(`${baseUrl}/pure2d.html`, { waitUntil: 'networkidle' });
        pure2dResults.push(
          await p1.evaluate(
            bk => (window as unknown as { __RUN_PURE_2D__(v: string, b: string): Promise<unknown> }).__RUN_PURE_2D__('pristine-2d', bk),
            b,
          ),
        );
        await p1.close();

        const p2 = await browser.newPage({ viewport: { width: 960, height: 600 } });
        await p2.goto(`${baseUrl}/pure2d-with-import.html`, { waitUntil: 'networkidle' });
        pure2dResults.push(
          await p2.evaluate(
            bk => (window as unknown as { __RUN_PURE_2D_WITH_IMPORT__(b: string): Promise<unknown> }).__RUN_PURE_2D_WITH_IMPORT__(bk),
            b,
          ),
        );
        await p2.close();
      }

      report.pure2d = pure2dResults;
      console.log('Pure 2D Controls:', JSON.stringify(pure2dResults, null, 2));
    }

    if (mode === 'all' || mode === 'bundle') {
      console.log('\n=== Measuring Production Bundle Footprint ===');
      const bundle = await measureBundleImpact(outDir);
      report.bundleImpact = bundle;
      console.log('Bundle Impact:', JSON.stringify(bundle, null, 2));
    }

    if ((mode === 'all' || mode === 'three') && resolvedThree !== undefined) {
      console.log('\n=== Running Unmatched Three.js Reference Benchmark ===');
      const threePage = await browser.newPage({ viewport: { width: 960, height: 600 } });
      await threePage.goto(`${baseUrl}/three-matched.html`, { waitUntil: 'networkidle' });
      const threeFsUrl = `/@fs/${resolvedThree.replaceAll('\\', '/')}`;
      const threeRes = await threePage.evaluate(
        ([url, opts]) =>
          (window as unknown as { __RUN_THREE_MATCHED__(u: string, o: unknown): Promise<unknown> }).__RUN_THREE_MATCHED__(url, opts),
        [threeFsUrl, { warmupFrames: warmup, measureFrames: frames, filter }] as const,
      );
      await threePage.close();
      report.threeReference = threeRes;
      console.log('Unmatched Three.js Reference Results:', JSON.stringify(threeRes, null, 2));
    } else if (mode === 'three') {
      throw new Error(
        'Three.js not found; pass --three <path/to/three.module.js> or install pinned three in .workspace/spatial-bench-three.',
      );
    }

    if (mode === 'all' || mode === 'visuals') {
      console.log('\n=== Capturing Visual Evidence (Screenshots + Motion Clips) ===');
      await page.goto(`${baseUrl}/lab.html`, { waitUntil: 'networkidle' });

      // 1. Exp 1 HD-2D screenshots (WebGPU + WebGL2 parity + bridge over/under moment)
      await page.evaluate(async () => {
        const lab = (window as unknown as { __SPATIAL_LAB__: Record<string, (...a: unknown[]) => unknown> }).__SPATIAL_LAB__;
        await lab.mountScene!('hd2d', 'webgpu');
        lab.setSceneOption!('time', 1.4);
        await lab.stepScene!(1 / 60, 4);
      });
      await page.screenshot({ path: resolve(outDir, 'exp1-hd2d-webgpu.png') });

      await page.evaluate(async () => {
        const lab = (window as unknown as { __SPATIAL_LAB__: Record<string, (...a: unknown[]) => unknown> }).__SPATIAL_LAB__;
        await lab.mountScene!('hd2d', 'webgl2');
        lab.setSceneOption!('time', 1.4);
        await lab.stepScene!(1 / 60, 4);
      });
      await page.screenshot({ path: resolve(outDir, 'exp1-hd2d-webgl2.png') });

      // Close angle showing hero walking UNDER the arch bridge while top hero walks OVER
      await page.evaluate(async () => {
        const lab = (window as unknown as { __SPATIAL_LAB__: Record<string, (...a: unknown[]) => unknown> }).__SPATIAL_LAB__;
        await lab.mountScene!('hd2d', 'webgpu');
        lab.setSceneOption!('cameraYaw', 0.12);
        lab.setSceneOption!('time', 4.4);
        await lab.stepScene!(1 / 60, 4);
      });
      await page.screenshot({ path: resolve(outDir, 'exp1-hd2d-bridge-intersection.png') });

      // 2. Exp 2 Native Spatial Observatory (WBOIT Perspective + Orthographic + Ray Picked)
      await page.evaluate(async () => {
        const lab = (window as unknown as { __SPATIAL_LAB__: Record<string, (...a: unknown[]) => unknown> }).__SPATIAL_LAB__;
        await lab.mountScene!('observatory', 'webgpu');
        lab.setSceneOption!('transparencyMode', 'wboit');
        lab.setSceneOption!('projection', 'perspective');
        lab.setSceneOption!('selectedPickIndex', 2);
        lab.setSceneOption!('time', 2.2);
        await lab.stepScene!(1 / 60, 4);
      });
      await page.screenshot({ path: resolve(outDir, 'exp2-observatory-wboit.png') });

      await page.evaluate(async () => {
        const lab = (window as unknown as { __SPATIAL_LAB__: Record<string, (...a: unknown[]) => unknown> }).__SPATIAL_LAB__;
        lab.setSceneOption!('projection', 'orthographic');
        lab.setSceneOption!('selectedPickIndex', 4);
        lab.setSceneOption!('time', 3.4);
        await lab.stepScene!(1 / 60, 4);
      });
      await page.screenshot({ path: resolve(outDir, 'exp2-observatory-ortho.png') });

      // 3. Exp 3 Hybrid Forge (Physics + GPU FluidField + Animation + UI)
      await page.evaluate(async () => {
        const lab = (window as unknown as { __SPATIAL_LAB__: Record<string, (...a: unknown[]) => unknown> }).__SPATIAL_LAB__;
        await lab.mountScene!('hybrid', 'webgpu');
        await lab.stepScene!(1 / 60, 75);
        lab.setSceneOption!('burst', true);
        await lab.stepScene!(1 / 60, 35);
      });
      await page.screenshot({ path: resolve(outDir, 'exp3-hybrid-forge-webgpu.png') });

      await page.evaluate(async () => {
        const lab = (window as unknown as { __SPATIAL_LAB__: Record<string, (...a: unknown[]) => unknown> }).__SPATIAL_LAB__;
        await lab.mountScene!('hybrid', 'webgl2');
        await lab.stepScene!(1 / 60, 75);
        lab.setSceneOption!('burst', true);
        await lab.stepScene!(1 / 60, 35);
      });
      await page.screenshot({ path: resolve(outDir, 'exp3-hybrid-forge-webgl2.png') });

      await page.evaluate(async () => {
        await (window as unknown as { __SPATIAL_LAB__: { unmountScene(): Promise<void> } }).__SPATIAL_LAB__.unmountScene();
      });

      // Motion clips (short 3-second WebM + GIF recordings via isolated Playwright video contexts)
      const clipSpecs: readonly { id: 'hd2d' | 'observatory' | 'hybrid'; file: string; steps: number }[] = [
        { id: 'hd2d', file: 'exp1-hd2d-motion', steps: 150 },
        { id: 'observatory', file: 'exp2-observatory-motion', steps: 150 },
        { id: 'hybrid', file: 'exp3-hybrid-forge-motion', steps: 150 },
      ];

      const videos: string[] = [];

      for (const clip of clipSpecs) {
        const vctx = await browser.newContext({
          viewport: { width: 960, height: 600 },
          recordVideo: { dir: outDir, size: { width: 960, height: 600 } },
        });
        const vpage = await vctx.newPage();
        await vpage.goto(`${baseUrl}/lab.html`, { waitUntil: 'networkidle' });
        await vpage.evaluate(
          async ({ id, steps }) => {
            const lab = (window as unknown as { __SPATIAL_LAB__: Record<string, (...a: unknown[]) => unknown> }).__SPATIAL_LAB__;
            await lab.mountScene!(id, 'webgpu');

            for (let i = 0; i < steps; i++) {
              if (id === 'observatory' && i === 75) {
                lab.setSceneOption!('projection', 'orthographic');
                lab.setSceneOption!('selectedPickIndex', 3);
              }

              if (id === 'hybrid' && (i === 45 || i === 100)) {
                lab.setSceneOption!('burst', true);
              }

              await lab.stepScene!(1 / 60, 1);
            }

            await lab.unmountScene!();
          },
          { id: clip.id, steps: clip.steps },
        );
        const video = vpage.video();
        await vctx.close();

        if (video !== null) {
          const savedPath = await video.path();
          const finalWebm = resolve(outDir, `${clip.file}.webm`);
          const finalGif = resolve(outDir, `${clip.file}.gif`);
          const data = readFileSync(savedPath);
          writeFileSync(finalWebm, data);
          convertToGif(finalWebm, finalGif);
          videos.push(`${clip.file}.webm`, `${clip.file}.gif`);
        }
      }

      report.visuals = {
        outputDir: outDir,
        screenshots: [
          'exp1-hd2d-webgpu.png',
          'exp1-hd2d-webgl2.png',
          'exp1-hd2d-bridge-intersection.png',
          'exp2-observatory-wboit.png',
          'exp2-observatory-ortho.png',
          'exp3-hybrid-forge-webgpu.png',
          'exp3-hybrid-forge-webgl2.png',
        ],
        clips: videos,
      };
    }
  } catch (error) {
    report.error = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
    console.error(error);
  } finally {
    const reportPath = resolve(outDir, `report-${mode}.json`);
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(`\nSaved JSON report to: ${reportPath}`);
    await browser.close();
    await server.close();
  }
};

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
