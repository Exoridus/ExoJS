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

const RELEASES = [
  {
    tag: 'v0.20.0',
    source: '61d2a038eca80f4166d24a9b5693d43cc99f50de',
    digest: 'sha256:2daa1aff79254d4deb4aa8f2cb3afcbc0ff388d778133a604ec04d52fad17159',
  },
  {
    tag: 'v0.21.0',
    source: 'adf3b4fbd7e5735094a61661b8d4720cae8772c7',
    digest: 'sha256:287706333b7516d3babe8ed8f7f6d4736d27a4123436c6409f4812ddd3a8fa30',
  },
  {
    tag: 'v0.22.0',
    source: '3cd98dd2ba3dc7c765b1dd05cc2ec2c8030b6283',
    digest: 'sha256:988b93485c6de9cfb6288aa3e60f61bc309d8ab36a6402e59172e7d507d2892f',
  },
] as const;

const downloadHistoricalSites = async (directory: string): Promise<Map<string, string>> => {
  const trees = new Map<string, string>();

  for (const { tag, source, digest } of RELEASES) {
    const name = `exojs-${tag}-full`;
    const response = await fetch(`https://github.com/Exoridus/ExoJS/releases/download/${tag}/${name}.zip`);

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
): ReturnType<typeof composeArchivePlatform> => {
  const stable = readSiteBuildManifest(composed);
  const next = readSiteBuildManifest(join(composed, 'next'));
  const stableTag = `v${stable.packageVersion}`;
  const source = new ContentStore(join(work, 'content'));
  const revisions = new Map<string, string>(RELEASES.map(release => [release.tag, release.source]));

  if (!revisions.has(stableTag)) {
    revisions.set(stableTag, stable.sourceSha);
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
    : await downloadHistoricalSites(join(work, 'releases'));

  for (const { tag } of RELEASES) {
    if (!historical.has(tag)) {
      throw new Error(`Missing verified release site for ${tag}`);
    }
  }

  const composedPlatform = composeVersionedDeployment(composed, output, work, historical);
  const budget = evaluateSiteSize(composedPlatform.bytes);
  mkdirSync(resolve(report, '..'), { recursive: true });
  writeFileSync(report, `${JSON.stringify({ ...composedPlatform, budget }, null, 2)}\n`);
  console.log(`[versioned-pages] ${budget.message}`);
}
