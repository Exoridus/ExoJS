import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open, readFile, rm, writeFile } from 'node:fs/promises';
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

export interface AssetStatistics {
  readonly estimatedGpuBytes: number;
  readonly width?: number;
  readonly height?: number;
  readonly levels?: number;
  readonly vertices?: number;
  readonly triangles?: number;
  readonly meshes?: number;
  readonly materials?: number;
  readonly textures?: number;
  readonly extensions?: readonly string[];
}
export interface AssetAnalysisReport {
  readonly source: AssetStatistics;
  readonly cooked: AssetStatistics;
  readonly diagnostics: readonly string[];
}

export interface ProcessedAsset {
  readonly analysis?: AssetAnalysisReport;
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
  identity?(options?: Readonly<Record<string, unknown>>, format?: string): string | Promise<string>;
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

export const ktxMagic = Buffer.from([171, 75, 84, 88, 32, 50, 48, 187, 13, 10, 26, 10]);

export interface Ktx2ProcessorOptions {
  /** Installed Khronos KTX Software executable, default `ktx`. It is never invoked through a shell. */
  readonly executable?: string;
  /** Optional ImageMagick 7 executable for non-PNG rasters. */
  readonly magick?: string;
  /** Hard upper bound for one encoder invocation. Default 10 minutes. */
  readonly timeoutMs?: number;
}

/** Offline LDR texture cooking. Non-PNG inputs additionally require ImageMagick 7. */
export class Ktx2AssetProcessor implements AssetProcessor {
  public readonly id = 'ktx2';
  public readonly version = '2';
  private readonly _magick: string;
  private _rasterIdentity?: Promise<string>;
  private readonly _executable: string;
  private readonly _timeoutMs: number;
  private _identity: Promise<string> | undefined;

  public constructor(options: Ktx2ProcessorOptions = {}) {
    this._magick = options.magick ?? 'magick';
    this._executable = options.executable ?? 'ktx';
    this._timeoutMs = options.timeoutMs ?? 600_000;

    if (!Number.isSafeInteger(this._timeoutMs) || this._timeoutMs <= 0) {
      throw new TypeError('KTX timeoutMs must be a positive safe integer.');
    }
  }

  public async identity(_options?: Readonly<Record<string, unknown>>, format = 'png'): Promise<string> {
    this._identity ??= this._identify();
    const identity = await this._identity;

    if (format === 'png') {
      return identity;
    }

    if (!['jpg', 'jpeg', 'webp', 'avif', 'jxl'].includes(format)) {
      throw new Error('Expected PNG, JPEG, WebP, AVIF or JPEG XL.');
    }

    this._rasterIdentity ??= promisify(execFile)(this._magick, ['-version'], { timeout: 10000 })
      .then(async ({ stdout }) => stdout + (await executableHash(this._magick)))
      .catch((error: unknown) => {
        throw new Error('Non-PNG cooking requires ImageMagick 7 with the corresponding decoder on PATH.', { cause: error });
      });

    return identity + (await this._rasterIdentity);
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
        'KTX Software is required by the ktx2 processor. Install Khronos KTX Software 4.4.2+ and put `ktx` on PATH, or supply an executable path.',
        { cause: error },
      );
    }

    const components = /\bv?(\d+)\.(\d+)\.(\d+)/.exec(version);
    const major = Number(components?.[1] ?? 0);
    const minor = Number(components?.[2] ?? 0);

    if (major < 4 || (major === 4 && (minor < 4 || (minor === 4 && Number(components?.[3]) < 2)))) {
      throw new Error(`Unsupported KTX tool version "${version}". This processor requires KTX Software 4.4.2+.`);
    }

    // Native encoders document cross-platform differences; never reuse an incompatible cook.
    return `${version};${process.platform};${process.arch};${await executableHash(this._executable)}`;
  }

  public async process(context: AssetProcessorContext): Promise<ProcessedAsset> {
    await this.identity(context.options, context.format);
    let sourceStats: AssetStatistics;
    const raster = context.format !== 'png';
    const original = `${context.output}.source`;
    const input = raster ? `${context.output}.png` : context.file;

    try {
      if (raster) {
        const coder = context.format === 'jpg' ? 'jpeg' : context.format;
        await writeFile(original, await context.read(), { flag: 'wx' });
        await promisify(execFile)(
          this._magick,
          [
            '-limit',
            'width',
            '16384',
            '-limit',
            'height',
            '16384',
            '-limit',
            'disk',
            '0',
            `${coder}:${original}[0]`,
            '-depth',
            '8',
            `PNG:${input}`,
          ],
          { timeout: this._timeoutMs, signal: context.signal },
        );
      }

      const { colorType, width, height } = await pngOutputColorType(input);

      if (raster && ['data', 'sdf', 'msdf', 'alpha-mask', 'pixel-art'].includes(String(context.options.usage))) {
        throw new Error('Use an 8-bit PNG source for exact texels.');
      }

      sourceStats = textureStats(width, height, 1, false);
      const args = ktx2Arguments(context.options, colorType, input, context.output);
      await promisify(execFile)(this._executable, args, {
        timeout: this._timeoutMs,
        maxBuffer: 256 * 1024,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      });
    } catch (error: unknown) {
      const stderr = typeof error === 'object' && error !== null && 'stderr' in error ? error.stderr : undefined;
      const detail = typeof stderr === 'string' || Buffer.isBuffer(stderr) ? stderr.toString().trim().slice(0, 2048) : '';

      if (!detail && error instanceof Error) {
        throw error;
      }

      throw new Error(`KTX cooking failed for "${context.key}".${detail === '' ? '' : ` ${detail}`}`, { cause: error });
    } finally {
      if (raster) {
        await Promise.all([rm(original, { force: true }), rm(input, { force: true })]);
      }
    }

    const output = await open(context.output, 'r');
    const magic = Buffer.alloc(80);

    try {
      const { bytesRead } = await output.read(magic, 0, magic.length, 0);

      if (bytesRead !== magic.length || !magic.subarray(0, 12).equals(ktxMagic)) {
        throw new Error(`KTX tool produced an invalid KTX2 header for "${context.key}".`);
      }
    } finally {
      await output.close();
    }

    const width = magic.readUInt32LE(20);
    const height = magic.readUInt32LE(24);
    const levels = magic.readUInt32LE(40);
    const cooked = textureStats(width, height, levels, magic.readUInt32LE(12) === 0);

    return { file: context.output, format: 'ktx2', type: 'texture', analysis: { source: sourceStats, cooked, diagnostics: [] } };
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

export const textureStats = (width: number, height: number, levels: number, compressed: boolean): AssetStatistics => {
  let estimatedGpuBytes = 0;

  if (levels < 1 || levels > 32 || width < 1 || height < 1) {
    throw new Error('Invalid texture dimensions or mip count.');
  }

  for (let level = 0; level < levels; level++) {
    const w = Math.max(1, Math.floor(width / 2 ** level));
    const h = Math.max(1, Math.floor(height / 2 ** level));
    estimatedGpuBytes += compressed ? Math.ceil(w / 4) * Math.ceil(h / 4) * 16 : w * h * 4;
  }

  return { width, height, levels, estimatedGpuBytes };
};

const pngOutputColorType = async (file: string): Promise<{ colorType: number; width: number; height: number }> => {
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

    if (header[24] === 16) {
      throw new Error('Convert 16-bit PNG to an 8-bit runtime representation explicitly.');
    }

    if (header[25] === 4 || header[25] === 6) {
      return { colorType: 6, width, height };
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
        return { colorType: 6, width, height };
      }

      if (type === 'IDAT') {
        return { colorType: 2, width, height };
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

const usages = [
  'color',
  'base-color',
  'emissive',
  'transparent',
  'ui',
  'pixel-art',
  'normal',
  'metallic',
  'roughness',
  'occlusion',
  'orm',
  'alpha-mask',
  'data',
  'sdf',
  'msdf',
] as const;
interface KtxSettings {
  readonly usage: (typeof usages)[number];
  readonly data: boolean;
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

  const usage = enumOption(options, 'usage', usages, 'color');
  const data = !['color', 'base-color', 'emissive', 'transparent', 'ui', 'pixel-art'].includes(usage);
  const exact = ['pixel-art', 'data', 'sdf', 'msdf', 'alpha-mask'].includes(usage);
  const codec = enumOption(
    options,
    'codec',
    ['none', 'uastc', 'etc1s'],
    exact || usage === 'ui' || usage === 'transparent' ? 'none' : 'uastc',
  );
  const colorSpace = enumOption(options, 'colorSpace', ['srgb', 'linear'], data ? 'linear' : 'srgb');
  const mipmaps = options.mipmaps ?? (!exact && !['normal', 'ui', 'transparent'].includes(usage));

  if (typeof mipmaps !== 'boolean') {
    throw new TypeError('ktx2 mipmaps must be a boolean.');
  }

  validateSettings({ usage, data, codec, colorSpace, mipmaps }, exact, options.scale !== undefined);

  return { usage, data, codec, colorSpace, mipmaps };
};

const validateSettings = ({ usage, data, codec, colorSpace, mipmaps }: KtxSettings, exact: boolean, resize: boolean): void => {
  if ((usage === 'base-color' || usage === 'emissive') && colorSpace !== 'srgb') {
    throw new TypeError('Base color and emissive use sRGB transfer.');
  }

  if (data && (colorSpace !== 'linear' || codec === 'etc1s')) {
    throw new TypeError('Data maps require linear color and uncompressed or UASTC output.');
  }

  if (exact && (codec !== 'none' || mipmaps || resize)) {
    throw new TypeError('This preset preserves pixels: use uncompressed output, no mipmaps, and no scale.');
  }

  if (usage === 'transparent' && (mipmaps || resize)) {
    throw new TypeError('Transparent edges require authored alpha-aware filtering.');
  }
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
      settings.codec !== 'uastc' ||
      typeof options.zstd !== 'number' ||
      !Number.isInteger(options.zstd) ||
      options.zstd < 1 ||
      options.zstd > 22
    ) {
      throw new TypeError('ktx2 zstd must be 1..22 and requires UASTC.');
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

  const assign = ['base-color', 'emissive', 'pixel-art'].includes(settings.usage);
  const channels = settings.codec !== 'none' && (pngColorType === 0 || pngColorType === 2) ? 'R8G8B8' : 'R8G8B8A8';
  const args = [
    'create',
    '--format',
    `${channels}_${settings.colorSpace === 'srgb' ? 'SRGB' : 'UNORM'}`,
    settings.data || assign ? '--assign-tf' : '--convert-tf',
    settings.colorSpace,
    '--threads',
    '1',
  ];

  if (settings.data) {
    args.push('--assign-primaries', 'none');
  } else {
    args.push(assign ? '--assign-primaries' : '--convert-primaries', 'bt709');
  }

  if (settings.usage === 'normal' && (settings.mipmaps || options.scale !== undefined)) {
    if (pngColorType === 4 || pngColorType === 6) {
      throw new TypeError('Normal filtering requires RGB input because --normalize overwrites alpha.');
    }

    args.push('--normalize');
  }

  if (settings.mipmaps) {
    args.push('--generate-mipmap');
  }

  return [...args, ...ktxEncoding(settings, options), ...ktxExtra(settings, options), input, output];
};
