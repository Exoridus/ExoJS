import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseChannelsDocument } from './channels-document.ts';

/** Use the final composed bytes, including shared scripts and any historical reader. */
export const routeHashes = (root: string): Record<string, string> => {
  const { channels } = parseChannelsDocument(JSON.parse(readFileSync(join(root, 'channels.json'), 'utf8')));
  const routes = ['channels.json'];

  for (const entry of [channels.stable, channels.next]) {
    if (!entry) {
      continue;
    }

    for (const route of ['', 'guide/', 'api/', 'playground/', 'benchmarks/']) {
      routes.push(entry.path + route);
    }
  }

  if (existsSync(join(root, '_versions/registry.json'))) {
    routes.push('_versions/registry.json', 'v0.23.0/', `v${channels.stable.packageVersion}/`);
  }

  return Object.fromEntries(
    routes.map(route => {
      const bytes = readFileSync(join(root, route.endsWith('.json') ? route : `${route}index.html`));

      if (!bytes.length) {
        throw new Error(`Empty Pages route: ${route}`);
      }

      return [route, createHash('sha256').update(bytes).digest('hex')];
    }),
  );
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  appendFileSync(process.env['GITHUB_OUTPUT']!, `routes=${JSON.stringify(routeHashes(process.argv[2]))}\n`);
}
