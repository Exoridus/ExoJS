// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserCommandContext } from 'vitest/node';

import { type LightingVisualFrame, type LightingVisualPayload, writeLightingVisualEvidence } from './browser/lightingVisualCommand.ts';
import { lightingMotionFrames } from './browser/lightingVisualFrames.ts';

const { command } = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock('node:child_process', () => ({ execFileSync: command }));

const width = 480;
const height = 270;

/** Valid, lossless RGB PNGs with deliberately independent pixel and ancillary identities. */
const framePng = (variant: number, tag: string, range = 180, warmPixels = 0): string => {
  const stride = width * 3 + 1;
  const rows = Buffer.alloc(stride * height);

  const pixel = (x: number, y: number, red: number, green: number, blue: number): void => {
    const index = y * stride + 1 + x * 3;
    rows[index] = red;
    rows[index + 1] = green;
    rows[index + 2] = blue;
  };

  pixel(0, 0, range, range, range);
  pixel(1, 0, variant, 0, 0);

  for (let index = 0; index < warmPixels; index++) {
    pixel(134 + index, 162, 200, 100, 20);
  }

  const chunk = (name: string, data: Buffer): Buffer => {
    const type = Buffer.from(name);
    const result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length, 0);
    type.copy(result, 4);
    data.copy(result, 8);
    result.writeUInt32BE(crc32(Buffer.concat([type, data])), data.length + 8);

    return result;
  };

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from(`fixture\0${tag}`)),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);

  return `data:image/png;base64,${png.toString('base64')}`;
};

const payload = (
  options: { sameStills?: boolean; sameMotion?: boolean; range?: number; warmPixels?: number; vfx?: boolean; fullMotion?: boolean } = {},
): LightingVisualPayload => {
  const png = (variant: number, tag: string): string => framePng(variant, tag, options.range, options.warmPixels);
  const fullMotion = options.fullMotion ?? true;
  const motionFrames = lightingMotionFrames(fullMotion);
  const frames: LightingVisualFrame[] = [
    { phase: 'direct', simulationFrame: 16, motionIndex: null, event: 'still', png: png(1, 'direct') },
    { phase: 'indirect', simulationFrame: 16, motionIndex: null, event: 'still', png: png(options.sameStills ? 1 : 2, 'indirect') },
    ...motionFrames.map((index): LightingVisualFrame => ({
      phase: 'motion',
      simulationFrame: 17 + index,
      motionIndex: index,
      event: 'motion',
      png: png(options.sameMotion ? 1 : 1 + (index % 2), `motion-${index}`),
    })),
  ];

  return {
    scene: options.vfx ? 'vfx' : 'interior',
    browser: 'chromium',
    backend: 'webgpu',
    width,
    height,
    settings: {},
    adapter: {},
    frames,
    phaseTimings: [
      { comparison: 'direct', phase: 'warmup-and-still', renderedFrames: 17, durationMs: 1, budgetMs: 120000, outcome: 'completed' },
      { comparison: 'indirect', phase: 'warmup-and-still', renderedFrames: 17, durationMs: 1, budgetMs: 120000, outcome: 'completed' },
      {
        comparison: 'indirect',
        phase: 'motion',
        renderedFrames: motionFrames.length,
        durationMs: 1,
        budgetMs: 120000,
        outcome: 'completed',
      },
    ],
    observations: [],
    errors: [],
    completed: true,
    fullMotion,
  };
};

interface Manifest {
  outcome: string;
  errors: string[];
  frames: Array<{ sha256: string; rgbSha256: string; colorRange: number; warmForegroundPixels: number | null }>;
}

describe('native lighting visual evidence', () => {
  let root: string;
  let context: BrowserCommandContext;
  const directory = (scene = 'interior'): string => join(root, '.workspace/visual-review/current', `lighting-${scene}-webgpu-chromium`);
  const manifest = (scene = 'interior', checkpoint = false): Manifest =>
    JSON.parse(readFileSync(join(directory(scene), checkpoint ? 'capture-checkpoint.json' : 'capture.json'), 'utf8'));
  const encoderCalls = (): unknown[][] => command.mock.calls.filter(call => call[0] === 'ffmpeg');

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'exojs-lighting-evidence-'));
    context = { project: { config: { root } } } as BrowserCommandContext;
    command.mockReset();
    command.mockImplementation((name: string, args: readonly string[]) => {
      if (name === 'ffmpeg') {
        throw new Error('Encoder intentionally unavailable in this unit fixture.');
      }

      expect(name).toBe('git');

      if (args[0] === 'rev-parse') {
        return (args[1] === 'HEAD' ? '1' : '2').repeat(40);
      }

      return args[0] === 'diff' ? Buffer.alloc(0) : '';
    });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('rejects ancillary-only still differences and saves failed original artifacts before throwing', () => {
    const input = payload({ sameStills: true });
    // The former encoded-string comparison accepts this false positive.
    expect(input.frames[0].png).not.toBe(input.frames[1].png);
    expect(() => writeLightingVisualEvidence(context, input)).toThrow('Direct and indirect native pixels must differ.');
    const saved = manifest();
    expect(saved.outcome).toBe('failed');
    expect(saved.errors).toContain('Direct and indirect native pixels must differ.');
    expect(saved.frames).toHaveLength(26);
    expect(saved.frames[0].sha256).not.toBe(saved.frames[1].sha256);
    expect(saved.frames[0].rgbSha256).toBe(saved.frames[1].rgbSha256);
    expect(readdirSync(directory()).filter(file => file.endsWith('.png'))).toHaveLength(26);
    expect(readFileSync(join(directory(), 'direct.png'))).toEqual(Buffer.from(input.frames[0].png.split(',')[1], 'base64'));
    expect(encoderCalls()).toHaveLength(0);
  });

  it('rejects ancillary-only motion differences without discarding failed frames', () => {
    const input = payload({ sameMotion: true });
    expect(new Set(input.frames.filter(frame => frame.phase === 'motion').map(frame => frame.png)).size).toBe(24);
    expect(() => writeLightingVisualEvidence(context, input)).toThrow('Native motion must change decoded pixels.');
    expect(manifest().outcome).toBe('failed');
    expect(
      new Set(
        manifest()
          .frames.slice(2)
          .map(frame => frame.rgbSha256),
      ).size,
    ).toBe(1);
    expect(existsSync(join(directory(), 'frame-023.png'))).toBe(true);
    expect(encoderCalls()).toHaveLength(0);
  });

  it('validates the camera and lighting samples without running FFmpeg by default', () => {
    const input = payload({ fullMotion: false });
    expect(writeLightingVisualEvidence(context, input).clip).toBeNull();
    expect(manifest().outcome).toBe('captured');
    expect(
      readdirSync(directory())
        .filter(file => file.startsWith('frame-'))
        .sort(),
    ).toEqual(['000', '011', '012', '015', '016', '018', '019', '023'].map(index => `frame-${index}.png`));
    expect(encoderCalls()).toHaveLength(0);
  });

  it('retains the strict color-range threshold and saves its failure', () => {
    expect(() => writeLightingVisualEvidence(context, payload({ range: 25 }))).toThrow(
      'Every native frame must have a nontrivial color range.',
    );
    expect(manifest().outcome).toBe('failed');
    expect(manifest().frames.every(frame => frame.colorRange === 25)).toBe(true);
    expect(encoderCalls()).toHaveLength(0);
  });

  it('accepts a color range immediately above the unchanged threshold', () => {
    writeLightingVisualEvidence(context, payload({ range: 26 }));
    expect(manifest().outcome).toBe('captured');
    expect(manifest().frames.every(frame => frame.colorRange === 26)).toBe(true);
    expect(encoderCalls()).toHaveLength(1);
  });

  it('retains the four-pixel VFX gate and preserves the exact failed count', () => {
    expect(() => writeLightingVisualEvidence(context, payload({ vfx: true, warmPixels: 3 }))).toThrow(
      'Both VFX stills must contain at least four warm foreground pixels.',
    );
    const saved = manifest('vfx');
    expect(saved.outcome).toBe('failed');
    expect(saved.frames.slice(0, 2).map(frame => frame.warmForegroundPixels)).toEqual([3, 3]);
    expect(encoderCalls()).toHaveLength(0);
  });

  it('accepts exactly four warm VFX pixels without modifying the original PNGs', () => {
    const input = payload({ vfx: true, warmPixels: 4 });
    writeLightingVisualEvidence(context, input);
    const saved = manifest('vfx');
    expect(saved.outcome).toBe('captured');
    expect(saved.frames.slice(0, 2).map(frame => frame.warmForegroundPixels)).toEqual([4, 4]);
    expect(readFileSync(join(directory('vfx'), 'indirect.png'))).toEqual(Buffer.from(input.frames[1].png.split(',')[1], 'base64'));
  });

  it('persists an incomplete checkpoint without encoding or claiming capture completion', () => {
    const input = payload();
    mkdirSync(directory(), { recursive: true });
    const previousClip = Buffer.from('previous encoded artifact');
    writeFileSync(join(directory(), 'motion.webm'), previousClip);
    const result = writeLightingVisualEvidence(context, {
      ...input,
      frames: input.frames.slice(0, 1),
      completed: false,
      checkpoint: true,
      errors: ['injected phase deadline'],
    });
    expect(result.clip).toBeNull();
    expect(manifest('interior', true).outcome).toBe('checkpoint');
    expect(manifest('interior', true).errors).toEqual(['injected phase deadline']);
    expect(manifest('interior', true).frames).toHaveLength(1);
    expect(existsSync(join(directory(), 'capture.json'))).toBe(false);
    expect(readFileSync(join(directory(), 'motion.webm'))).toEqual(previousClip);
    expect(encoderCalls()).toHaveLength(0);
  });
});
