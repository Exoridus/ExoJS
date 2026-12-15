import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

/** A cooker's source access is bounded and explicitly included in its cache identity. */
export interface AssetProcessorContext {
  readonly key: string;
  readonly file: string;
  readonly format: string;
  readonly type: string;
  readonly options: Readonly<Record<string, unknown>>;
  /** Private staging path. Returning this file transfers it to the content cache. */
  readonly output: string;
  readonly signal?: AbortSignal;
  read(): Promise<Uint8Array<ArrayBuffer>>;
  readDependency(key: string): Promise<Uint8Array<ArrayBuffer>>;
}

export interface ProcessedAsset {
  readonly bytes?: Uint8Array | ArrayBuffer;
  readonly file?: string;
  readonly format: string;
  readonly type?: string;
  /** Resource-relevant decoding metadata, never processor settings or secrets. */
  readonly options?: unknown;
}

/** Small build-only processor contract. A processor emits one representation of the same logical asset. */
export interface AssetProcessor {
  readonly id: string;
  readonly version: string;
  /** Include external tool versions/architecture here. No secret values may be returned. */
  identity?(): string | Promise<string>;
  process(context: AssetProcessorContext): ProcessedAsset | Promise<ProcessedAsset>;
}

/** Remove insignificant JSON whitespace without rewriting number or string tokens. */
export const jsonAssetProcessor: AssetProcessor = {
  id: 'json',
  version: '2',
  async process(context) {
    const bytes = await context.read();
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const compact = new Uint8Array(bytes.byteLength);
    let length = 0;
    let quoted = false;
    let escaped = false;

    for (const byte of bytes) {
      if (quoted) {
        compact[length++] = byte;

        if (escaped) {
          escaped = false;
        } else if (byte === 0x5c) {
          escaped = true;
        } else if (byte === 0x22) {
          quoted = false;
        }
      } else if (byte === 0x22) {
        quoted = true;
        compact[length++] = byte;
      } else if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) {
        compact[length++] = byte;
      }
    }

    return { bytes: compact.subarray(0, length), format: 'json' };
  },
};

export interface Ktx2ProcessorOptions {
  /** Installed Khronos KTX Software executable, default `ktx`. It is never invoked through a shell. */
  readonly executable?: string;
  /** Hard upper bound for one encoder invocation. Default 10 minutes. */
  readonly timeoutMs?: number;
}

/**
 * Optional PNG -> KTX2 cooking with Khronos KTX Software 4.4+.
 * Settings: usage=color|ui|pixel-art|normal, codec=none|uastc|etc1s,
 * colorSpace=srgb|linear, mipmaps, quality, scale and zstd.
 * Native normal maps retain their RGB layout; no implicit channel swizzle is used.
 */
export class Ktx2AssetProcessor implements AssetProcessor {
  public readonly id = 'ktx2';
  public readonly version = '1';
  private readonly _executable: string;
  private readonly _timeoutMs: number;
  private _identity: Promise<string> | undefined;

  public constructor(options: Ktx2ProcessorOptions = {}) {
    this._executable = options.executable ?? 'ktx';
    this._timeoutMs = options.timeoutMs ?? 600_000;

    if (!Number.isSafeInteger(this._timeoutMs) || this._timeoutMs <= 0) {
      throw new TypeError('KTX timeoutMs must be a positive safe integer.');
    }
  }

  public identity(): Promise<string> {
    this._identity ??= this._identify();

    return this._identity;
  }

  private async _identify(): Promise<string> {
    let version: string;

    try {
      const { stdout, stderr } = await promisify(execFile)(this._executable, ['--version'], {
        timeout: 10_000,
        maxBuffer: 64 * 1024,
        encoding: 'utf8',
      });

      version = `${stdout}${stderr}`.trim();
    } catch (error: unknown) {
      throw new Error(
        'KTX Software is required by the ktx2 processor. Install Khronos KTX Software 4.4+ and put `ktx` on PATH, or supply an executable path.',
        { cause: error },
      );
    }

    const components = /\bv?(\d+)\.(\d+)\./.exec(version);
    const major = Number(components?.[1] ?? 0);
    const minor = Number(components?.[2] ?? 0);

    if (major < 4 || (major === 4 && minor < 4)) {
      throw new Error(`Unsupported KTX tool version "${version}". This processor requires KTX Software 4.4+.`);
    }

    // Native encoders document cross-platform differences; never reuse an incompatible cook.
    return `${version};${process.platform};${process.arch};${await executableHash(this._executable)}`;
  }

  public async process(context: AssetProcessorContext): Promise<ProcessedAsset> {
    await this.identity();

    const colorType = await pngOutputColorType(context.file);
    const args = ktx2Arguments(context.options, colorType, context.file, context.output);

    try {
      await promisify(execFile)(this._executable, args, {
        timeout: this._timeoutMs,
        maxBuffer: 256 * 1024,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
    } catch (error: unknown) {
      const stderr = typeof error === 'object' && error !== null && 'stderr' in error ? error.stderr : undefined;
      const detail = typeof stderr === 'string' || Buffer.isBuffer(stderr) ? stderr.toString().trim().slice(0, 2048) : '';

      throw new Error(`KTX cooking failed for "${context.key}".${detail === '' ? '' : ` ${detail}`}`, { cause: error });
    }

    const output = await open(context.output, 'r');
    const magic = new Uint8Array(12);

    try {
      const { bytesRead } = await output.read(magic, 0, magic.length, 0);

      if (bytesRead !== 12 || !Buffer.from(magic).equals(Buffer.from([171, 75, 84, 88, 32, 50, 48, 187, 13, 10, 26, 10]))) {
        throw new Error(`KTX tool produced an invalid KTX2 header for "${context.key}".`);
      }
    } finally {
      await output.close();
    }

    return { file: context.output, format: 'ktx2', type: 'texture' };
  }
}

const executableHash = async (executable: string): Promise<string> => {
  // An explicit tool path is pinned by bytes as well as version. PATH-resolved tools
  // are pinned by the reported version, platform and architecture; CI should pin PATH.
  if (!executable.includes('/') && !executable.includes('\\')) {
    return 'PATH';
  }

  return createHash('sha256')
    .update(await readFile(executable))
    .digest('hex');
};

const pngOutputColorType = async (file: string): Promise<number> => {
  const source = await open(file, 'r');

  try {
    const header = Buffer.alloc(33);
    const { bytesRead } = await source.read(header, 0, header.length, 0);

    if (bytesRead !== header.length || !header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw new Error('KTX cooking requires a PNG source. Other inputs remain available through copy or a custom processor.');
    }

    const width = header.readUInt32BE(16);
    const height = header.readUInt32BE(20);

    if (width === 0 || height === 0 || width * height > 64 * 1024 * 1024) {
      throw new Error('KTX cooking limits PNG sources to 64 million pixels. Use a specialized processor for larger textures.');
    }

    if (header[25] === 4 || header[25] === 6) {
      return 6;
    }

    // tRNS can add transparency to grayscale, RGB and palette images. Inspect
    // only bounded chunk headers; never load the compressed image to find it.
    const metadata = Buffer.alloc(8);
    let offset = 33;

    while (offset < 16 * 1024 * 1024) {
      const read = await source.read(metadata, 0, 8, offset);

      if (read.bytesRead !== 8) {
        throw new Error('Truncated PNG metadata.');
      }

      const type = metadata.toString('ascii', 4, 8);

      if (type === 'tRNS') {
        return 6;
      }

      if (type === 'IDAT') {
        return 2;
      }

      offset += 12 + metadata.readUInt32BE(0);
    }

    throw new Error('PNG metadata exceeds the 16 MiB inspection limit.');
  } finally {
    await source.close();
  }
};

const enumOption = <T extends string>(options: Readonly<Record<string, unknown>>, name: string, values: readonly T[], fallback: T): T => {
  const value = options[name] ?? fallback;

  if (typeof value !== 'string' || !values.includes(value as T)) {
    throw new TypeError(`ktx2 ${name} must be ${values.join(', ')}.`);
  }

  return value as T;
};

interface KtxSettings {
  readonly usage: 'color' | 'ui' | 'pixel-art' | 'normal';
  readonly codec: 'none' | 'uastc' | 'etc1s';
  readonly colorSpace: 'srgb' | 'linear';
  readonly mipmaps: boolean;
}

const ktxSettings = (options: Readonly<Record<string, unknown>>): KtxSettings => {
  const allowed = ['usage', 'codec', 'colorSpace', 'mipmaps', 'quality', 'scale', 'zstd'];

  for (const key of Object.keys(options)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`Unknown ktx2 option "${key}".`);
    }
  }

  const usage = enumOption(options, 'usage', ['color', 'ui', 'pixel-art', 'normal'], 'color');
  const codec = enumOption(options, 'codec', ['none', 'uastc', 'etc1s'], usage === 'ui' || usage === 'pixel-art' ? 'none' : 'uastc');
  const colorSpace = enumOption(options, 'colorSpace', ['srgb', 'linear'], usage === 'normal' ? 'linear' : 'srgb');
  const mipmaps = options.mipmaps ?? usage === 'color';

  if (typeof mipmaps !== 'boolean') {
    throw new TypeError('ktx2 mipmaps must be a boolean.');
  }

  if (usage === 'normal' && (colorSpace !== 'linear' || codec === 'etc1s')) {
    throw new TypeError('Normal maps require linear color and uncompressed or UASTC output.');
  }

  if (usage === 'pixel-art' && (codec !== 'none' || mipmaps || options.scale !== undefined)) {
    throw new TypeError('The pixel-art preset preserves pixels: use uncompressed output, no mipmaps, and no scale.');
  }

  return { usage, codec, colorSpace, mipmaps };
};

const ktxEncoding = (settings: KtxSettings, options: Readonly<Record<string, unknown>>): string[] => {
  if (settings.codec === 'none') {
    if (options.quality !== undefined) {
      throw new TypeError('ktx2 quality only applies to encoded output.');
    }

    return [];
  }

  const etc1s = settings.codec === 'etc1s';
  const uastcQuality = settings.usage === 'normal' ? 4 : 2;
  const quality = options.quality ?? (etc1s ? 192 : uastcQuality);
  const maximum = etc1s ? 255 : 4;

  if (typeof quality !== 'number' || !Number.isInteger(quality) || quality < (etc1s ? 1 : 0) || quality > maximum) {
    throw new TypeError(`ktx2 quality must be an integer in the ${etc1s ? '1..255' : '0..4'} range.`);
  }

  return ['--encode', etc1s ? 'basis-lz' : 'uastc', etc1s ? '--qlevel' : '--uastc-quality', String(quality)];
};

const ktxExtra = (settings: KtxSettings, options: Readonly<Record<string, unknown>>): string[] => {
  const args: string[] = [];

  if (options.scale !== undefined) {
    if (typeof options.scale !== 'number' || !Number.isFinite(options.scale) || options.scale <= 0 || options.scale > 1) {
      throw new TypeError('ktx2 scale must be greater than zero and at most one.');
    }

    args.push('--scale', String(options.scale));
  }

  if (options.zstd !== undefined) {
    if (
      settings.codec === 'etc1s' ||
      typeof options.zstd !== 'number' ||
      !Number.isInteger(options.zstd) ||
      options.zstd < 1 ||
      options.zstd > 22
    ) {
      throw new TypeError('ktx2 zstd must be 1..22 and cannot be combined with ETC1S.');
    }

    args.push('--zstd', String(options.zstd));
  }

  return args;
};

/** Exposed for reproducible command inspection without requiring the external encoder. */
export const ktx2Arguments = (
  options: Readonly<Record<string, unknown>>,
  pngColorType: number,
  input: string,
  output: string,
): string[] => {
  const settings = ktxSettings(options);

  if (![0, 2, 3, 4, 6].includes(pngColorType)) {
    throw new TypeError('Unsupported PNG color type.');
  }

  const channels = pngColorType === 0 || pngColorType === 2 ? 'R8G8B8' : 'R8G8B8A8';
  const args = [
    'create',
    '--format',
    `${channels}_${settings.colorSpace === 'srgb' ? 'SRGB' : 'UNORM'}`,
    settings.usage === 'normal' ? '--assign-tf' : '--convert-tf',
    settings.colorSpace,
    '--threads',
    '1',
  ];

  if (settings.usage === 'normal') {
    args.push('--assign-primaries', 'none');
  }

  if (settings.mipmaps) {
    args.push('--generate-mipmap');
  }

  return [...args, ...ktxEncoding(settings, options), ...ktxExtra(settings, options), input, output];
};
