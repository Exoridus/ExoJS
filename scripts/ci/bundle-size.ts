import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Rolldown rebases external imports against size-limit's temporary entry.
// Keep each unique entry at a fixed depth relative to dist on Windows and POSIX.
const temporary = resolve('.workspace');
process.env.TMPDIR = temporary;
process.env.TEMP = temporary;
process.env.TMP = temporary;

// Resolve the installed CLI without a shell or a platform-specific .bin shim.
const require = createRequire(import.meta.url);
const manifestPath = require.resolve('size-limit/package.json');
const bin = resolve(dirname(manifestPath), (require(manifestPath) as { bin: string }).bin);
await import(pathToFileURL(bin).href);
