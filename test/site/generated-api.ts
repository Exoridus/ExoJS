import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import type { ApiSymbolData } from '../../site/src/lib/api-schema';

// Named Vitest files also run directly, without a site build or a built dist.
execFileSync(process.execPath, ['--import', 'tsx', 'site/scripts/api-cache.ts'], { stdio: 'inherit' });
export const apiPages = JSON.parse(readFileSync('site/.api-cache/api.json', 'utf8')) as Record<string, ApiSymbolData>;
