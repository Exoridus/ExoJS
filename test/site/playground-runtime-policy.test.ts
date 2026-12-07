import { describe, expect, it } from 'vitest';

import { isDeployedRuntime, isProjectRuntimeCompatible, releaseArtifactHref } from '../../site/src/lib/playground-runtime-policy';
import type { SiteBuildInfo } from '../../site/src/lib/site-build-info';

const next: SiteBuildInfo = { channel: 'next', basePath: '/ExoJS/next/', packageVersion: '0.20.0', sourceSha: 'next-sha', createdAt: '' };
const stable: SiteBuildInfo = { ...next, channel: 'stable', basePath: '/ExoJS/', sourceSha: 'release-sha' };

describe('deployed Playground runtime', () => {
  it('uses this deployment for current links and only resolves matching release aliases on stable', () => {
    expect(isDeployedRuntime(null, next)).toBe(true);
    expect(isDeployedRuntime('current', next)).toBe(true);
    expect(isDeployedRuntime('0.20.0', next)).toBe(false);
    expect(isDeployedRuntime('0.20.0', stable)).toBe(true);
    expect(isDeployedRuntime('0.19.0', stable)).toBe(false);
  });

  it('does not silently adopt another build or historical project', () => {
    expect(isProjectRuntimeCompatible({ versionId: 'current', packageVersion: '0.20.0', sourceSha: 'next-sha' }, next)).toBe(true);
    expect(isProjectRuntimeCompatible({ versionId: 'current', packageVersion: '0.20.0', sourceSha: 'older-sha' }, next)).toBe(false);
    expect(isProjectRuntimeCompatible({ versionId: '0.19.0', packageVersion: '0.19.0', sourceSha: 'v0.19.0' }, next)).toBe(false);
    expect(isProjectRuntimeCompatible({ versionId: '0.20.0', packageVersion: '0.20.0', sourceSha: 'v0.20.0' }, stable)).toBe(true);
  });

  it('offers an honest release artifact destination without inventing a historical hosted site', () => {
    expect(releaseArtifactHref('0.19.0')).toBe('https://github.com/Exoridus/ExoJS/releases/tag/v0.19.0');
    expect(releaseArtifactHref('../../unsafe')).toBe('https://github.com/Exoridus/ExoJS/releases');
  });
});
