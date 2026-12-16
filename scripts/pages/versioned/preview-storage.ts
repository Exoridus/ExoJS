import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { readSiteBuildManifest, SITE_BUILD_FILE, type SiteBuildFileEntry } from '../site-manifest.ts';
import { previewAssetNames, previewHtmlTemplate, restorePreviewHtml } from './preview-html.ts';
import type { PreviewLedger } from './preview-state.ts';
import { digest, jsonBytes } from './store.ts';

const STATE_KEY = 'previews.json';
const LEASE_KEY = 'writer-lease.json';
const blobKey = (sha256: string): string => `blobs/${sha256}`;
const applicationKey = (sha256: string): string => `applications/${sha256}.json`;

export interface PreviewApplication {
  files: Array<SiteBuildFileEntry & { html?: true; originalSize?: number; islands?: string[] }>;
  assets?: Record<string, string>;
}

/** Stage a verified artifact as immutable files. A manifest keeps the browser's original relative URLs intact. */
export const stagePreview = (site: string, output: string): string => {
  const manifest = readSiteBuildManifest(site);

  if (!manifest.localTest || !/^\/ExoJS\/pr\/[1-9]\d*\/$/.test(manifest.basePath)) {
    throw new Error('Expected an isolated preview build');
  }

  if (manifest.files.some(file => file.path === 'status.json')) {
    throw new Error('Artifact reserves the preview status route');
  }

  const record = readFileSync(join(site, SITE_BUILD_FILE));
  const files: PreviewApplication['files'] = [];
  const assets = previewAssetNames(manifest.files.map(file => file.path));
  const names = new Map(Object.entries(assets).map(([name, path]) => [path, name]));
  mkdirSync(join(output, 'blobs'), { recursive: true });

  for (const file of [...manifest.files, { path: SITE_BUILD_FILE, sha256: digest(record), size: record.length }]) {
    let bytes = readFileSync(join(site, file.path));
    let stored: PreviewApplication['files'][number] = file;

    if (bytes.length !== file.size || digest(bytes) !== file.sha256) {
      throw new Error(`Preview artifact changed during staging: ${file.path}`);
    }

    if (file.path.endsWith('.html')) {
      const text = bytes.toString('utf8');
      const islands: string[] = [];
      const template = previewHtmlTemplate(text, manifest.sourceSha, manifest.basePath, names, islands);

      if (template !== text) {
        const restored = restorePreviewHtml(template, manifest.sourceSha, manifest.basePath, assets, islands);

        if (!bytes.equals(Buffer.from(restored))) {
          throw new Error(`Preview HTML cannot be restored exactly: ${file.path}`);
        }

        bytes = Buffer.from(template);
        stored = { path: file.path, sha256: digest(bytes), size: bytes.length, originalSize: file.size, html: true, islands };
      }
    }

    files.push(stored);
    writeFileSync(join(output, blobKey(stored.sha256)), bytes);
  }

  const application = jsonBytes({ files, assets } satisfies PreviewApplication);
  const identity = digest(application);
  mkdirSync(join(output, 'applications'), { recursive: true });
  writeFileSync(join(output, applicationKey(identity)), application);

  return identity;
};

/** A bucket lease serializes writers and collection. ETags guard both ownership and the commit point. */
export class PreviewBucket {
  private etag: string | undefined;
  private readonly endpoint: string;
  private readonly bucket: string;
  private readonly scratch: string;

  constructor(endpoint: string, bucket: string, scratch: string) {
    if (!/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
      throw new Error('Invalid isolated preview bucket configuration');
    }

    this.endpoint = endpoint;
    this.bucket = bucket;
    this.scratch = scratch;
    mkdirSync(scratch, { recursive: true });
  }

  private aws(args: string[]): string {
    return execFileSync('aws', ['--endpoint-url', this.endpoint, '--region', 'auto', '--output', 'json', ...args], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required',
        AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
        AWS_PAGER: '',
      },
    });
  }

  private api(command: string, ...args: string[]): string {
    return this.aws(['s3api', command, '--bucket', this.bucket, ...args]);
  }

  private list(prefix: string): Array<{ Key: string; Size: number }> {
    const data = JSON.parse(this.api('list-objects-v2', '--prefix', prefix)) as { Contents?: Array<{ Key: string; Size: number }> };

    return data.Contents ?? [];
  }

  private read<T>(key: string): { etag: string; value: T } {
    const path = join(this.scratch, 'object.json');
    const { ETag } = JSON.parse(this.api('get-object', '--key', key, path)) as { ETag: string };

    return { etag: ETag, value: JSON.parse(readFileSync(path, 'utf8')) as T };
  }

  private put(key: string, value: unknown, etag?: string): string {
    const path = join(this.scratch, 'control.json');
    writeFileSync(path, jsonBytes(value));
    const result = JSON.parse(
      this.api('put-object', '--key', key, '--body', path, ...(etag ? ['--if-match', etag] : ['--if-none-match', '*'])),
    ) as { ETag: string };

    return result.ETag;
  }

  async exclusive(operation: () => Promise<void>): Promise<void> {
    const waitUntil = Date.now() + 6 * 60_000;
    let lease: string | undefined;

    while (!lease && Date.now() < waitUntil) {
      const current = this.list(LEASE_KEY).length ? this.read<{ expires: number }>(LEASE_KEY) : undefined;

      if (!current || current.value.expires <= Date.now()) {
        try {
          // Longer than the maximum publisher job duration, including artifact upload and cleanup.
          lease = this.put(LEASE_KEY, { expires: Date.now() + 35 * 60_000 }, current?.etag);
        } catch (error) {
          if (!String((error as { stderr?: string }).stderr).includes('PreconditionFailed')) {
            throw error;
          }
        }
      }

      if (!lease) {
        await delay(5000);
      }
    }

    if (!lease) {
      throw new Error('Another preview writer still holds the bucket lease');
    }

    try {
      await operation();
    } finally {
      this.put(LEASE_KEY, { expires: 0 }, lease);
    }
  }

  load(): PreviewLedger {
    if (!this.list(STATE_KEY).some(row => row.Key === STATE_KEY)) {
      return {};
    }

    const state = this.read<PreviewLedger>(STATE_KEY);
    this.etag = state.etag;

    return state.value;
  }

  save(ledger: PreviewLedger): void {
    this.etag = this.put(STATE_KEY, ledger, this.etag);
  }

  upload(staged: string): void {
    this.aws(['s3', 'sync', staged, `s3://${this.bucket}/`, '--size-only', '--no-follow-symlinks', '--only-show-errors']);
  }

  collect(ledger: PreviewLedger): number {
    const live = new Set<string>();

    for (const state of Object.values(ledger)) {
      if (!state.deployment) {
        continue;
      }

      const key = applicationKey(state.deployment.applicationHash);

      if (live.has(key)) {
        continue;
      }

      const { value } = this.read<PreviewApplication>(key);
      live.add(key);

      for (const file of value.files) {
        live.add(blobKey(file.sha256));
      }
    }

    const rows = [...this.list('applications/'), ...this.list('blobs/')];
    const available = new Set(rows.map(row => row.Key));

    if ([...live].some(key => !available.has(key))) {
      throw new Error('A deployed preview references a missing resource');
    }

    const garbage = rows.filter(row => !live.has(row.Key));
    const request = join(this.scratch, 'delete.json');

    for (let start = 0; start < garbage.length; start += 1000) {
      writeFileSync(request, jsonBytes({ Objects: garbage.slice(start, start + 1000).map(({ Key }) => ({ Key })), Quiet: true }));
      const result = JSON.parse(this.api('delete-objects', '--delete', `file://${request}`)) as { Errors?: unknown[] };

      if (result.Errors?.length) {
        throw new Error('Preview cleanup could not remove all unreachable objects');
      }
    }

    return garbage.reduce((bytes, row) => bytes + row.Size, 0);
  }
}
