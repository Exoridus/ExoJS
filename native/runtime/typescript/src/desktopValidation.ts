import { DesktopError } from './DesktopError.ts';
import type { DesktopEnvironment, DesktopFileRoot } from './desktopTypes.ts';

export const MAX_FILE_SIZE = (1n << 64n) - 1n;

export const encodeDesktopPath = (path: string): string => {
  if (typeof path !== 'string' || path.length === 0 || path.length > 2048 || /[\\%\u0000-\u001f\u007f:?*<>|"#]/u.test(path)) {
    throw new DesktopError('invalid-path', 'Expected a nonempty application-relative path.');
  }

  for (const point of path) {
    const code = point.codePointAt(0)!;

    if (code >= 0xd800 && code <= 0xdfff) {
      throw new DesktopError('invalid-path', 'The path contains an unpaired Unicode surrogate.');
    }
  }

  const encoder = new TextEncoder();

  if (encoder.encode(path).byteLength > 2048) {
    throw new DesktopError('invalid-path', 'The UTF-8 path exceeds the native byte limit.');
  }

  const segments = path.split('/');

  for (const segment of segments) {
    if (
      segment === '' ||
      segment === '.' ||
      segment === '..' ||
      encoder.encode(segment).byteLength > 255 ||
      /[ .]$/u.test(segment) ||
      /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu.test(segment)
    ) {
      throw new DesktopError('invalid-path', 'The path contains a forbidden segment.');
    }
  }

  return segments.map(segment => encodeURIComponent(segment)).join('/');
};

export const validateEndpoint = (value: string): string => {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new DesktopError('protocol', 'Invalid native endpoint.');
  }

  const packaged = url.origin === 'https://app.exo.invalid';
  const loopback = url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) && url.port !== '';

  if (
    (!packaged && !loopback) ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== ''
  ) {
    throw new DesktopError('protocol', 'Native endpoints must be the packaged origin or an explicit loopback development origin.');
  }

  return url.origin;
};

export const parseUnsignedSize = (value: string | null, label: string): bigint => {
  if (value === null || !/^(?:0|[1-9][0-9]{0,19})$/u.test(value)) {
    throw new DesktopError('protocol', `Missing or invalid ${label}.`);
  }

  const size = BigInt(value);

  if (size > MAX_FILE_SIZE) {
    throw new DesktopError('protocol', `${label} exceeds the native unsigned 64-bit limit.`);
  }

  return size;
};

const object = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DesktopError('protocol', 'Invalid native capability response.');
  }

  return value as Record<string, unknown>;
};

const textField = (record: Record<string, unknown>, key: string): string => {
  const value = record[key];

  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new DesktopError('protocol', `Invalid native ${key}.`);
  }

  return value;
};

const boolField = (record: Record<string, unknown>, key: string): boolean => {
  const value = record[key];

  if (typeof value !== 'boolean') {
    throw new DesktopError('protocol', `Invalid native ${key} capability.`);
  }

  return value;
};

const limitField = (record: Record<string, unknown>, key: string, maximum: number): number => {
  const value = record[key];

  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new DesktopError('protocol', `Invalid native ${key} limit.`);
  }

  return value;
};

export const validateEnvironment = (value: unknown): DesktopEnvironment => {
  const data = object(value);

  if (data.protocolVersion !== 1) {
    throw new DesktopError('protocol', 'Unsupported native protocol version.');
  }

  const host = object(data.host);
  const capabilities = object(data.capabilities);
  const files = object(capabilities.files);
  const window = object(capabilities.window);
  const limits = object(data.limits);
  const rendering = object(data.rendering);
  const profile = textField(data, 'profile');
  const configured = textField(rendering, 'configured');

  if (!['development', 'debug', 'profiling', 'release'].includes(profile) || !['auto', 'webgl2', 'webgpu'].includes(configured)) {
    throw new DesktopError('protocol', 'Unsupported native runtime profile or rendering configuration.');
  }

  return Object.freeze({
    protocolVersion: 1,
    host: Object.freeze({
      name: textField(host, 'name'),
      version: textField(host, 'version'),
      browserVersion: textField(host, 'browserVersion'),
      platform: textField(host, 'platform'),
      architecture: textField(host, 'architecture'),
    }),
    profile: profile as DesktopEnvironment['profile'],
    capabilities: Object.freeze({
      files: Object.freeze({
        content: boolField(files, 'content'),
        saves: boolField(files, 'saves'),
        config: boolField(files, 'config'),
        cache: boolField(files, 'cache'),
      }),
      window: Object.freeze({ fullscreen: boolField(window, 'fullscreen') }),
      shutdown: boolField(capabilities, 'shutdown'),
      cancellation: capabilities.cancellation === undefined ? false : boolField(capabilities, 'cancellation'),
    }),
    limits: Object.freeze({
      maxReadBytes: limitField(limits, 'maxReadBytes', 16 * 1024 * 1024),
      maxWriteBytes: limitField(limits, 'maxWriteBytes', 4 * 1024 * 1024),
      maxConcurrentRequests: limitField(limits, 'maxConcurrentRequests', 64),
    }),
    rendering: Object.freeze({ configured: configured as DesktopEnvironment['rendering']['configured'] }),
  });
};

export const validateRoot = (root: DesktopFileRoot, environment: DesktopEnvironment): void => {
  if (!['content', 'saves', 'config', 'cache'].includes(root) || environment.capabilities.files[root] !== true) {
    throw new DesktopError('unsupported', 'This filesystem capability is not enabled.');
  }
};
