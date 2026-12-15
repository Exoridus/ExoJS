import { describe, expect, it } from 'vitest';

import type { SiteBuildInfo } from '../../site/src/lib/site-build-info';
import { archiveVersionNotice, channelVersionLabel, channelVersionNotice } from '../../site/src/lib/version-notice';

const stable: SiteBuildInfo = {
  channel: 'stable',
  basePath: '/ExoJS/',
  sourceSha: 'a'.repeat(40),
  packageVersion: '0.21.0',
  createdAt: '',
};

describe('version notices', () => {
  it('labels stable with the actual built version and never shows a development warning', () => {
    expect(channelVersionLabel(stable)).toBe('Stable · v0.21.0');
    expect(channelVersionNotice(stable)).toBeNull();
  });

  it('distinguishes Next from a PR preview without claiming either is stable', () => {
    const next = { ...stable, channel: 'next' as const, basePath: '/ExoJS/next/' };
    const preview = { ...next, basePath: '/ExoJS/pr/1312/' };
    expect(channelVersionLabel(next)).toBe('Next');
    expect(channelVersionNotice(next)).toMatchObject({ tone: 'development', stableHref: '/ExoJS/en/' });
    expect(channelVersionLabel(preview)).toBe('PR preview');
    expect(channelVersionNotice(preview)?.title).toBe('PR preview');
  });

  it('never calls the current stable source archive a legacy release', () => {
    expect(archiveVersionNotice('v0.21.0', 'v0.21.0', stable.sourceSha).tone).toBe('archive');
    expect(archiveVersionNotice('v0.20.0', 'v0.21.0', stable.sourceSha)).toMatchObject({
      tone: 'historical',
      stableHref: '/ExoJS/en/',
    });
    expect(archiveVersionNotice('next-abc', 'v0.21.0', stable.sourceSha).tone).toBe('development');
  });
});
