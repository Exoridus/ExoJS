/**
 * Measures the native transitions and the vendored PixelFX atlases through the same
 * Director, at 320 x 180 and 30 fps with manually stepped frames.
 *
 *   pnpm build && pnpm --filter "./packages/*" build
 *   node scripts/pixelfx-transitions/compare.ts [--backend webgpu|webgl2] [--repeats 3]
 *
 * Writes tools/pixelfx-transitions/native-comparison.json and contact sheets into the
 * untracked visual-review capture directory.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';

const root = resolve(import.meta.dirname, '../..');
const { values } = parseArgs({ options: { backend: { type: 'string', default: 'webgpu' }, repeats: { type: 'string', default: '3' } } });
const backend = values.backend as 'webgpu' | 'webgl2';
const repeats = Number(values.repeats);
const manifest = JSON.parse(readFileSync(join(root, 'examples/assets/images/pixelfx-transitions.json'), 'utf8')) as {
  width: number;
  height: number;
  fps: number;
  effects: Array<{ id: string; file: string; frameCount: number; columns: number; coverEnd: number; sourceDuration: number }>;
};
const bundle = buildSync({
  entryPoints: [join(root, 'scripts/pixelfx-transitions/native-harness.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  write: false,
  absWorkingDir: root,
  tsconfigRaw: '{}',
  logLevel: 'error',
}).outputFiles[0]!.text;
const server = createServer((request, response) => {
  const url = request.url ?? '/';

  if (url === '/') {
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><body style="margin:0"><script src="/bundle.js"></script></body>');
  } else if (url === '/bundle.js') {
    response.setHeader('content-type', 'text/javascript');
    response.end(bundle);
  } else if (url.startsWith('/atlas/')) {
    response.setHeader('content-type', 'image/png');
    response.end(readFileSync(join(root, 'examples/assets/images', url.slice(7))));
  } else {
    response.statusCode = 404;
    response.end();
  }
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const port = (server.address() as { port: number }).port;
const browser = await chromium.launch(
  automatedBrowserOptions('chromium', {
    channel: 'chromium',
    headless: true,
    args:
      backend === 'webgpu'
        ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-webgpu-developer-features']
        : ['--enable-webgl', '--ignore-gpu-blocklist'],
  }),
);

interface Run {
  backend: string;
  adapter: string | null;
  gpuTiming: boolean;
  baselineMemory: number;
  frameCount: number;
  neither: number[];
  delta: number[];
  cpu: number[];
  gpu: Array<number | null>;
  drawCalls: number[];
  passes: number[];
  memory: number[];
  uploads: number[];
  firstFrameVersusA: number;
  lastFrameVersusB: number;
  sceneAVersusB: number;
  hashes: string[];
  sheet: string;
}

const median = (list: number[]): number => {
  const sorted = [...list].sort((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

const mean = (list: number[]): number => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
const round = (value: number, digits = 4): number => Number(value.toFixed(digits));

const cases = [
  ...manifest.effects.map(effect => ({ kind: 'pixelfx' as const, id: effect.id, totalSeconds: effect.sourceDuration, effect })),
  { kind: 'native' as const, id: 'burn-away', totalSeconds: 3 },
  { kind: 'native' as const, id: 'pixel-dissolve', totalSeconds: 2.2 },
  { kind: 'native' as const, id: 'star-iris', totalSeconds: 2.2 },
  { kind: 'native' as const, id: 'particle-dissolve-reconstruct', totalSeconds: 2.2 },
  { kind: 'native' as const, id: 'particle-morph', totalSeconds: 2.2 },
];
const results: Array<Record<string, unknown>> = [];
const sheets = join(root, '.workspace/visual-review/current');
mkdirSync(sheets, { recursive: true });

for (const item of cases) {
  const runs: Run[] = [];

  for (let repeat = 0; repeat < repeats; repeat++) {
    const page = await browser.newPage({ viewport: { width: 400, height: 260 }, deviceScaleFactor: 1 });
    page.on('pageerror', error => console.error('[pageerror]', String(error)));
    await page.goto(`http://127.0.0.1:${port}/`);
    const spec = {
      backend,
      kind: item.kind,
      id: item.id,
      totalSeconds: item.totalSeconds,
      ...('effect' in item
        ? {
            atlasUrl: `/atlas/${item.effect.file}`,
            effect: { ...item.effect, width: manifest.width, height: manifest.height, fps: manifest.fps },
          }
        : {}),
    };
    runs.push(
      (await page.evaluate(async s => (window as unknown as { runCase(spec: unknown): Promise<unknown> }).runCase(s), spec)) as Run,
    );
    await page.close();
  }

  const first = runs[0]!;
  const series = first.neither;
  const covered = series.map((value, index) => (value >= 0.99 ? index : -1)).filter(index => index >= 0);
  const variation = series.slice(1).reduce((sum, value, index) => sum + Math.abs(value - series[index]!), 0);
  const peak = Math.max(...series);
  const jumps = series.slice(1).map((value, index) => Math.abs(value - series[index]!));
  const cpuFrames = runs.map(run => mean(run.cpu.slice(3)));
  const gpuFrames = runs.map(run => run.gpu.filter((value): value is number => value !== null)).filter(list => list.length > 0);
  writeFileSync(join(sheets, `transition-${item.kind}-${item.id}-${backend}.png`), Buffer.from(first.sheet.split(',')[1]!, 'base64'));
  results.push({
    kind: item.kind,
    id: item.id,
    backend: first.backend,
    adapter: first.adapter,
    totalSeconds: item.totalSeconds,
    frames: first.frameCount,
    deterministic: runs.every(
      run => run.hashes.length === first.hashes.length && run.hashes.every((hash, index) => hash === first.hashes[index]),
    ),
    firstFrameMeanAbsVersusOutgoing: round(first.firstFrameVersusA, 3),
    lastFrameMeanAbsVersusIncoming: round(first.lastFrameVersusB, 3),
    outgoingVersusIncomingMeanAbs: round(first.sceneAVersusB, 3),
    alteredCoverage: series.map(value => round(value, 3)),
    alteredCoverageSampled: Object.fromEntries(
      [0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60, 66].filter(index => index < series.length).map(index => [index, round(series[index]!, 3)]),
    ),
    fullCover: covered.length === 0 ? null : { firstFrame: covered[0], lastFrame: covered.at(-1), frames: covered.length },
    peakAlteredCoverage: round(peak, 3),
    variationOverIdeal: round(variation / (2 * peak || 1), 3),
    maxCoverageJumpPerFrame: round(Math.max(...jumps), 3),
    meanFrameDelta: round(mean(first.delta), 3),
    maxFrameDelta: round(Math.max(...first.delta), 3),
    cpuMsPerFrameMedianOfRuns: round(median(cpuFrames), 3),
    cpuMsPerFrameP95: round([...first.cpu.slice(3)].sort((a, b) => a - b)[Math.floor(0.95 * (first.cpu.length - 4))] ?? 0, 3),
    cpuMsPerFramePeak: round(Math.max(...first.cpu.slice(3)), 3),
    gpuMsPerFrame: gpuFrames.length === 0 ? null : round(median(gpuFrames.map(mean)), 3),
    gpuTimingAvailable: first.gpuTiming,
    drawCallsMedian: median(first.drawCalls),
    drawCallsMax: Math.max(...first.drawCalls),
    renderPassesMedian: median(first.passes),
    baselineGpuMemoryBytes: first.baselineMemory,
    peakGpuMemoryBytes: Math.max(...first.memory),
    textureUploadBytesTotal: first.uploads.reduce((a, b) => a + b, 0),
    textureUploadBytesPeakFrame: Math.max(...first.uploads),
  });
  console.log(item.kind, item.id, 'done');
}

writeFileSync(
  join(root, `tools/pixelfx-transitions/native-comparison${backend === 'webgpu' ? '' : `-${backend}`}.json`),
  `${JSON.stringify({ width: manifest.width, height: manifest.height, fps: manifest.fps, repeats, results }, null, 2)}\n`,
);
await browser.close();
server.close();
