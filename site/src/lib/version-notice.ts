/** Structural identity shared by Astro and the standalone Pages composer. */
export interface VersionBuildIdentity {
  readonly channel: 'stable' | 'next';
  readonly basePath: string;
  readonly sourceSha: string;
  readonly packageVersion: string;
}

export interface VersionNotice {
  readonly tone: 'development' | 'historical' | 'archive';
  readonly title: string;
  readonly message: string;
  readonly stableHref: string;
}

const stableHref = '/ExoJS/';
export const STABLE_SITE = 'https://exoridus.github.io/ExoJS/';

// The root publication can use the Next shell and its Pagefind bundle.
// Keep archive navigation at the current mount, including standalone builds.
export const publicationHref = (base: string, pathname: string, href: string): string =>
  base === '/ExoJS/next/' && pathname.startsWith('/ExoJS/blog/') && href.startsWith(`${base}blog/`) ? href.replace(base, stableHref) : href;

export const previewNumber = (basePath: string): string | undefined => /^\/ExoJS\/pr\/([1-9]\d*)\/$/.exec(basePath)?.[1];

export const channelVersionLabel = (build: VersionBuildIdentity): string => {
  const pr = previewNumber(build.basePath);

  if (pr) {
    return `PR #${pr} preview`;
  }

  return build.channel === 'next' ? 'Next' : `Stable · v${build.packageVersion}`;
};

export const channelVersionNotice = (build: VersionBuildIdentity): VersionNotice | null => {
  const pr = previewNumber(build.basePath);

  if (pr) {
    return {
      tone: 'development',
      title: `PR #${pr} preview`,
      message: `Package v${build.packageVersion}`,
      stableHref: STABLE_SITE,
    };
  }

  if (build.channel === 'next') {
    return {
      tone: 'development',
      title: 'Next · Development preview',
      message: `Unreleased APIs may change · commit ${build.sourceSha.slice(0, 12)}.`,
      stableHref,
    };
  }

  return null;
};

export const archiveVersionNotice = (id: string, stableId: string, sha: string, runtime = false): VersionNotice => {
  const message = `${runtime ? 'Release content and Playground runtime' : 'Read-only source archive'} · commit ${sha.slice(0, 12)}.`;

  if (id.startsWith('next-')) {
    return { tone: 'development', title: 'Next · Development snapshot', message, stableHref };
  }

  if (id === stableId) {
    return { tone: 'archive', title: `Current stable · ${id}`, message, stableHref };
  }

  return { tone: 'historical', title: `Historical release · ${id}`, message, stableHref };
};
