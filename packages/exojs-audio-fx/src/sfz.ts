import { AudioInstrument, AudioRegion, type EnvelopeOptions, type Sound, Time } from '@codexo/exojs';

/** A supported SFZ region. Sample references are normalized relative WAV paths. */
export interface SfzRegionDefinition {
  readonly sample: string;
  readonly keyRange: readonly [number, number];
  readonly velocityRange: readonly [number, number];
  readonly rootNote: number;
  readonly transpose: number;
  readonly tune: number;
  readonly gain: number;
  readonly oneShot: boolean;
  readonly envelope: Readonly<EnvelopeOptions>;
}

/** All matching regions may play concurrently, in declaration order. */
export interface SfzDefinition {
  readonly regions: readonly SfzRegionDefinition[];
  readonly velocityGain: 'fixed' | 'squared';
}

/** Resolves a validated relative path to a decoded Sound the caller continues to own. */
export type SfzSampleLoader = (path: string, signal?: AbortSignal) => Sound | Promise<Sound>;

/** A syntax or playback feature outside the supported SFZ subset. */
export class SfzFormatError extends Error {
  public constructor(
    public readonly line: number,
    message: string,
  ) {
    super(`SFZ line ${line}: ${message}`);
    this.name = 'SfzFormatError';
  }
}

type Header = 'control' | 'global' | 'group' | 'region';

interface Opcodes {
  sample?: string;
  lokey?: number;
  hikey?: number;
  pitchKeycenter?: number;
  lovel?: number;
  hivel?: number;
  transpose?: number;
  tune?: number;
  volume?: number;
  loopMode?: 'no_loop' | 'one_shot';
  ampVeltrack?: number;
}

const envelope = Object.freeze({
  attack: Time.seconds(0),
  decay: Time.seconds(0),
  sustainLevel: 1,
  release: Time.seconds(0.001),
});

const pathRelative = (text: string, line: number, directory = false): string => {
  const path = text.replaceAll('\\', '/');

  if (directory && !path.endsWith('/')) {
    throw new SfzFormatError(line, 'default_path must end with a slash');
  }

  const relative = directory ? path.slice(0, -1) : path;

  if (
    relative.length === 0 ||
    path.length > 1024 ||
    /[\p{C}<>:"|?*#%=$]/u.test(path) ||
    relative.split('/').some(part => part === '' || part.trim() !== part || part.endsWith('.'))
  ) {
    throw new SfzFormatError(line, `expected a relative ${directory ? 'sample directory' : 'sample path'}`);
  }

  if (!directory && !/\.wav$/i.test(path)) {
    throw new SfzFormatError(line, 'sample must reference a WAV file');
  }

  return relative;
};

const readNumber = (name: string, value: string, line: number, min: number, max: number, integer = true): number => {
  const parsed = Number(value);

  if (!/^[\d+.-]+$/.test(value) || !Number.isFinite(parsed) || parsed < min || parsed > max || (integer && !Number.isInteger(parsed))) {
    throw new SfzFormatError(line, `${name} must be ${integer ? 'an integer' : 'a number'} in ${min}..${max}`);
  }

  return parsed;
};

const readOpcode = (opcodes: Opcodes, authored: Set<string>, name: string, value: string, line: number): void => {
  switch (name) {
    case 'sample':
      opcodes.sample = pathRelative(value, line);
      break;
    case 'key': {
      if (authored.has('lokey') || authored.has('hikey') || authored.has('pitch_keycenter')) {
        throw new SfzFormatError(line, 'key cannot be combined with lokey, hikey or pitch_keycenter in the same header');
      }

      const key = readNumber(name, value, line, 0, 127);
      opcodes.lokey = key;
      opcodes.hikey = key;
      opcodes.pitchKeycenter = key;
      break;
    }
    case 'lokey':
    case 'hikey':
    case 'pitch_keycenter':
      if (authored.has('key')) {
        throw new SfzFormatError(line, `${name} cannot be combined with key in the same header`);
      }

      opcodes[name === 'pitch_keycenter' ? 'pitchKeycenter' : name] = readNumber(name, value, line, 0, 127);
      break;
    case 'lovel':
    case 'hivel':
      opcodes[name] = readNumber(name, value, line, 0, 127);
      break;
    case 'transpose':
      opcodes.transpose = readNumber(name, value, line, -127, 127);
      break;
    case 'tune':
      opcodes.tune = readNumber(name, value, line, -100, 100);
      break;
    case 'volume':
      opcodes.volume = readNumber(name, value, line, -144, 0, false);
      break;
    case 'amp_veltrack':
      if (value !== '0' && value !== '100') {
        throw new SfzFormatError(line, 'amp_veltrack supports 0 or 100');
      }

      opcodes.ampVeltrack = Number(value);
      break;
    case 'loop_mode':
      if (value !== 'no_loop' && value !== 'one_shot') {
        throw new SfzFormatError(line, 'loop_mode supports no_loop or one_shot');
      }

      opcodes.loopMode = value;
      break;
    default:
      throw new SfzFormatError(line, `unsupported opcode ${name}`);
  }

  authored.add(name);
};

const resolveRegion = (opcodes: Opcodes, directory: string, line: number): SfzRegionDefinition => {
  const { sample, loopMode, lokey = 0, hikey = 127, lovel = 0, hivel = 127 } = opcodes;

  if (sample === undefined) {
    throw new SfzFormatError(line, 'region requires a sample');
  }

  if (loopMode === undefined) {
    throw new SfzFormatError(line, 'region requires explicit loop_mode=no_loop or loop_mode=one_shot');
  }

  if (lokey > hikey) {
    throw new SfzFormatError(line, 'key range is reversed');
  }

  if (lovel > hivel) {
    throw new SfzFormatError(line, 'velocity range is reversed');
  }

  return {
    sample: directory === '' ? sample : `${directory}/${sample}`,
    keyRange: [lokey, hikey],
    velocityRange: [lovel / 127, hivel / 127],
    rootNote: opcodes.pitchKeycenter ?? 60,
    transpose: opcodes.transpose ?? 0,
    tune: opcodes.tune ?? 0,
    gain: 10 ** ((opcodes.volume ?? 0) / 20),
    oneShot: loopMode === 'one_shot',
    envelope,
  };
};

/**
 * Parses the supported SFZ mapping subset without reading audio. A format error
 * identifies the offending line before any sample loads can begin.
 */
export const parseSfz = (text: string): SfzDefinition => {
  if (text.length > 1024 * 1024) {
    throw new SfzFormatError(1, 'mapping exceeds 1048576 text characters');
  }

  const lines = text.replace(/^\u{FEFF}/u, '').split(/\r\n?|\n/);
  const tokenPattern = /\s*(?:<([^<>]+)>|([a-z][a-z0-9_]*)\s*=\s*([^<>]*?)(?=\s+[a-z][a-z0-9_]*\s*=|[<>]|$))/gy;
  const authored = new Set<string>();
  const regions: SfzRegionDefinition[] = [];
  const samples = new Set<string>();
  let header: Header | undefined;
  let headerLine = 1;
  let directory = '';
  let global: Opcodes = {};
  let group: Opcodes = {};
  let opcodes: Opcodes = {};
  let velocityGain: SfzDefinition['velocityGain'] | undefined;

  const finishRegion = (): void => {
    if (header !== 'region') {
      return;
    }

    const resolved = { ...global, ...group, ...opcodes };
    const mode = resolved.ampVeltrack === 0 ? 'fixed' : 'squared';

    if (velocityGain !== undefined && velocityGain !== mode) {
      throw new SfzFormatError(headerLine, 'amp_veltrack must be consistent across all regions');
    }

    velocityGain = mode;
    const region = resolveRegion(resolved, directory, headerLine);
    samples.add(region.sample);

    if (regions.length === 1024 || samples.size > 256) {
      throw new SfzFormatError(headerLine, 'mapping exceeds 1024 regions or 256 distinct samples');
    }

    regions.push(region);
  };

  for (const [index, rawLine] of lines.entries()) {
    const line = index + 1;
    const comment = rawLine.indexOf('//');
    const content = (comment === -1 ? rawLine : rawLine.slice(0, comment)).trim();

    if (content.startsWith('#')) {
      throw new SfzFormatError(line, 'preprocessor directives are unsupported');
    }

    if (content.length > 4096) {
      throw new SfzFormatError(line, 'line exceeds 4096 characters');
    }

    tokenPattern.lastIndex = 0;

    while (tokenPattern.lastIndex < content.length) {
      const token = tokenPattern.exec(content);

      if (token === null) {
        throw new SfzFormatError(line, 'expected a header or opcode assignment');
      }

      const [, nextHeader, name, value] = token;

      if (nextHeader !== undefined) {
        finishRegion();
        authored.clear();
        headerLine = line;
        opcodes = {};

        switch (nextHeader) {
          case 'control':
            if (header !== undefined) {
              throw new SfzFormatError(line, 'control header is only supported once at the start of the mapping');
            }

            break;
          case 'global':
            if (header !== undefined && header !== 'control') {
              throw new SfzFormatError(line, 'global header is only supported once before groups and regions');
            }

            global = opcodes;
            break;
          case 'group':
            group = opcodes;
            break;
          case 'region':
            break;
          default:
            throw new SfzFormatError(line, `unsupported header <${nextHeader}>`);
        }

        header = nextHeader;

        continue;
      }

      if (header === undefined || name === undefined || value === undefined) {
        throw new SfzFormatError(line, 'opcode requires a header');
      }

      if (header === 'control') {
        if (name !== 'default_path') {
          throw new SfzFormatError(line, `unsupported control opcode ${name}`);
        }

        if (directory !== '') {
          throw new SfzFormatError(line, 'default_path must be supplied only once');
        }

        directory = pathRelative(value.trim(), line, true);
      } else {
        readOpcode(opcodes, authored, name, value.trim(), line);
      }
    }
  }

  finishRegion();

  if (velocityGain === undefined) {
    throw new SfzFormatError(1, 'mapping requires at least one region');
  }

  return { regions, velocityGain };
};

const resolveSample = async (loadSample: SfzSampleLoader, path: string, signal?: AbortSignal): Promise<Sound> => {
  if (signal === undefined) {
    return loadSample(path, signal);
  }

  signal.throwIfAborted();

  return new Promise<Sound>((resolve, reject) => {
    const onAbort = (): void => {
      const reason: unknown = signal.reason;
      reject(
        reason instanceof Error || reason instanceof DOMException ? reason : new DOMException('SFZ import was cancelled.', 'AbortError'),
      );
    };

    signal.addEventListener('abort', onAbort, { once: true });

    void Promise.resolve()
      .then(() => {
        signal.throwIfAborted();

        return loadSample(path, signal);
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
};

/**
 * Loads one decoded Sound per distinct sample path in the mapping. The caller
 * controls sample resolution and lifetime. Forward the signal to the sample
 * loader's underlying I/O to cancel a sample read already in progress.
 */
export const loadSfz = async (
  text: string,
  loadSample: SfzSampleLoader,
  options: { readonly signal?: AbortSignal } = {},
): Promise<AudioInstrument> => {
  const signal = options.signal;
  signal?.throwIfAborted();
  const definition = parseSfz(text);
  const sounds = new Map<string, Sound>();
  const regions: AudioRegion[] = [];

  for (const { sample, ...region } of definition.regions) {
    let sound = sounds.get(sample);

    if (sound === undefined) {
      sound = await resolveSample(loadSample, sample, signal);
      signal?.throwIfAborted();

      if (sound.audioBuffer === null) {
        throw new Error(`SFZ sample is not decoded: ${sample}`);
      }

      sounds.set(sample, sound);
    }

    regions.push(new AudioRegion({ sound, ...region }));
  }

  return new AudioInstrument({ regions, velocityGain: definition.velocityGain });
};
