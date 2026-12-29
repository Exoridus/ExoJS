/// <reference lib="dom" />
/** Record native canvas/output. Run with Node 24 directly so serialized browser callbacks have no transpiler helpers. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium, firefox, type Frame, type Page } from 'playwright';

import type { PcmCapture, PcmCaptureBlock } from '../../../packages/exojs-audio-fx/src/PcmCapture.ts';
import { browserProfile } from '../../ci/browser-profiles.ts';
import { computeContentHash, hashTreeFiles } from '../../pages/site-manifest.ts';
import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../../source-hash.ts';
import { transpileExampleSource } from '../../transpile-examples.ts';

interface CaptureState {
  roots: Set<AudioNode>;
  originalConnect?: AudioNode['connect'];
  mix?: GainNode;
  silence?: ConstantSourceNode;
  recorder?: MediaRecorder;
  stream?: MediaStream;
  destination?: MediaStreamAudioDestinationNode;
  capture?: PcmCapture;
  chunks: Blob[];
  pcm: Float32Array[][];
  frames: number;
  rate: number;
  trace: Array<Omit<PcmCaptureBlock, 'channels'>>;
  errors: string[];
}

type CaptureWindow = typeof globalThis & {
  __musicalCapture: CaptureState;
  __EXAMPLE_RENDERER_STATUS__?: { phase: string; actual: string };
};

const EXAMPLES = ['musical-timeline-studio', 'sample-instruments', 'beat-intelligence-lab', 'musical-light-garden'];
const { values } = parseArgs({
  options: {
    output: { type: 'string', default: '.workspace/audio-evolution/showcases' },
    examples: { type: 'string', default: EXAMPLES.join(',') },
    executable: { type: 'string' },
    browser: { type: 'string', default: 'chromium' },
    headed: { type: 'boolean', default: false },
    preview: { type: 'string', default: 'tab' },
    backend: { type: 'string', default: 'webgl2' },
    port: { type: 'string', default: '4377' },
    inspect: { type: 'boolean', default: false },
    'sample-rate': { type: 'string' },
    'latency-hint': { type: 'string', default: 'interactive' },
  },
});
const root = resolve(import.meta.dirname, '../../..');
const output = resolve(root, values.output);
assert(output.startsWith(resolve(root, '.workspace') + sep), 'Captures must remain in .workspace.');
const examples = values.examples.split(',');
assert(
  examples.every(example => EXAMPLES.includes(example)),
  'Unknown showcase.',
);
assert(values.backend === 'webgl2' || values.backend === 'webgpu', 'Unknown backend.');
assert(values.browser === 'chromium' || values.browser === 'firefox', 'Unknown browser.');
assert(values.preview === 'tab' || values.preview === 'embedded', 'Unknown preview mode.');
const sampleRate = values['sample-rate'] === undefined ? undefined : Number(values['sample-rate']);
assert(sampleRate === undefined || [44100, 48000, 96000].includes(sampleRate), 'Unsupported capture sample rate.');
const latencyHint = values['latency-hint'];
assert(latencyHint === 'interactive' || latencyHint === 'balanced' || latencyHint === 'playback', 'Unsupported latency hint.');
const port = Number(values.port);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid port.');
await mkdir(output, { recursive: true });
const directory = await mkdtemp(join(output, 'run-'));
const base = `http://127.0.0.1:${port}/ExoJS/next`;
const delay = (ms: number): Promise<void> => new Promise(resolveDelay => setTimeout(resolveDelay, ms));
const hash = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
const treeHash = (path: string): string => computeContentHash(hashTreeFiles(path, file => !file.endsWith('.js')));
const runtimeHash = treeHash(join(root, 'dist/esm'));
const profile = browserProfile(`${values.browser}-${values.backend}`, process.env);
const headless = values.headed ? false : profile.headless;
assert.equal(hashSourceTree(coreSourceRoots(root)), readSourceStamp(join(root, 'dist')), 'Rebuild changed engine sources first.');
assert.equal(runtimeHash, treeHash(join(root, 'site/public/vendor/exojs/esm')), 'Synchronize the built native runtime first.');
const report = {
  schema: 1,
  sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  sourceStatus: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
  runtimeHash,
  harnessSha256: hash(await readFile(new URL(import.meta.url))),
  serverHarnessSha256: hash(await readFile(new URL('./serve-showcases.ts', import.meta.url))),
  browserFamily: values.browser,
  browserProfile: profile,
  headed: !headless,
  previewMode: values.preview,
  devToolbarEnabled: false,
  backend: values.backend,
  inspectedOnly: values.inspect,
  requestedContext: { sampleRate: sampleRate ?? 'browser default', latencyHint },
  scope:
    'Native browser canvas plus actual shared AudioContext output captured through MediaRecorder and PcmCapture. No physical speaker, input device, or acoustic latency measurement.',
  visualAcceptance: 'pending',
  startedAt: new Date().toISOString(),
  results: [] as Array<Record<string, unknown>>,
};
const log = createWriteStream(join(directory, 'server.log'));
const server = spawn(
  process.execPath,
  [join(import.meta.dirname, 'serve-showcases.ts'), '--site-root', join(root, 'site'), '--port', String(port)],
  {
    cwd: join(root, 'site'),
    env: { ...process.env, EXOJS_SITE_CHANNEL: 'next', ASTRO_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
server.stdout.pipe(log);
server.stderr.pipe(log);
let failed = false;

try {
  const deadline = Date.now() + 60000;

  while (true) {
    assert(server.exitCode === null, 'Owned Astro server exited.');

    try {
      if ((await fetch(`${base}/preview.html`, { signal: AbortSignal.timeout(1500) })).ok) {
        break;
      }
    } catch {
      /* Wait for the owned server. */
    }

    assert(Date.now() < deadline, 'Owned Astro server did not start.');
    await delay(250);
  }

  const browser = await (values.browser === 'firefox' ? firefox : chromium).launch({
    ...profile.launchOptions,
    ...(values.executable ? { executablePath: values.executable, channel: undefined } : {}),
    args: [...(profile.launchOptions.args ?? [])],
    headless,
  });

  try {
    for (const example of examples) {
      const location = join(directory, example);
      await mkdir(location);
      const sourceFile = join(root, 'examples/audio-fx', `${example}.ts`);
      const source = await readFile(sourceFile, 'utf8');
      const served = await readFile(join(root, 'site/public/examples/audio-fx', `${example}.ts`), 'utf8');
      assert.equal(
        await transpileExampleSource(source, sourceFile),
        await transpileExampleSource(served, sourceFile),
        'Stale served example.',
      );
      const result: Record<string, unknown> = {
        example,
        sourceSha256: hash(source),
        browser: browser.version(),
        errors: [],
        failedRequests: [],
        failedResponses: [],
        frameEvaluationErrors: [],
        complete: false,
      };
      report.results.push(result);
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, colorScheme: 'dark' });

      if (sampleRate !== undefined || latencyHint !== 'interactive') {
        await context.addInitScript(
          ({ sampleRate, latencyHint }: { sampleRate: number | undefined; latencyHint: AudioContextLatencyCategory }) => {
            const NativeAudioContext = globalThis.AudioContext;
            globalThis.AudioContext = class extends NativeAudioContext {
              constructor(options?: AudioContextOptions) {
                super({ ...options, ...(sampleRate === undefined ? {} : { sampleRate }), latencyHint });
              }
            };
          },
          { sampleRate, latencyHint: latencyHint as AudioContextLatencyCategory },
        );
      }

      if (values.backend === 'webgl2') {
        await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, value: undefined }));
      }

      // Observe destination connections before app startup. This only records the
      // native graph until capture begins; it never creates another AudioContext.
      await context.addInitScript(() => {
        const state: CaptureState = { roots: new Set(), chunks: [], pcm: [], frames: 0, rate: 0, trace: [], errors: [] };
        (globalThis as CaptureWindow).__musicalCapture = state;
        const original = AudioNode.prototype.connect;
        state.originalConnect = original;
        AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
          const value = Reflect.apply(original, this, args);

          if (args[0] === this.context.destination && !state.roots.has(this)) {
            state.roots.add(this);

            if (state.mix && this.context === state.mix.context) {
              Reflect.apply(original, this, [state.mix]);
            }
          }

          return value;
        } as typeof AudioNode.prototype.connect;
      });

      const observePage = (observed: Page): void => {
        observed.setDefaultTimeout(20000);
        observed.on('pageerror', error => (result['errors'] as string[]).push(`${observed.url()}: ${String(error)}`));
        observed.on('console', message => {
          if (message.type() === 'error') {
            (result['errors'] as string[]).push(`${observed.url()}: ${message.text()}`);
          }
        });
        observed.on('crash', () => (result['errors'] as string[]).push(`Page crashed: ${observed.url()}`));
        observed.on('requestfailed', request => {
          (result['failedRequests'] as unknown[]).push({ page: observed.url(), url: request.url(), failure: request.failure() });
        });
        observed.on('response', response => {
          if (response.status() >= 400) {
            (result['failedResponses'] as unknown[]).push({ page: observed.url(), url: response.url(), status: response.status() });
          }
        });
      };

      context.on('page', observePage);
      let page = await context.newPage();

      try {
        await page.goto(`${base}/en/playground/?version=current&example=audio-fx%2F${example}`, {
          waitUntil: 'domcontentloaded',
          timeout: 60000,
        });
        let shell: Page | undefined;

        if (values.preview === 'tab') {
          await page.locator('iframe[title^="Live demo:"]').waitFor({ state: 'visible' });
          await page.waitForFunction(() => {
            const element = document.querySelector<HTMLIFrameElement>('iframe[title^="Live demo:"]');

            return element && new URL(element.src).searchParams.has('project-key');
          });
          shell = page;
          await shell.locator('summary[aria-label="Preview options"]').click();
          const opened = shell.waitForEvent('popup');
          await shell.getByRole('button', { name: 'Open preview in new tab', exact: true }).click();
          page = await opened;
          // The canonical action first opens about:blank, then seeds the same
          // authored project and navigates. Its initial load is not readiness.
          await page.waitForURL(url => url.pathname.endsWith('/preview.html') && url.searchParams.has('source-key'), {
            waitUntil: 'domcontentloaded',
          });
        } else {
          await page.getByRole('button', { name: 'Expand preview', exact: true }).click();
        }

        let frame: Frame | undefined;
        const mountDeadline = Date.now() + 60000;

        while (true) {
          if (values.preview === 'tab') {
            frame = page.mainFrame();
          } else {
            const element = await page.locator('iframe[title^="Live demo:"]').elementHandle();
            frame = (await element?.contentFrame()) ?? undefined;
            await element?.dispose();
          }

          let status: CaptureWindow['__EXAMPLE_RENDERER_STATUS__'];

          try {
            status = await frame?.evaluate(() => (globalThis as CaptureWindow).__EXAMPLE_RENDERER_STATUS__);
          } catch (error) {
            const message = String(error);
            (result['frameEvaluationErrors'] as unknown[]).push({ url: frame?.url(), message });

            if (!/Execution context was destroyed|Frame was detached/.test(message)) {
              throw error;
            }
          }

          if (status?.phase === 'active') {
            assert.equal(status.actual, values.backend);
            result['renderer'] = status;
            break;
          }

          assert(status?.phase !== 'failed' && Date.now() < mountDeadline, `No active native example: ${JSON.stringify(result['errors'])}`);
          await delay(200);
        }

        assert(frame);
        result['previewUrl'] = frame.url();
        await shell?.close();
        const canvas = frame.locator('canvas').first();

        const shot = async (name: string): Promise<void> => {
          await canvas.screenshot({ path: join(location, `${name}.png`) });
        };

        const click = async (x: number, y: number): Promise<void> => {
          const box = await canvas.boundingBox();
          assert(box);
          await page.mouse.click(box.x + (x * box.width) / 1280, box.y + (y * box.height) / 720);
          await delay(100);
        };

        await delay(800);
        await shot('initial');

        if (values.inspect) {
          result['complete'] = true;
          continue;
        }

        if (example === 'musical-timeline-studio') {
          await click(86, 604);
        } else if (example === 'musical-light-garden') {
          await click(640, 380);
        } else if (example === 'sample-instruments') {
          await click(107, 617);
        } else {
          await click(48, 692);
        }

        await frame.waitForFunction(() =>
          [...(globalThis as CaptureWindow).__musicalCapture.roots].some(node => node.context.state === 'running'),
        );
        result['audio'] = await frame.evaluate(async (specifier: string) => {
          const { PcmCapture } = (await import(specifier)) as typeof import('../../../packages/exojs-audio-fx/src/index.ts');
          const state = (globalThis as CaptureWindow).__musicalCapture;
          const roots = [...state.roots];

          // These scenes retain their master bus. Freeze its established
          // destination routes before constructing the recorder's own nodes.
          if (state.originalConnect) {
            AudioNode.prototype.connect = state.originalConnect;
          }

          const audio = roots.find(node => node.context.state === 'running')?.context as AudioContext | undefined;

          if (!audio || roots.some(node => node.context !== audio)) {
            throw new Error('Expected one shared AudioContext.');
          }

          const canvas = document.querySelector('canvas');

          if (!canvas) {
            throw new Error('No native canvas.');
          }

          state.mix = audio.createGain();
          state.mix.channelCount = 2;
          state.mix.channelCountMode = 'explicit';
          roots.forEach(node => node.connect(state.mix!));
          // A music bus can have no active input channels during a rest. Keep
          // the recording tap active so those intervals remain actual silence.
          // This adds exactly zero to the parallel tap, not to the app's route.
          state.silence = audio.createConstantSource();
          state.silence.offset.value = 0;
          state.silence.connect(state.mix);
          state.silence.start();
          state.destination = audio.createMediaStreamDestination();
          state.mix.connect(state.destination);
          const capture = new PcmCapture({ source: state.mix, channels: 2, blockFrames: 4096, poolSize: 8 });
          state.capture = capture;
          state.rate = audio.sampleRate;
          capture.onData.add(block => {
            const { channels, ...trace } = block;
            state.trace.push(trace);

            if (state.frames + block.frames <= audio.sampleRate * 32) {
              state.pcm.push(channels.map(channel => channel.slice()));
              state.frames += block.frames;
            } else {
              state.errors.push('PCM capture exceeded its 32-second bound.');
            }
          });
          capture.onError.add(error => state.errors.push(String(error)));
          await capture.ready;
          capture.start();
          state.stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...state.destination.stream.getAudioTracks()]);
          state.recorder = new MediaRecorder(state.stream, {
            mimeType: 'video/webm;codecs=vp8,opus',
            videoBitsPerSecond: 3000000,
            audioBitsPerSecond: 128000,
          });
          state.recorder.ondataavailable = event => state.chunks.push(event.data);
          const recordingStartAudioTime = audio.currentTime;
          state.recorder.start(500);

          return {
            sampleRate: audio.sampleRate,
            state: audio.state,
            baseLatency: audio.baseLatency,
            outputLatency: audio.outputLatency,
            destinationConnections: roots.length,
            mime: state.recorder.mimeType,
            recordingStartAudioTime,
            recordingSilenceAnchor: true,
          };
        }, '@codexo/exojs/audio/dsp');
        await delay(3000);
        await shot('playing');

        if (example === 'musical-timeline-studio') {
          await click(1130, 291);
          await delay(4500);
          await click(1130, 335);
          await click(443, 463);
          await page.keyboard.press('KeyF');
          await shot('adaptive-edited');
          await delay(4500);
          await page.keyboard.press('Space');
          await delay(600);
          await page.keyboard.press('Space');
          await delay(2200);
        } else if (example === 'musical-light-garden') {
          await click(814, 380);
          await delay(4500);
          await shot('authored-pulse');
          await click(466, 380);
          await delay(7500);
          await shot('detected-grid');
        } else if (example === 'sample-instruments') {
          await page.keyboard.press('Space');
          await delay(2400);
          await page.keyboard.down('KeyA');
          await page.keyboard.down('KeyD');
          await page.keyboard.down('KeyG');
          await delay(1400);
          await shot('live-chord');
          await page.keyboard.up('KeyA');
          await page.keyboard.up('KeyD');
          await page.keyboard.up('KeyG');
          await delay(800);
          await page.keyboard.press('Space');
          await delay(3300);
        } else {
          await click(142, 692);
          await delay(9000);
          await shot('live-offline-comparison');
        }

        const recorded = await frame.evaluate(async () => {
          const state = (globalThis as CaptureWindow).__musicalCapture;

          if (!state.recorder || !state.capture) {
            throw new Error('Recording was lost.');
          }

          await new Promise<void>(resolveStop => {
            state.recorder!.onstop = () => resolveStop();
            state.recorder!.stop();
          });
          state.capture.stop();
          state.capture.destroy();
          state.silence?.stop();
          state.silence?.disconnect();
          state.stream?.getTracks().forEach(track => track.stop());
          const base64 = async (blob: Blob): Promise<string> =>
            new Promise((resolveData, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolveData(String(reader.result).split(',')[1]!);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });
          const wav = new ArrayBuffer(44 + state.frames * 4);
          const view = new DataView(wav);

          const ascii = (offset: number, text: string): void => {
            for (let i = 0; i < text.length; i++) {
              view.setUint8(offset + i, text.charCodeAt(i));
            }
          };

          ascii(0, 'RIFF');
          view.setUint32(4, wav.byteLength - 8, true);
          ascii(8, 'WAVE');
          ascii(12, 'fmt ');
          view.setUint32(16, 16, true);
          view.setUint16(20, 1, true);
          view.setUint16(22, 2, true);
          view.setUint32(24, state.rate, true);
          view.setUint32(28, state.rate * 4, true);
          view.setUint16(32, 4, true);
          view.setUint16(34, 16, true);
          ascii(36, 'data');
          view.setUint32(40, state.frames * 4, true);
          let offset = 44;
          let energy = 0;
          let peak = 0;

          for (const block of state.pcm) {
            for (let i = 0; i < block[0]!.length; i++) {
              for (let channel = 0; channel < 2; channel++) {
                const value = block[channel]![i]!;
                peak = Math.max(peak, Math.abs(value));
                energy += value * value;
                view.setInt16(offset, Math.round(Math.max(-1, Math.min(1, value)) * 32767), true);
                offset += 2;
              }
            }
          }

          state.roots.forEach(node => {
            try {
              node.disconnect(state.mix!);
            } catch {
              /* Already released by the app. */
            }
          });
          state.mix?.disconnect();

          return {
            video: await base64(new Blob(state.chunks, { type: 'video/webm' })),
            wav: await base64(new Blob([wav], { type: 'audio/wav' })),
            frames: state.frames,
            sampleRate: state.rate,
            peak,
            rms: Math.sqrt(energy / (state.frames * 2)),
            trace: state.trace,
            errors: state.errors,
          };
        });
        await writeFile(join(location, 'native-audio.webm'), Buffer.from(recorded.video, 'base64'));
        await writeFile(join(location, 'native-audio.wav'), Buffer.from(recorded.wav, 'base64'));
        await writeFile(join(location, 'pcm-trace.json'), JSON.stringify(recorded.trace, null, 2));
        result['pcm'] = {
          frames: recorded.frames,
          sampleRate: recorded.sampleRate,
          peak: recorded.peak,
          rms: recorded.rms,
          droppedFrames: recorded.trace.reduce((sum, block) => sum + block.droppedFrames, 0),
          errors: recorded.errors,
        };
        assert(recorded.trace.length > 0, 'No timestamped PCM blocks were delivered.');
        const firstBlock = recorded.trace[0]!;
        assert.equal(firstBlock.sequence, 0, 'Capture missed its first block.');

        for (let index = 1; index < recorded.trace.length; index++) {
          const previous = recorded.trace[index - 1]!;
          const block = recorded.trace[index]!;
          assert.equal(block.epoch, firstBlock.epoch, 'Capture changed epoch; concatenating it would hide a gap.');
          assert.equal(block.sequence, previous.sequence + 1, 'PCM delivery sequence is discontinuous.');
          assert.equal(block.startFrame, previous.startFrame + previous.frames, 'PCM audio-clock frames are discontinuous.');
          assert.equal(block.discontinuity, false, 'PCM capture reported a gap.');
        }

        const lastBlock = recorded.trace.at(-1)!;
        assert.equal(lastBlock.startFrame + lastBlock.frames - firstBlock.startFrame, recorded.frames);
        result['pcmContinuity'] = {
          epoch: firstBlock.epoch,
          firstFrame: firstBlock.startFrame,
          endFrame: lastBlock.startFrame + lastBlock.frames,
          blocks: recorded.trace.length,
        };
        assert(recorded.rms > 0.0001 && recorded.frames > recorded.sampleRate * 5, 'Capture must contain actual musical audio.');
        assert.equal(recorded.errors.length, 0, 'PCM capture failed.');
        assert.equal(
          recorded.trace.reduce((sum, block) => sum + block.droppedFrames, 0),
          0,
          'PCM capture lost frames.',
        );
        assert.equal((result['errors'] as string[]).length, 0, JSON.stringify(result['errors']));
        result['complete'] = true;
        console.log(`Captured ${example} with real audio (${recorded.frames / recorded.sampleRate}s).`);
      } catch (error) {
        result['failure'] = String(error);
        result['framesAtFailure'] = await Promise.all(
          page.frames().map(async item => ({
            url: item.url(),
            state: await item
              .evaluate(() => ({
                readyState: document.readyState,
                bodyLength: document.body?.innerHTML.length,
                bodyPrefix: document.body?.innerHTML.slice(0, 1000),
                modulesError: document.documentElement.dataset.previewModulesError,
                scriptCount: document.scripts.length,
                canvasCount: document.querySelectorAll('canvas').length,
                renderer: (globalThis as CaptureWindow).__EXAMPLE_RENDERER_STATUS__,
              }))
              .catch(cause => ({ evaluationError: String(cause) })),
          })),
        );
        failed = true;
        await page.screenshot({ path: join(location, 'failure.png') }).catch(() => undefined);
        console.error(`${example}: ${error}`);
      } finally {
        await context.close();
        await writeFile(join(location, 'metadata.json'), JSON.stringify(result, null, 2));
        await writeFile(join(directory, 'summary.json'), JSON.stringify(report, null, 2));
      }
    }
  } finally {
    await browser.close();
  }

  assert.equal(runtimeHash, treeHash(join(root, 'site/public/vendor/exojs/esm')), 'Served runtime changed during capture.');
} finally {
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    const timeout = setTimeout(() => server.kill('SIGKILL'), 8000);

    try {
      await exited;
    } finally {
      clearTimeout(timeout);
    }
  }

  server.stdout.unpipe(log);
  server.stderr.unpipe(log);
  log.end();
  await writeFile(join(directory, 'summary.json'), JSON.stringify(report, null, 2));
  console.log(`Evidence: ${directory}`);
}

if (failed) {
  process.exitCode = 1;
}
