/** Native compositor frames with original timestamps; no frame interpolation. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Page } from 'playwright';

interface NativeFrame {
  readonly file: string;
  readonly timestamp: number;
  readonly sha256: string;
}

interface ScreencastFrame {
  readonly data: string;
  readonly metadata: { readonly timestamp?: number };
  readonly sessionId: number;
}

export const recordNativeMotion = async (
  page: Page,
  output: string,
  id: string,
  seconds: number,
  interact: () => Promise<void>,
): Promise<Record<string, unknown>> => {
  const directory = join(output, `${id}-frames`);
  mkdirSync(directory);
  const session = await page.context().newCDPSession(page);
  const frames: NativeFrame[] = [];
  let ready!: () => void;
  let rejectReady!: (error: unknown) => void;
  const firstFrame = new Promise<void>((resolve, reject) => {
    ready = resolve;
    rejectReady = reject;
  });
  let finish!: () => void;
  let rejectFinish!: (error: unknown) => void;
  const complete = new Promise<void>((resolve, reject) => {
    finish = resolve;
    rejectFinish = reject;
  });
  // Retain rejection for the awaited completion even if input delivery is delayed.
  void complete.catch(() => undefined);
  let stopped = false;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let stoppedAt = 0;
  const startedAt = Date.now();
  const timeout = setTimeout(() => rejectReady(new Error('No native compositor frame within 60 seconds.')), 60000);

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }

    stopped = true;
    stoppedAt = Date.now();
    await session.send('Page.stopScreencast');
    finish();
  };

  session.on('Page.screencastFrame', (frame: ScreencastFrame) => {
    void session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(rejectFinish);

    if (stopped) {
      return;
    }

    try {
      const timestamp = frame.metadata.timestamp;
      assert(timestamp !== undefined && Number.isFinite(timestamp), 'Native frame has no timestamp.');
      const first = frames[0];
      const last = frames.at(-1);

      // Bound storage at 24 native samples/s without changing their time spacing.
      if (first !== undefined && (timestamp - first.timestamp > seconds || timestamp - (last?.timestamp ?? timestamp) < 1 / 24)) {
        return;
      }

      const file = `${String(frames.length).padStart(5, '0')}.png`;
      const bytes = Buffer.from(frame.data, 'base64');
      writeFileSync(join(directory, file), bytes);
      frames.push({ file, timestamp, sha256: createHash('sha256').update(bytes).digest('hex') });

      if (first === undefined) {
        clearTimeout(timeout);
        ready();
        stopTimer = setTimeout(() => {
          void stop().catch(rejectFinish);
        }, seconds * 1000);
      }
    } catch (error) {
      rejectReady(error);
      rejectFinish(error);
    }
  });

  try {
    await session.send('Page.enable');
    await session.send('Page.startScreencast', { format: 'png', maxWidth: 1280, maxHeight: 720, everyNthFrame: 1 });
    await firstFrame;
    await interact();
    await complete;
  } finally {
    clearTimeout(timeout);
    clearTimeout(stopTimer);

    try {
      await stop();
    } finally {
      try {
        await session.detach();
      } finally {
        writeFileSync(
          join(directory, 'frames.json'),
          JSON.stringify({ source: 'Chromium Page.screencastFrame', seconds, startedAt, stoppedAt, frames }, null, 2),
        );
      }
    }
  }

  const first = frames[0];
  assert(first !== undefined && frames.length >= 2, 'Recording requires at least two native compositor frames.');
  const distinctFrames = new Set(frames.map(frame => frame.sha256)).size;
  assert(distinctFrames >= 2, 'Native recording has no observed pixel changes.');
  const concat = ['ffconcat version 1.0'];

  for (const [index, frame] of frames.entries()) {
    const nextTime = frames[index + 1]?.timestamp ?? first.timestamp + seconds;
    concat.push(`file ${frame.file}`, 'option framerate 1000', `duration ${Math.max(0.001, nextTime - frame.timestamp).toFixed(6)}`);
  }

  const last = frames.at(-1);
  assert(last !== undefined);
  concat.push(`file ${last.file}`, 'option framerate 1000');
  const list = join(directory, 'frames.ffconcat');
  writeFileSync(list, `${concat.join('\n')}\n`);
  const codecArgs = [
    '-v',
    'error',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    list,
    '-fps_mode',
    'vfr',
    '-enc_time_base',
    '1:1000',
    '-c:v',
    'libvpx',
    '-b:v',
    '2500k',
    '-deadline',
    'realtime',
    '-cpu-used',
    '8',
    '-pix_fmt',
    'yuv420p',
    '-an',
    join(output, `${id}.webm`),
  ];
  execFileSync('ffmpeg', codecArgs, { stdio: 'pipe' });

  return {
    source: 'Chromium Page.screencastFrame',
    rawFrames: `${id}-frames/frames.json`,
    frameCount: frames.length,
    distinctFrames,
    observedWallMs: stoppedAt - startedAt,
    nativeSpanMs: (last.timestamp - first.timestamp) * 1000,
    encodedWindowMs: seconds * 1000,
    interpolation: false,
    codecArgs,
  };
};
