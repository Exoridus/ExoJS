import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { readSiteBuildManifest, type SiteBuildIdentity } from '../site-manifest.ts';
import { digest, jsonBytes } from './store.ts';

export const API_SNAPSHOT = 'api-records.json.gz';

type Identity = Pick<SiteBuildIdentity, 'sourceSha' | 'channel' | 'packageVersion'>;

export const encodeApiSnapshot = ({ sourceSha, channel, packageVersion }: Identity, pages: Record<string, unknown>): Buffer =>
  gzipSync(jsonBytes({ schemaVersion: 1, sourceSha, channel, packageVersion, pages }));

const matches = (identity: Identity, expected: Identity) =>
  identity.sourceSha === expected.sourceSha && identity.packageVersion === expected.packageVersion && identity.channel === expected.channel;

export const decodeApiSnapshot = (bytes: Buffer, expected: Identity): Record<string, unknown> => {
  const snapshot = JSON.parse(gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 }).toString());

  if (snapshot.schemaVersion !== 1 || !matches(snapshot, expected) || !snapshot.pages || !Object.keys(snapshot.pages).length) {
    throw new Error('Wrong API snapshot identity or schema');
  }

  return snapshot.pages;
};

/** Read only the API payload inventoried by the selected channel, never the publisher's working copy. */
export const readApiSnapshot = (site: string, expected: Identity): Record<string, unknown> => {
  const manifest = readSiteBuildManifest(site);
  const entry = manifest.files.find(file => file.path === API_SNAPSHOT);

  if (!matches(manifest, expected) || manifest.localTest || !entry) {
    throw new Error(`Missing matching API snapshot for ${expected.sourceSha}`);
  }

  const bytes = readFileSync(join(site, API_SNAPSHOT));

  if (bytes.length !== entry.size || digest(bytes) !== entry.sha256) {
    throw new Error('API snapshot integrity failure');
  }

  const pages = decodeApiSnapshot(bytes, expected);
  const routes = new Set(
    manifest.files.flatMap(({ path }) => {
      const slug = /^api\/([^/]+)\/index\.html$/.exec(path)?.[1];

      return slug && slug !== 'all' ? [slug] : [];
    }),
  );
  const slugs = Object.keys(pages);

  if (!slugs.length || slugs.length !== routes.size || slugs.some(slug => !/^[a-z0-9-]+$/.test(slug) || !routes.has(slug))) {
    throw new Error('API snapshot does not match the rendered routes');
  }

  return pages;
};
