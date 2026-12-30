import { copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { benchmarkAssetNames } from './benchmark-evidence.ts';
import type { CommandRunner } from './command-runner.ts';
import { sha256File } from './manifest.ts';

interface Release {
  id: number;
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
}

interface Asset {
  id: number;
  name: string;
  state: string;
  digest: string;
}

export interface DraftReceipt {
  staging: number;
  target: number;
  published: boolean;
  evidence: Asset[];
}

const validId = (id: number): boolean => Number.isSafeInteger(id) && id > 0;

/** Only the dedicated staging draft may receive private bytes, including on retries. */
export const releaseAssets = (runner: CommandRunner, dir: string, version: string) => {
  const names = benchmarkAssetNames(version);
  const tag = `v${version}`;
  const stagingTag = `benchmark-evidence-${tag}`;
  const endpoint = 'repos/{owner}/{repo}/releases';

  const gh = (...args: string[]): string => {
    const result = runner.run({ command: 'gh', args });

    if (result.code !== 0) {
      throw new Error('GitHub release operation failed. Inspect the draft before retrying.');
    }

    return result.stdout;
  };

  const pages = <T>(path: string): T[] => {
    const all: unknown = JSON.parse(gh('api', '--paginate', '--slurp', `${path}?per_page=100`));

    if (!Array.isArray(all) || !all.length || !all.every(Array.isArray)) {
      throw new Error('Invalid GitHub inventory.');
    }

    return all.flat() as T[];
  };

  const archive = join(dir, `exojs-${tag}-full.zip`);
  const alias = join(dir, 'exojs-full.zip');
  copyFileSync(archive, alias);
  const files = [
    archive,
    `${archive}.sha256`,
    alias,
    join(dir, 'artifacts/checksums.sha256'),
    join(dir, 'artifacts/release-manifest.json'),
  ];
  const expected = new Map(files.map(file => [basename(file), `sha256:${sha256File(file).sha256}`]));

  const inventory = (id: number, allowed: Map<string, string>, complete: boolean): Asset[] => {
    const assets = pages<Asset>(`${endpoint}/${id}/assets`);
    const seen = new Set<string>();
    const ids = new Set<number>();

    for (const asset of assets) {
      if (
        !validId(asset.id) ||
        ids.has(asset.id) ||
        seen.has(asset.name) ||
        !allowed.has(asset.name) ||
        asset.state !== 'uploaded' ||
        asset.digest !== allowed.get(asset.name)
      ) {
        throw new Error('Unexpected or conflicting release asset.');
      }

      seen.add(asset.name);
      ids.add(asset.id);
    }

    if (complete && seen.size !== allowed.size) {
      throw new Error('Incomplete release inventory.');
    }

    return assets.map(({ id, name, state, digest }) => ({ id, name, state, digest })).sort((a, b) => a.id - b.id);
  };

  const inspect = (privateDigests: Map<string, string>, complete: boolean) => {
    const releases = pages<Release>(endpoint);

    const find = (name: string): Release => {
      const matches = releases.filter(r => r.tag_name === name);
      const release = matches[0];

      if (matches.length !== 1 || !release || !validId(release.id) || typeof release.draft !== 'boolean') {
        throw new Error('Ambiguous release identity.');
      }

      return release;
    };

    const staging = find(stagingTag);
    const target = find(tag);

    if (!staging.draft || staging.id === target.id || target.prerelease !== false) {
      throw new Error('Unsafe evidence draft.');
    }

    const evidence = inventory(staging.id, privateDigests, true);
    const assets = inventory(target.id, expected, complete || !target.draft);

    if (assets.some(a => evidence.some(e => e.id === a.id))) {
      throw new Error('Conflicting asset IDs.');
    }

    const receipt: DraftReceipt = { staging: staging.id, target: target.id, published: !target.draft, evidence };

    return { receipt, assets };
  };

  const qualify = (archiveDigest: string, checksumDigest: string): DraftReceipt =>
    inspect(
      new Map([
        [names.archive, `sha256:${archiveDigest}`],
        [names.checksum, `sha256:${checksumDigest}`],
      ]),
      false,
    ).receipt;

  const publish = (receipt: DraftReceipt): void => {
    const check = (evidence: Asset[], complete: boolean, published = receipt.published): Asset[] => {
      const current = inspect(new Map(evidence.map(a => [a.name, a.digest])), complete);

      if (!isDeepStrictEqual(current.receipt, { ...receipt, evidence, published })) {
        throw new Error('Release identity or state changed.');
      }

      return current.assets;
    };

    if (receipt.evidence.length !== 2 || !Object.values(names).every(name => receipt.evidence.some(a => a.name === name))) {
      throw new Error('Missing evidence receipt.');
    }

    const existing = check(receipt.evidence, false);

    for (const file of files) {
      if (!existing.some(a => a.name === basename(file))) {
        gh('release', 'upload', tag, file);
      }
    }

    check(receipt.evidence, true);

    for (const [index, asset] of receipt.evidence.entries()) {
      if (index) {
        check(receipt.evidence.slice(index), true);
      }

      gh('api', '--method', 'DELETE', `${endpoint}/assets/${asset.id}`);
    }

    check([], true);

    if (!receipt.published) {
      gh(
        'api',
        '--method',
        'PATCH',
        `${endpoint}/${receipt.target}`,
        '-F',
        'draft=false',
        '-F',
        'prerelease=false',
        '-f',
        `name=ExoJS ${tag}`,
        '-F',
        `body=@${join(dir, 'release-notes.md')}`,
      );
      check([], true, true);
    }
  };

  return { qualify, publish };
};
