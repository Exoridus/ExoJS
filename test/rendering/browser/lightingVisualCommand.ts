/** Node-side storage of synchronously captured native canvas frames. No browser launch or capture API. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import type { BrowserCommandContext } from 'vitest/node';

export type LightingVisualScene = 'interior' | 'hd2d' | 'vfx' | 'radiance-rooms';
export interface LightingVisualFrame {
  readonly phase: 'direct' | 'indirect' | 'motion';
  readonly simulationFrame: number;
  readonly motionIndex: number | null;
  readonly event: string;
  readonly png: string;
  readonly colorRange: number;
  readonly warmForegroundPixels: number | null;
}
export interface LightingVisualPhaseTiming {
  readonly comparison: 'direct' | 'indirect';
  readonly phase: 'warmup-and-still' | 'motion';
  readonly renderedFrames: number;
  readonly durationMs: number;
  readonly budgetMs: number;
  readonly outcome: 'completed' | 'failed' | 'timed-out';
}
export interface LightingVisualPayload {
  readonly scene: LightingVisualScene;
  readonly browser: string;
  readonly backend: 'webgl2' | 'webgpu';
  readonly width: number;
  readonly height: number;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly adapter: Readonly<Record<string, unknown>>;
  readonly frames: readonly LightingVisualFrame[];
  readonly phaseTimings: readonly LightingVisualPhaseTiming[];
  readonly errors: readonly string[];
  readonly completed: boolean;
}

export interface LightingGpuProbePayload {
  readonly backend: 'webgl2' | 'webgpu';
  readonly browser: string;
  readonly measurement: Readonly<Record<string, unknown>>;
}

const digest = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');
const provenanceCache = new Map<string, Record<string, unknown>>();

const sourceIdentity = (root: string): Record<string, unknown> => {
  const cached = provenanceCache.get(root);

  if (cached !== undefined) {
    return cached;
  }

  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const sourceFiles = git(
    'ls-files',
    '-z',
    '--cached',
    '--others',
    '--exclude-standard',
    '--',
    'src',
    'packages',
    'examples',
    'scripts/qualification/lighting',
    'test/rendering/browser',
    'vitest.config.ts',
    'package.json',
    'pnpm-lock.yaml',
  )
    .split('\0')
    .filter(path => /\.(?:[cm]?tsx?|frag|vert|wgsl|json|yaml)$/.test(path) && existsSync(join(root, path)))
    .sort();
  const files = [...new Set(sourceFiles)].map(path => ({ path, sha256: digest(readFileSync(join(root, path))) }));
  const value = {
    head: git('rev-parse', 'HEAD'),
    tree: git('rev-parse', 'HEAD^{tree}'),
    checkoutSha: process.env['GITHUB_SHA'] ?? null,
    requestedVisualHead: process.env['EXOJS_VISUAL_HEAD_SHA'] ?? null,
    status: git('status', '--porcelain=v1', '--untracked-files=normal'),
    trackedDiffSha256: digest(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: root })),
    sourceBundleSha256: digest(JSON.stringify(files)),
    bundleIdentityScope:
      'Hash of sorted authored source/config/lock content identities used by the Vitest source-module build; not a production distribution bundle.',
    sourceFiles: files,
    build: { runtime: 'Vitest Vite source modules', development: true, version: '0.0.0', revision: 'test' },
  };
  provenanceCache.set(root, value);

  return value;
};

/** Native timestamp transport evidence; this small fixture has no performance target. */
export const writeLightingGpuProbeEvidence = (context: BrowserCommandContext, payload: LightingGpuProbePayload): string => {
  assert(['webgl2', 'webgpu'].includes(payload.backend));
  assert(/^[a-z0-9-]+$/.test(payload.browser));
  const root = context.project.config.root;
  const directory = resolve(root, '.workspace/visual-review/current');
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `lighting-timer-${payload.backend}-${payload.browser}.json`);
  writeFileSync(
    path,
    `${JSON.stringify({ schema: 1, source: sourceIdentity(root), ...payload, scope: 'Native timestamp transport and query reuse only; no physical GPU or performance qualification.' }, null, 2)}\n`,
  );

  return path;
};

export const writeLightingVisualEvidence = (
  context: BrowserCommandContext,
  payload: LightingVisualPayload,
): { directory: string; clip: string | null; encoderLimitation: string | null } => {
  assert(['interior', 'hd2d', 'vfx', 'radiance-rooms'].includes(payload.scene));
  assert(['webgl2', 'webgpu'].includes(payload.backend));
  assert(/^[a-z0-9-]+$/.test(payload.browser));
  assert(payload.width === 480 && payload.height === 270);
  assert(payload.frames.length <= 26);
  const root = context.project.config.root;
  const directory = resolve(root, '.workspace/visual-review/current', `lighting-${payload.scene}-${payload.backend}-${payload.browser}`);
  mkdirSync(directory, { recursive: true });
  const clip = join(directory, 'motion.webm');
  rmSync(clip, { force: true });
  const frames = payload.frames.map(frame => {
    assert(['direct', 'indirect', 'motion'].includes(frame.phase));
    assert(Number.isInteger(frame.simulationFrame) && frame.simulationFrame >= 0);
    assert(
      frame.phase !== 'motion' ||
        (Number.isInteger(frame.motionIndex) && frame.motionIndex !== null && frame.motionIndex >= 0 && frame.motionIndex < 24),
    );
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(frame.png);
    assert(match !== null, 'Native canvas did not supply a PNG data URL.');
    const bytes = Buffer.from(match[1], 'base64');
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16), payload.width);
    assert.equal(bytes.readUInt32BE(20), payload.height);
    const file = frame.phase === 'motion' ? `frame-${String(frame.motionIndex).padStart(3, '0')}.png` : `${frame.phase}.png`;
    writeFileSync(join(directory, file), bytes);

    return {
      file,
      sha256: digest(bytes),
      simulationFrame: frame.simulationFrame,
      phase: frame.phase,
      motionIndex: frame.motionIndex,
      event: frame.event,
      colorRange: frame.colorRange,
      warmForegroundPixels: frame.warmForegroundPixels,
    };
  });
  assert.equal(new Set(frames.map(frame => frame.file)).size, frames.length, 'Native capture names must be unique.');
  const manifest: Record<string, unknown> = {
    schema: 1,
    scene: payload.scene,
    browser: payload.browser,
    backend: payload.backend,
    source: sourceIdentity(root),
    outputPixels: [payload.width, payload.height],
    devicePixelRatio: 1,
    settings: payload.settings,
    adapter: payload.adapter,
    capture:
      'HTMLCanvasElement.toDataURL(image/png) synchronously in postFrame after the native backend flush, before stopping or destroying the application.',
    simulationStepSeconds: 1 / 60,
    playbackFps: 12,
    playback: 'Every consecutive 1/60-second simulation frame is played at 12 fps: five times slower than simulation time.',
    outcome: payload.completed ? 'captured' : 'failed',
    outcomeScope:
      'Native frame execution and artifact integrity only. Human visual acceptance and physical GPU performance are unqualified.',
    frames,
    phaseTimings: payload.phaseTimings,
    errors: payload.errors,
    clip: null,
    encoderLimitation: null,
  };
  const save = (): void => writeFileSync(join(directory, 'capture.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  save();
  let encoderLimitation: string | null = null;

  if (frames.filter(frame => frame.phase === 'motion').length === 24) {
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'pipe', timeout: 5000 });
    } catch (error) {
      encoderLimitation = error instanceof Error ? `ffmpeg unavailable: ${error.message}` : 'ffmpeg unavailable';
      manifest['encoderLimitation'] = encoderLimitation;
      save();

      return { directory, clip: null, encoderLimitation };
    }

    try {
      execFileSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-framerate',
          '12',
          '-i',
          'frame-%03d.png',
          '-frames:v',
          '24',
          '-an',
          '-c:v',
          'libvpx-vp9',
          '-b:v',
          '0',
          '-crf',
          '25',
          '-deadline',
          'realtime',
          '-cpu-used',
          '6',
          '-pix_fmt',
          'yuv420p',
          'motion.webm',
        ],
        { cwd: directory, stdio: 'pipe', timeout: 20000 },
      );
      manifest['clip'] = { file: 'motion.webm', sha256: digest(readFileSync(clip)), frames: 24 };
    } catch (error) {
      manifest['encoderLimitation'] = error instanceof Error ? error.message : String(error);
      save();

      throw error;
    }
  } else {
    encoderLimitation = 'The native capture did not complete all 24 motion frames; raw frames are retained.';
    manifest['encoderLimitation'] = encoderLimitation;
  }

  save();

  return { directory, clip: existsSync(clip) ? clip : null, encoderLimitation };
};
