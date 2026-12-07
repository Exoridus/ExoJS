/** Version metadata retained for persisted provenance and historical source tools. */
export const CURRENT_VERSION_ID = 'current';

export type VersionTrack = 'stable' | 'beta' | 'legacy';

export interface VersionInfo {
  id: string;
  track: VersionTrack;
  releasedAt?: string;
  summary?: string;
  latest?: boolean;
}

const currentEntry: VersionInfo = {
  id: CURRENT_VERSION_ID,
  track: 'stable',
  summary: 'This deployment',
  latest: false,
};

/** Resolves metadata without acquiring a different runtime or a release directory. */
export const getVersionById = (id: string | null | undefined): VersionInfo | null => {
  if (id === CURRENT_VERSION_ID) {
    return currentEntry;
  }

  return id && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(id) ? { id, track: 'stable' } : null;
};

export const isCurrentVersion = (id: string | null | undefined): boolean => id === CURRENT_VERSION_ID;
