import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The editor bundles Monaco as ESM. Astro would copy any legacy AMD files
// left in public by a previous build, including their vendored sanitizer.
rmSync(fileURLToPath(new URL('../public/vendor/monaco/vs', import.meta.url)), { recursive: true, force: true });
