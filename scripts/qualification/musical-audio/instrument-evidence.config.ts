import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig, type ViteUserConfig as UserConfig } from 'vitest/config';

import configuration from './vitest.config.ts';

const root = configuration as UserConfig;
const output = resolve(process.env.EXOJS_AUDIO_EVIDENCE ?? '.workspace/musical-audio/instruments');
const source = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();

const record = async (
  _context: unknown,
  name: string,
  value: unknown,
  sampleRate: number,
  channels: readonly number[][],
): Promise<void> => {
  if (!/^[a-z0-9-]{1,80}$/.test(name) || channels.length > 8 || channels.some(channel => channel.length > 960000)) {
    throw new RangeError('Instrument evidence must use a bounded name and PCM payload.');
  }

  mkdirSync(output, { recursive: true });
  writeFileSync(
    resolve(output, `${name}.json`),
    `${JSON.stringify({ source, dirty, capturedAt: new Date().toISOString(), value }, null, 2)}\n`,
  );

  if (channels.length === 0) {
    return;
  }

  const frames = channels[0]!.length;

  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000 || channels.some(channel => channel.length !== frames)) {
    throw new RangeError('Instrument evidence PCM must have matching channel lengths and a supported rate.');
  }

  const bytes = Buffer.alloc(44 + frames * channels.length * 4);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(3, 20);
  bytes.writeUInt16LE(channels.length, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * channels.length * 4, 28);
  bytes.writeUInt16LE(channels.length * 4, 32);
  bytes.writeUInt16LE(32, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);

  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels.length; channel++) {
      bytes.writeFloatLE(channels[channel]![frame]!, 44 + (frame * channels.length + channel) * 4);
    }
  }

  writeFileSync(resolve(output, `${name}.wav`), bytes);
};

export default defineConfig({
  ...root,
  test: {
    ...root.test,
    projects: root.test?.projects?.map(project => {
      if (typeof project !== 'object' || project === null || !('test' in project)) {
        return project;
      }

      return {
        ...project,
        test: {
          ...project.test,
          browser: {
            ...project.test?.browser,
            commands: { ...project.test?.browser?.commands, recordInstrumentEvidence: record },
          },
        },
      };
    }),
  },
});
