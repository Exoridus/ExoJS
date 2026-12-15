/** Bounded, file-only extraction for reviewed benchmark bundles and prepared npm tarballs. */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

export const MAX_RELEASE_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;
const MAX_ENTRIES = 50_000;
const BLOCK = 512;

const textField = (bytes: Buffer): string => bytes.toString('utf8').replace(/\0.*$/s, '');

const octal = (bytes: Buffer): number => {
  const text = textField(bytes).trim();

  if (!/^[0-7]+$/.test(text)) {
    throw new Error('Unsupported or invalid archive numeric field.');
  }

  const value = Number.parseInt(text, 8);

  if (!Number.isSafeInteger(value)) {
    throw new Error('Archive numeric field exceeds safe limits.');
  }

  return value;
};

const safeName = (name: string): string => {
  const control = [...name].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
  const ambiguous = name.split('/').some(part => part !== '.' && /[. ]$/.test(part));

  if (isAbsolute(name) || /[\\:]/.test(name) || control || ambiguous || name.split('/').includes('..')) {
    throw new Error(`Unsafe archive path: ${JSON.stringify(name)}.`);
  }

  return name
    .split('/')
    .filter(part => part !== '' && part !== '.')
    .join('/');
};

/** PAX paths are decoded before containment checks, never left to an external extractor. */
const paxPath = (bytes: Buffer): string | undefined => {
  if (bytes.length > 64 * 1024) {
    throw new Error('Archive extended header exceeds its size limit.');
  }

  let path: string | undefined;

  for (let offset = 0; offset < bytes.length;) {
    const space = bytes.indexOf(32, offset);
    const size = Number(bytes.subarray(offset, space).toString('ascii'));

    if (space < offset || !Number.isSafeInteger(size) || size <= space - offset + 2 || offset + size > bytes.length) {
      throw new Error('Invalid archive extended header.');
    }

    const record = bytes.subarray(space + 1, offset + size).toString('utf8');

    if (!record.endsWith('\n')) {
      throw new Error('Invalid archive extended header terminator.');
    }

    const equals = record.indexOf('=');
    const key = record.slice(0, equals);
    const value = record.slice(equals + 1, -1);

    if (key === 'path') {
      path = value;
    } else if (!['mtime', 'atime', 'ctime', 'uid', 'gid', 'uname', 'gname', 'comment', 'charset'].includes(key)) {
      throw new Error(`Unsupported archive extended attribute: ${key}.`);
    }

    offset += size;
  }

  return path;
};

/**
 * Extract into a fresh private directory. Links, devices, duplicate paths,
 * sparse files, traversal, truncated archives and oversized payloads fail
 * closed. Any failure removes this extraction directory, including partial files.
 */
export const extractReleaseArchive = (archive: string, destination: string): void => {
  if (statSync(archive).size > MAX_RELEASE_ARCHIVE_BYTES) {
    throw new Error('Release evidence archive exceeds 256 MiB compressed.');
  }

  mkdirSync(destination, { recursive: false });

  try {
    const tar = gunzipSync(readFileSync(archive), { maxOutputLength: MAX_EXTRACTED_BYTES });
    const paths = new Set<string>();
    let pendingPath: string | undefined;
    let terminated = false;
    let entries = 0;

    for (let offset = 0; offset + BLOCK <= tar.length;) {
      const header = tar.subarray(offset, offset + BLOCK);

      if (header.every(byte => byte === 0)) {
        if (offset + BLOCK * 2 > tar.length || !tar.subarray(offset).every(byte => byte === 0) || pendingPath !== undefined) {
          throw new Error('Invalid archive terminator or trailing payload.');
        }

        terminated = true;

        break;
      }

      const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);

      if (checksum !== octal(header.subarray(148, 156)) || ++entries > MAX_ENTRIES) {
        throw new Error('Archive checksum is invalid or its entry count exceeds 50,000.');
      }

      const bytes = octal(header.subarray(124, 136));
      const start = offset + BLOCK;
      const end = start + bytes;
      offset = start + Math.ceil(bytes / BLOCK) * BLOCK;

      if (end > tar.length || offset > tar.length) {
        throw new Error('Truncated release archive.');
      }

      const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]!);
      const body = tar.subarray(start, end);

      if (type === 'x' || type === 'L') {
        if (pendingPath !== undefined) {
          throw new Error('Ambiguous archive extended path.');
        }

        if (body.length > 64 * 1024) {
          throw new Error('Archive extended path exceeds its size limit.');
        }

        pendingPath = type === 'x' ? paxPath(body) : textField(body);

        continue;
      }

      if (type !== '0' && type !== '5') {
        throw new Error(`Unsupported archive entry type ${JSON.stringify(type)}; only regular files and directories are permitted.`);
      }

      const prefix = header[262] === 0 ? textField(header.subarray(345, 500)) : '';
      const name = safeName(pendingPath ?? `${prefix ? `${prefix}/` : ''}${textField(header.subarray(0, 100))}`);
      pendingPath = undefined;

      if ((name === '' && type !== '5') || paths.has(name) || (type === '5' && bytes !== 0)) {
        throw new Error(`Empty, duplicated or invalid archive entry ${JSON.stringify(name)}.`);
      }

      paths.add(name);
      const target = resolve(destination, name);

      if (type === '5') {
        mkdirSync(target, { recursive: true });
      } else {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, body, { flag: 'wx' });
      }
    }

    if (!terminated) {
      throw new Error('Release archive has no complete terminator.');
    }
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });

    throw error;
  }
};
