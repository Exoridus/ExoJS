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

const stableHref = '/ExoJS/en/';

export const channelVersionLabel = (build: VersionBuildIdentity): string => {
  if (build.basePath.startsWith('/ExoJS/pr/')) {
    return 'PR preview';
  }

  return build.channel === 'next' ? 'Next' : `Stable · v${build.packageVersion}`;
};

export const channelVersionNotice = (build: VersionBuildIdentity): VersionNotice | null => {
  if (build.basePath.startsWith('/ExoJS/pr/')) {
    return {
      tone: 'development',
      title: 'PR preview',
      message: `Unreleased changes · commit ${build.sourceSha.slice(0, 12)}. Not a stable release.`,
      stableHref,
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

export const archiveVersionNotice = (id: string, stableId: string, sha: string): VersionNotice => {
  const message = `Read-only source archive · commit ${sha.slice(0, 12)}. This is not a qualified historical runtime.`;

  if (id.startsWith('next-')) {
    return { tone: 'development', title: 'Next · Development snapshot', message, stableHref };
  }

  if (id === stableId) {
    return { tone: 'archive', title: `Current stable · ${id}`, message, stableHref };
  }

  return { tone: 'historical', title: `Historical release · ${id}`, message, stableHref };
};
