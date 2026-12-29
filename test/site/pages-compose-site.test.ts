import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildChannelsDocument,
  type ChannelSource,
  composeSite,
  extractComposedChannel,
  findCrossChannelReferences,
  parseChannelsDocument,
} from '../../scripts/pages/compose-site';
import { writeLegacyChannelRoutes, writeLocaleRedirects } from '../../scripts/pages/legacy-routes';
import { MODEL_RESOLVER, NEXT_RESOLVER } from '../../scripts/pages/shared-models';
import {
  createSiteBuildManifest,
  hashTreeFiles,
  SITE_BUILD_FILE,
  type SiteBuildIdentity,
  verifySiteTree,
} from '../../scripts/pages/site-manifest';

/**
 * The composer joins two independently qualified channel trees into the one
 * tree Pages serves: Stable at the root, Next under `next/`. For channels without a blog it adds only
 * `channels.json` and `.nojekyll`, and it proves that neither channel's bytes
 * changed on the way.
 */

let work: string;

const sha = (seed: string): string => seed.repeat(40);

const identity = (channel: 'stable' | 'next', seed: string): SiteBuildIdentity => ({
  channel,
  basePath: channel === 'stable' ? '/ExoJS/' : '/ExoJS/next/',
  sourceSha: sha(seed),
  packageVersion: channel === 'stable' ? '0.19.1' : '0.19.1',
  assetProfile: 'standard',
  createdAt: '2026-10-21T12:00:00.000Z',
  localTest: false,
});

const source = (channel: string, seed: string): ChannelSource => ({
  kind: 'ci',
  workflowId: 11,
  runId: 100,
  runAttempt: 1,
  artifactId: 200,
  artifactName: `site-${channel}-${sha(seed)}-1`,
  digest: `sha256:${'d'.repeat(64)}`,
});

const buildChannel = (channel: 'stable' | 'next', seed: string, files: Record<string, string | Buffer>): string => {
  const dir = join(work, `${channel}-${seed}`);

  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }

  const manifest = createSiteBuildManifest(dir, identity(channel, seed));
  writeFileSync(join(dir, SITE_BUILD_FILE), JSON.stringify(manifest));

  return dir;
};

const stableFiles = {
  'index.html': '<script>const baseUrl = "/ExoJS/";</script>',
  'en/index.html': '<a href="/ExoJS/en/guide/">Guide</a>',
  'preview.html': 'preview',
  'pagefind/pagefind.js': 'pf',
};

const nextFiles = {
  'index.html': '<script>const baseUrl = "/ExoJS/next/";</script>',
  'en/index.html': '<a href="/ExoJS/next/en/guide/">Guide</a><a href="/ExoJS/">Stable</a>',
  'preview.html': 'preview next',
  'pagefind/pagefind.js': 'pf next',
};

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'exo-compose-'));
});

afterEach(() => rmSync(work, { recursive: true, force: true }));

const compose = (out: string, stableDir: string, nextDir: string | null) =>
  composeSite({
    outDir: out,
    stable: { dir: stableDir, source: source('stable', 'a') },
    next: nextDir === null ? null : { dir: nextDir, source: source('next', '1') },
  });

describe('composeSite (W02)', () => {
  it('puts Stable at the root and Next under next/, adding only channels.json and .nojekyll', () => {
    const out = join(work, 'out');
    const report = compose(out, buildChannel('stable', 'a', stableFiles), buildChannel('next', '1', nextFiles));

    expect(report.problems).toEqual([]);
    expect(readdirSync(out).sort()).toEqual([
      '.nojekyll',
      'channels.json',
      'en',
      'index.html',
      'next',
      'pagefind',
      'preview.html',
      SITE_BUILD_FILE,
    ]);
    expect(readFileSync(join(out, 'next/preview.html'), 'utf8')).toBe('preview next');
    expect(readFileSync(join(out, '.nojekyll'), 'utf8')).toBe('');
  });

  it('leaves both channels byte-identical to their manifests', () => {
    const stableDir = buildChannel('stable', 'a', stableFiles);
    const nextDir = buildChannel('next', '1', nextFiles);
    const out = join(work, 'out');
    compose(out, stableDir, nextDir);

    const stableManifest = createSiteBuildManifest(stableDir, identity('stable', 'a'));
    const nextManifest = createSiteBuildManifest(nextDir, identity('next', '1'));
    const composerFiles = new Set(['channels.json', '.nojekyll']);
    expect(verifySiteTree(out, stableManifest, { allowExtra: path => path.startsWith('next/') || composerFiles.has(path) })).toEqual([]);
    expect(verifySiteTree(join(out, 'next'), nextManifest)).toEqual([]);
  });

  it('records both channels in channels.json', () => {
    const out = join(work, 'out');
    compose(out, buildChannel('stable', 'a', stableFiles), buildChannel('next', '1', nextFiles));
    const channels = parseChannelsDocument(JSON.parse(readFileSync(join(out, 'channels.json'), 'utf8')));

    expect(channels.channels.stable).toMatchObject({ basePath: '/ExoJS/', path: '', sourceSha: sha('a'), packageVersion: '0.19.1' });
    expect(channels.channels.next).toMatchObject({ basePath: '/ExoJS/next/', path: 'next/', sourceSha: sha('1'), source: { runId: 100 } });
  });

  it('composes Stable alone while Next is absent, without a next/ directory', () => {
    const out = join(work, 'out');
    const report = compose(out, buildChannel('stable', 'a', stableFiles), null);
    expect(report.problems).toEqual([]);
    expect(existsSync(join(out, 'next'))).toBe(false);
    expect(parseChannelsDocument(JSON.parse(readFileSync(join(out, 'channels.json'), 'utf8'))).channels.next).toBeNull();
  });

  it('is idempotent for the same pairing', () => {
    const stableDir = buildChannel('stable', 'a', stableFiles);
    const nextDir = buildChannel('next', '1', nextFiles);
    compose(join(work, 'one'), stableDir, nextDir);
    compose(join(work, 'two'), stableDir, nextDir);
    expect(hashTreeFiles(join(work, 'one'))).toEqual(hashTreeFiles(join(work, 'two')));
  });

  it('copies only the files a manifest lists', () => {
    const stableDir = buildChannel('stable', 'a', stableFiles);
    writeFileSync(join(stableDir, 'smuggled.js'), 'x');
    const report = compose(join(work, 'out'), stableDir, null);
    expect(report.problems.join('\n')).toMatch(/smuggled\.js/);
  });
});

describe('composeSite refuses inconsistent channels (W07)', () => {
  it('refuses swapped channels', () => {
    const report = compose(join(work, 'out'), buildChannel('next', '1', nextFiles), buildChannel('stable', 'a', stableFiles));
    expect(report.problems.join('\n')).toMatch(/channel/);
  });

  it('refuses a Stable tree that carries its own next/, channels.json or .nojekyll', () => {
    for (const [index, extra] of ['next/index.html', 'channels.json', '.nojekyll'].entries()) {
      const seed = ['b', 'c', 'e'][index]!;
      const report = compose(join(work, `out-${seed}`), buildChannel('stable', seed, { ...stableFiles, [extra]: 'x' }), null);
      expect(report.problems.join('\n'), `${extra}`).toMatch(/reserved/);
    }
  });

  it('refuses a local test build', () => {
    const dir = join(work, 'local');
    mkdirSync(dir);
    writeFileSync(join(dir, 'index.html'), 'x');
    writeFileSync(
      join(dir, SITE_BUILD_FILE),
      JSON.stringify(createSiteBuildManifest(dir, { ...identity('stable', 'a'), localTest: true })),
    );
    expect(compose(join(work, 'out'), dir, null).problems.join('\n')).toMatch(/local test/);
  });

  it('refuses an output directory that is not empty', () => {
    const out = join(work, 'out');
    mkdirSync(out);
    writeFileSync(join(out, 'old.html'), 'x');
    expect(() => compose(out, buildChannel('stable', 'a', stableFiles), null)).toThrow(/empty/);
  });
});

describe('composeSite size budget (W12)', () => {
  it('warns from 750,000,000 and refuses from 900,000,000 unpacked bytes', () => {
    const stableDir = buildChannel('stable', 'a', stableFiles);
    const warn = composeSite({
      outDir: join(work, 'warn'),
      stable: { dir: stableDir, source: source('stable', 'a') },
      next: null,
      budget: { warn: 10, refuse: 10_000 },
    });
    expect(warn.budget.level).toBe('warn');
    expect(warn.problems).toEqual([]);
    const refuse = composeSite({
      outDir: join(work, 'refuse'),
      stable: { dir: stableDir, source: source('stable', 'a') },
      next: null,
      budget: { warn: 10, refuse: 20 },
    });
    expect(refuse.budget.level).toBe('refuse');
    expect(refuse.problems.join('\n')).toMatch(/budget/);
    expect(refuse.bytes).toBe(0);
    expect(existsSync(join(work, 'refuse'))).toBe(false);
    expect(warn.forecast?.bytes).toBe(warn.bytes);
  });

  it('quantifies identical media while preserving both supported channel trees', () => {
    const shared = { 'media/example.png': 'same image bytes' };
    const stableDir = buildChannel('stable', 'a', { ...stableFiles, ...shared });
    const nextDir = buildChannel('next', '1', { ...nextFiles, ...shared });
    const report = compose(join(work, 'out'), stableDir, nextDir);
    expect(report.problems).toEqual([]);
    expect(report.forecast?.crossChannelDuplicateBytes).toBe(Buffer.byteLength(shared['media/example.png']));
    expect(report.forecast?.bytes).toBe(report.bytes);
    expect(readFileSync(join(work, 'out/next/media/example.png'), 'utf8')).toBe('same image bytes');
  });
});

describe('extractComposedChannel', () => {
  it('recovers the exact legacy Stable tree with only verified extra canonical redirects', () => {
    const stableDir = buildChannel('stable', 'a', {
      ...stableFiles,
      'en/playground/index.html': 'legacy Playground',
    });
    const out = join(work, 'legacy-stable');
    expect(compose(out, stableDir, null).problems).toEqual([]);
    writeLegacyChannelRoutes(out, hashTreeFiles(stableDir), '/ExoJS/');

    const route = join(out, 'playground/index.html');
    expect(readFileSync(route, 'utf8')).toContain('location.replace("/ExoJS/en/playground/"+location.search+location.hash)');
    const back = join(work, 'legacy-stable-back');
    extractComposedChannel(out, '', back);
    expect(hashTreeFiles(back)).toEqual(hashTreeFiles(stableDir));

    writeFileSync(route, '<script>location.replace("https://example.test/")</script>');
    expect(() => extractComposedChannel(out, '', join(work, 'rejected-redirect'))).toThrow('unexpected file playground/index.html');
  });

  it('redirects old locale bookmarks to existing canonical pages in the same channel', () => {
    const root = join(work, 'canonical-next');
    mkdirSync(join(root, 'playground/examples/showcase/orb-dodge'), { recursive: true });
    writeFileSync(join(root, 'index.html'), 'home');
    writeFileSync(join(root, 'playground/examples/showcase/orb-dodge/index.html'), 'example');
    writeLocaleRedirects(root, '/ExoJS/next/');

    for (const locale of ['en', 'de']) {
      expect(readFileSync(join(root, locale, 'playground/examples/showcase/orb-dodge/index.html'), 'utf8')).toContain(
        'location.replace("/ExoJS/next/playground/examples/showcase/orb-dodge/"+location.search+location.hash)',
      );
    }

    expect(existsSync(join(root, 'en/playground/examples/showcase/unknown/index.html'))).toBe(false);
  });

  it('recovers each channel from a composed snapshot with its hash intact', () => {
    const stableDir = buildChannel('stable', 'a', stableFiles);
    const nextDir = buildChannel('next', '1', nextFiles);
    const out = join(work, 'out');
    compose(out, stableDir, nextDir);

    const stableBack = join(work, 'stable-back');
    const nextBack = join(work, 'next-back');
    const stableManifest = extractComposedChannel(out, '', stableBack);
    const nextManifest = extractComposedChannel(out, 'next/', nextBack);

    expect(stableManifest.contentHash).toBe(createSiteBuildManifest(stableDir, identity('stable', 'a')).contentHash);
    expect(nextManifest.channel).toBe('next');
    expect(existsSync(join(stableBack, 'next'))).toBe(false);
    expect(existsSync(join(stableBack, 'channels.json'))).toBe(false);
    expect(hashTreeFiles(nextBack)).toEqual(hashTreeFiles(nextDir));
  });

  it('recovers Stable from a numbered release snapshot while preserving a signed recovery page', () => {
    const stableDir = buildChannel('stable', 'a', { ...stableFiles, '404.html': 'signed recovery' });
    const out = join(work, 'versioned');
    expect(compose(out, stableDir, null).problems).toEqual([]);
    mkdirSync(join(out, '_versions'));
    mkdirSync(join(out, 'v0.22.0'));
    mkdirSync(join(out, 'v0.23.0-rc.1'));
    writeFileSync(join(out, '_versions', 'registry.json'), 'registry');
    writeFileSync(join(out, 'v0.22.0', 'index.html'), 'archive');
    writeFileSync(join(out, 'v0.23.0-rc.1', 'index.html'), 'prerelease archive');

    const back = join(work, 'stable-back');
    extractComposedChannel(out, '', back);
    expect(hashTreeFiles(back)).toEqual(hashTreeFiles(stableDir));

    writeFileSync(join(out, '404.html'), 'altered recovery');
    expect(() => extractComposedChannel(out, '', join(work, 'rejected'))).toThrow('altered file 404.html');

    const unlisted = join(work, 'unlisted');
    expect(
      composeSite({
        outDir: unlisted,
        stable: { dir: buildChannel('stable', 'b', stableFiles), source: source('stable', 'b') },
        next: null,
      }).problems,
    ).toEqual([]);
    writeFileSync(join(unlisted, '404.html'), 'archive recovery');
    const withoutRecovery = join(work, 'without-recovery');
    extractComposedChannel(unlisted, '', withoutRecovery);
    expect(existsSync(join(withoutRecovery, '404.html'))).toBe(false);
  });
});

describe('buildChannelsDocument and parseChannelsDocument', () => {
  it('derives the pairing from both channel identities only', () => {
    const stableDir = buildChannel('stable', 'a', stableFiles);
    const nextDir = buildChannel('next', '1', nextFiles);
    const stable = createSiteBuildManifest(stableDir, identity('stable', 'a'));
    const next = createSiteBuildManifest(nextDir, identity('next', '1'));
    const first = buildChannelsDocument({
      stable: { manifest: stable, source: source('stable', 'a') },
      next: { manifest: next, source: source('next', '1') },
    });
    const again = buildChannelsDocument({
      stable: { manifest: stable, source: source('stable', 'a') },
      next: { manifest: next, source: source('next', '1') },
    });
    const stableOnly = buildChannelsDocument({ stable: { manifest: stable, source: source('stable', 'a') }, next: null });
    expect(first.pairing).toBe(again.pairing);
    expect(stableOnly.pairing).not.toBe(first.pairing);
    expect(parseChannelsDocument(JSON.parse(JSON.stringify(first)))).toEqual(first);
  });

  it('rejects a document without Stable or with a wrong path', () => {
    expect(() => parseChannelsDocument({ schemaVersion: 1, pairing: 'x', channels: { stable: null, next: null } })).toThrow(/stable/);
    expect(() => parseChannelsDocument(null)).toThrow();
  });
});

describe('findCrossChannelReferences (W01)', () => {
  it('allows version navigation to the matching page and flags unrelated links and resources', () => {
    const dir = buildChannel('next', '2', {
      'ok.html': '<a href="/ExoJS/next/en/">x</a><a href="/ExoJS/">Stable</a>',
      'bad.html': '<script src="/ExoJS/_astro/app.js"></script><img src="/ExoJS/brand/x.svg">',
      'api/sprite/index.html':
        '<a href="/ExoJS/api/sprite/?retain=1#methods">Stable</a><a href="/ExoJS/api/scene/">Scene</a><link href="/ExoJS/api/sprite/">',
    });
    const hits = findCrossChannelReferences(dir, '/ExoJS/next/', '/ExoJS/');
    expect(hits).toEqual([
      { file: 'api/sprite/index.html', url: '/ExoJS/api/scene/' },
      { file: 'api/sprite/index.html', url: '/ExoJS/api/sprite/' },
      { file: 'bad.html', url: '/ExoJS/_astro/app.js' },
      { file: 'bad.html', url: '/ExoJS/brand/x.svg' },
    ]);
  });
});

describe('Shared publication', () => {
  const meta = '<meta name="robots" content="noindex, nofollow"><link rel="canonical" href="https://exoridus.github.io/ExoJS/blog/">';
  const stableBlog = { ...stableFiles, '_publication/index.html': `${meta}Stable archive` };
  it('mounts a single indexable archive, preserving both inputs and their manifests', () => {
    const out = join(work, 'out');
    const stable = buildChannel('stable', 'a', stableBlog);
    const page = `${meta}<a href="/ExoJS/next/blog/fox/">Fox</a><script src="/ExoJS/next/_astro/app.js"></script>`;
    const next = buildChannel('next', '1', {
      ...nextFiles,
      'blog/index.html': page,
      'blog/fox.webp': 'bytes',
      'blog/source/fox.txt': 'source',
    });
    const report = compose(out, stable, next);
    expect(report.problems).toEqual([]);
    expect(report.forecast?.bytes).toBe(report.bytes);
    const html = readFileSync(join(out, 'blog/index.html'), 'utf8');
    expect(html).not.toContain('noindex');
    expect(html).toContain('href="/ExoJS/blog/fox/"');
    expect(html).toContain('src="/ExoJS/next/_astro/app.js"');
    expect(readFileSync(join(out, 'next/blog/index.html'), 'utf8')).toBe(page);
    expect(readFileSync(join(out, 'blog/source/fox.txt'), 'utf8')).toBe('source');

    for (const path of ['', 'next/'] as const) {
      const target = join(work, path ? 'extracted-next' : 'extracted-stable');
      extractComposedChannel(out, path, target);
      expect(hashTreeFiles(target)).toEqual(hashTreeFiles(path ? next : stable));
    }
  });
  it('keeps the archive available with Stable alone', () => {
    const out = join(work, 'out');
    expect(compose(out, buildChannel('stable', 'a', stableBlog), null).problems).toEqual([]);
    expect(readFileSync(join(out, 'blog/index.html'), 'utf8')).toContain('Stable archive');
  });
  it('refuses unrecognised blog paths and missing canonical metadata', () => {
    const stable = buildChannel('stable', 'a', stableBlog);

    for (const files of [{ 'blog/index.html': meta, 'blog/other.js': 'x' }, { 'blog/index.html': 'unexpected' }] as Array<
      Record<string, string>
    >) {
      const next = buildChannel('next', files['blog/other.js'] ? '1' : '2', { ...nextFiles, ...files });
      expect(() => compose(join(work, 'out'), stable, next)).toThrow(/Unsupported blog path|Missing publication metadata/);
    }
  });
});

describe('shared model delivery', () => {
  const root = 'vendor/exojs-assets/media/models/meridian/';

  const model = (uri?: string) => {
    const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri }] }));
    const header = Buffer.alloc(20);
    header.write('glTF');
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(json.length + 20, 8);
    header.writeUInt32LE(json.length, 12);
    header.write('JSON', 16);

    return Buffer.concat([header, json]);
  };

  it('only shares identical standalone catalog models and recovers the exact Next candidate', () => {
    const same = `${root}same.glb`;
    const local = `${root}relative.glb`;
    const different = `${root}different.glb`;
    const files = { [same]: model(), [local]: model('page.bin'), [different]: model() };
    const stable = buildChannel('stable', 'a', { ...stableFiles, ...files });
    const next = buildChannel('next', 'b', { ...nextFiles, ...files, [different]: 'changed', [MODEL_RESOLVER]: NEXT_RESOLVER });
    const out = join(work, 'pair');
    const report = compose(out, stable, next);
    expect(report.problems).toEqual([]);
    expect(report.bytes).toBe(report.forecast?.bytes);
    expect(existsSync(join(out, 'next', same))).toBe(false);
    expect(readFileSync(join(out, 'next', local))).toEqual(files[local]);
    expect(readFileSync(join(out, 'next', different), 'utf8')).toBe('changed');
    expect(readFileSync(join(out, 'next', MODEL_RESOLVER), 'utf8')).toContain('models/meridian/same.glb');
    const dest = join(work, 'restored');
    extractComposedChannel(out, 'next/', dest);
    expect(hashTreeFiles(dest)).toEqual(hashTreeFiles(next));
    writeFileSync(join(out, same), 'altered');
    expect(() => extractComposedChannel(out, 'next/', join(work, 'corrupt'))).toThrow('Invalid shared model');
  });

  it('recovers a sharing-capable Next candidate carried intact by an older publisher', () => {
    const files = { [`${root}same.glb`]: model() };
    const stable = buildChannel('stable', 'a', { ...stableFiles, ...files });
    const next = buildChannel('next', 'b', { ...nextFiles, ...files, [MODEL_RESOLVER]: NEXT_RESOLVER });
    cpSync(next, join(stable, 'next'), { recursive: true });

    const dest = join(work, 'recovered');
    extractComposedChannel(stable, 'next/', dest);
    expect(hashTreeFiles(dest)).toEqual(hashTreeFiles(next));

    rmSync(join(stable, 'next', root, 'same.glb'));
    expect(() => extractComposedChannel(stable, 'next/', join(work, 'incomplete'))).toThrow('not intact');
  });

  it('keeps older resolvers and their media local', () => {
    const files = { [`${root}old.glb`]: model(), [MODEL_RESOLVER]: 'legacy' };
    const out = join(work, 'pair');
    expect(compose(out, buildChannel('stable', 'a', files), buildChannel('next', 'b', files)).problems).toEqual([]);
    expect(readFileSync(join(out, 'next', root, 'old.glb'))).toEqual(model());
  });
});
