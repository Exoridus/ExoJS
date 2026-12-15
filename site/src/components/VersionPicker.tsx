import { useState } from 'react';

import { siteBuild } from '../lib/site-build-info';
import { type VersionRegistry } from '../lib/version-content';
import { versionContent } from '../lib/version-content-client';

interface Props {
  locale: 'en' | 'de';
  baseUrl: string;
  currentPath: string;
}

/** The live application never installs another runtime in place. */
export const VersionPicker = ({ locale, baseUrl, currentPath }: Props): JSX.Element => {
  const [registry, setRegistry] = useState<VersionRegistry | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [locationSuffix, setLocationSuffix] = useState('');
  const route = currentPath.startsWith(baseUrl) ? currentPath.slice(baseUrl.length) : `${locale}/`;
  const href = (base: string): string => base + route + locationSuffix;
  const label = siteBuild.channel === 'next' ? 'Next' : `v${siteBuild.packageVersion}`;

  const load = (): void => {
    if (registry || loading) {
      return;
    }

    setUnavailable(false);
    setLoading(true);
    void versionContent
      .registry()
      .then(setRegistry)
      .catch(() => setUnavailable(true))
      .finally(() => setLoading(false));
  };

  return (
    <details
      onToggle={event => {
        if (event.currentTarget.open) {
          setLocationSuffix(window.location.search + window.location.hash);
          load();
        }
      }}
      className="version-picker"
    >
      <summary aria-label={`ExoJS version: ${label}`}>{label}</summary>
      <div className="version-picker-links">
        <a href={href('/ExoJS/')}>Latest stable</a>
        <a href={href('/ExoJS/next/')}>Next</a>
        {registry?.versions
          .filter(entry => entry.id.startsWith('v'))
          .map(entry => (
            <a key={entry.id} href={href(entry.applicationBase ?? `/ExoJS/${entry.id}/`)}>
              {entry.id}
              {entry.applicationBase ? '' : ' (source archive)'}
            </a>
          ))}
        {loading && <span role="status">Loading versions…</span>}
        {unavailable && <span role="status">Historical versions are not published here.</span>}
      </div>
    </details>
  );
};
