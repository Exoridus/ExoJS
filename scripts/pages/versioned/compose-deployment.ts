import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { extractZip } from '../archive-safety.ts';
import { verifyChannelTree, verifyDigest } from '../channel-artifact.ts';
import { extractComposedChannel } from '../compose-site.ts';
import { evaluateSiteSize, SITE_SIZE_REFUSE_BYTES } from '../site-budget.ts';
import { readSiteBuildManifest, SITE_BUILD_FILE } from '../site-manifest.ts';
import { snapshotSource } from './source-snapshot.ts';
import { composeArchivePlatform } from './static-platform.ts';
import { ContentStore } from './store.ts';

interface ReleasePin {
  tag: string;
  source: string;
  manifest: string;
}

const retained = (tag: string): boolean => {
  const match = /^v(\d+)\.(\d+)\.\d+$/.exec(tag);

  return !!match && (Number(match[1]) > 0 || Number(match[2]) >= 23);
};

/** Use the publication's annotated tag as the permanent manifest pin. */
export const historyPins = (root: string, stable: string, source: string, published: readonly string[]): ReleasePin[] => {
  const expected = new Set(published.filter(retained));

  if (!retained(stable) || !/^[a-f0-9]{40}$/.test(source)) {
    throw new Error('Invalid Stable identity.');
  }

  const tags = execFileSync(
    'git',
    ['for-each-ref', '--sort=version:refname', '--format=%(refname:strip=2) %(*objectname) %(contents:subject)', 'refs/tags/v*'],
    { cwd: root, encoding: 'utf8' },
  );
  const pins: ReleasePin[] = [];
  let found = false;

  for (const line of tags.split('\n')) {
    const [tag, sha, ...claim] = line.split(' ');

    if (!expected.delete(tag)) {
      continue;
    }

    const manifest = claim.at(-1);

    if (
      !/^[a-f0-9]{40}$/.test(sha) ||
      !manifest ||
      !/^[a-f0-9]{64}$/.test(manifest) ||
      claim.join(' ') !== `ExoJS ${tag}, release-manifest sha256 ${manifest}`
    ) {
      throw new Error(`Missing trusted manifest pin for ${tag}.`);
    }

    if (tag === stable) {
      if (sha !== source) {
        throw new Error('Stable source differs from its release tag.');
      }

      found = true;
    } else {
      pins.push({ tag, source: sha, manifest });
    }
  }

  if (expected.size || !found || (stable !== 'v0.23.0' && !pins.some(pin => pin.tag === 'v0.23.0'))) {
    throw new Error('Incomplete release history. Fetch full history including v0.23.0.');
  }

  return pins;
};

export const websiteReleases = (stableTag: string, stableSource: string, pins: readonly ReleasePin[] = []): Map<string, string> => {
  const revisions = new Map(pins.map(release => [release.tag, release.source]));
  revisions.set(stableTag, stableSource);

  for (const tag of revisions.keys()) {
    if (!retained(tag)) {
      throw new Error('Website history starts at v0.23.0');
    }
  }

  return revisions;
};

export const historicalZipDigest = (bytes: Buffer, pin: ReleasePin): string => {
  const problem = verifyDigest(bytes, `sha256:${pin.manifest}`);

  if (problem) {
    throw new Error(problem);
  }

  const manifest = JSON.parse(bytes.toString('utf8'));

  if (
    manifest.tag !== pin.tag ||
    manifest.revision !== pin.source ||
    manifest.version !== pin.tag.slice(1) ||
    manifest.fullZip?.file !== `exojs-${pin.tag}-full.zip` ||
    !/^[a-f0-9]{64}$/.test(manifest.fullZip.sha256)
  ) {
    throw new Error(`Invalid release manifest for ${pin.tag}.`);
  }

  return `sha256:${manifest.fullZip.sha256}`;
};

const downloadHistoricalSites = async (directory: string, pins: readonly ReleasePin[]): Promise<Map<string, string>> => {
  const trees = new Map<string, string>();

  for (const pin of pins) {
    const { tag, source } = pin;
    const name = `exojs-${tag}-full`;
    const base = `https://github.com/Exoridus/ExoJS/releases/download/${tag}`;
    const metadata = await fetch(`${base}/release-manifest.json`);

    if (!metadata.ok) {
      throw new Error(`Missing ${tag} release manifest: HTTP ${metadata.status}`);
    }

    const digest = historicalZipDigest(Buffer.from(await metadata.arrayBuffer()), pin);
    const response = await fetch(`${base}/${name}.zip`);

    if (!response.ok) {
      throw new Error(`Could not download the official ${tag} Full ZIP: HTTP ${response.status}`);
    }

    const bytes = Buffer.from(await response.arrayBuffer());
    const problem = verifyDigest(bytes, digest);

    if (problem) {
      throw new Error(`${tag}: ${problem}`);
    }

    const target = join(directory, tag);
    extractZip(bytes, target, { maxUnpackedBytes: SITE_SIZE_REFUSE_BYTES });
    const root = [join(target, 'site'), join(target, name, 'site')].find(site => existsSync(join(site, SITE_BUILD_FILE)));

    if (!root) {
      throw new Error(`Missing site build in the official ${tag} Full ZIP`);
    }

    const manifest = readSiteBuildManifest(root);

    for (const file of ['serve.mjs', 'README.md']) {
      if (!manifest.files.some(entry => entry.path === file)) {
        rmSync(join(root, file), { force: true });
      }
    }

    const verified = verifyChannelTree(root, { channel: 'stable', sourceSha: source });

    if (!verified.manifest || verified.problems.length || `v${verified.manifest.packageVersion}` !== tag) {
      throw new Error(`Invalid ${tag} release site: ${verified.problems.join(', ')}`);
    }

    trees.set(tag, root);
  }

  return trees;
};

/** Projects the verified live channels and retained release sites into the Pages upload tree. */
export const composeVersionedDeployment = (
  composed: string,
  output: string,
  work: string,
  historical: Map<string, string>,
  pins: readonly ReleasePin[],
): ReturnType<typeof composeArchivePlatform> => {
  const stable = readSiteBuildManifest(composed);
  const next = readSiteBuildManifest(join(composed, 'next'));
  const stableTag = `v${stable.packageVersion}`;
  const source = new ContentStore(join(work, 'content'));
  const revisions = websiteReleases(stableTag, stable.sourceSha, pins);

  if (!historical.has(stableTag)) {
    const root = join(work, stableTag);
    extractComposedChannel(composed, '', root);
    historical.set(stableTag, root);
  }

  const versions = [...revisions].map(([tag, sha]) => snapshotSource(source, resolve('.'), tag, 'release', sha, historical.get(tag)));
  const development = snapshotSource(source, resolve('.'), next.sourceSha, 'next', undefined, join(composed, 'next'));
  source.publish({ schemaVersion: 1, stable: stableTag, next: development.id, versions: [...versions, development] });

  return composeArchivePlatform(composed, source.root, output, historical);
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [composed, output, work, report, ...local] = process.argv.slice(2);

  if (!composed || !output || !work || !report || existsSync(output)) {
    throw new Error('Usage: compose-deployment.ts COMPOSED NEW_OUTPUT WORK REPORT [vX.Y.Z=/verified/site ...]');
  }

  const stable = readSiteBuildManifest(composed);
  // A tag may already exist for an interrupted publication. Only official,
  // published releases belong in Pages. A missing tag must not drop history.
  const published = local.length
    ? [...local.map(value => value.split('=')[0]), `v${stable.packageVersion}`]
    : execFileSync(
        'gh',
        [
          'api',
          '--paginate',
          'repos/Exoridus/ExoJS/releases?per_page=100',
          '--jq',
          '.[] | select(.draft == false and .prerelease == false) | .tag_name',
        ],
        { encoding: 'utf8' },
      )
        .trim()
        .split('\n');
  const pins = historyPins(resolve('.'), `v${stable.packageVersion}`, stable.sourceSha, published);
  const historical = local.length
    ? new Map(
        local.map(value => {
          const [tag, root] = value.split('=', 2);

          if (!tag || !root) {
            throw new Error('Invalid local release site argument');
          }

          return [tag, resolve(root)] as const;
        }),
      )
    : await downloadHistoricalSites(join(work, 'releases'), pins);

  for (const { tag } of pins) {
    if (!historical.has(tag)) {
      throw new Error(`Missing verified release site for ${tag}`);
    }
  }

  const composedPlatform = composeVersionedDeployment(composed, output, work, historical, pins);
  const budget = evaluateSiteSize(composedPlatform.bytes);
  mkdirSync(resolve(report, '..'), { recursive: true });
  writeFileSync(report, `${JSON.stringify({ ...composedPlatform, budget }, null, 2)}\n`);
  console.log(`[versioned-pages] ${budget.message}`);
}
