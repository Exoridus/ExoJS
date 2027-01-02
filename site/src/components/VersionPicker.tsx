import { useRef, useState } from 'react';

import { siteBuild } from '../lib/site-build-info';
import { type VersionRegistry } from '../lib/version-content';
import { versionContent, VersionContentClient } from '../lib/version-content-client';
import { previewNumber, STABLE_SITE } from '../lib/version-notice';
import { Glyph } from './Glyph';
import { usePopover } from './usePopover';

interface Props {
  baseUrl: string;
  currentPath: string;
  label: string;
}

const stableVersions = new VersionContentClient(new URL('_versions/', STABLE_SITE).href);

/** The live application never installs another runtime in place. */
export const VersionPicker = ({ baseUrl, currentPath, label }: Props): JSX.Element => {
  const panelRef = useRef<HTMLDetailsElement>(null);
  const closeOnEscape = usePopover(panelRef);
  const [registry, setRegistry] = useState<VersionRegistry | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [verifiedUrl, setVerifiedUrl] = useState('');
  const [locationSuffix, setLocationSuffix] = useState('');
  const route = currentPath.startsWith(baseUrl) ? currentPath.slice(baseUrl.length) : '';
  const stableBase = previewNumber(baseUrl) ? STABLE_SITE : '/ExoJS/';
  // The channels can expose different symbols. Advertise the API index
  // until the other site confirms the page, without shipping a stale slug map.
  const liveChannel = baseUrl === '/ExoJS/next/' || baseUrl === stableBase;
  const otherBase = baseUrl === '/ExoJS/next/' ? stableBase : `${stableBase}next/`;
  const candidate = liveChannel && /^api\/[a-z0-9-]+\/$/.test(route) ? otherBase + route : null;
  const needsIndex = (base: string): boolean => base === otherBase && candidate !== null && candidate !== verifiedUrl;

  // Documentation opens separately so changing tracks preserves the story and its controls.
  const editorial = route.startsWith('blog/');

  const href = (base: string): string => {
    if (editorial) {
      return base;
    }

    return needsIndex(base) ? `${base}api/` : base + route + locationSuffix;
  };

  const destination = editorial ? { target: '_blank', rel: 'noopener noreferrer' } : {};

  const load = (): void => {
    if (registry || loading) {
      return;
    }

    setUnavailable(false);
    setLoading(true);
    void (previewNumber(baseUrl) ? stableVersions : versionContent)
      .registry()
      .then(setRegistry)
      .catch(() => setUnavailable(true))
      .finally(() => setLoading(false));
  };

  return (
    <details
      ref={panelRef}
      onKeyDown={closeOnEscape}
      onToggle={event => {
        if (event.currentTarget.open) {
          setLocationSuffix(window.location.search + window.location.hash);

          if (candidate && candidate !== verifiedUrl) {
            void fetch(candidate, { method: 'HEAD' })
              .then(response => {
                if (response.ok) {
                  setVerifiedUrl(candidate);
                }
              })
              .catch(() => undefined);
          }

          load();
        }
      }}
      className="version-picker"
    >
      <summary aria-label={editorial ? 'Docs version (opens in a new tab)' : `ExoJS version: ${label}`}>
        {editorial ? 'Docs' : label} <Glyph name="down" size={14} />
      </summary>
      <div className="version-picker-links">
        {editorial && <span>Open docs in a new tab</span>}
        <a {...destination} href={href(stableBase)}>
          Stable{registry?.stable ? ` · ${registry.stable}` : ' (latest release)'}
          {needsIndex(stableBase) && ' · API index'}
        </a>
        <a {...destination} href={href(`${stableBase}next/`)}>
          Next (development preview){needsIndex(`${stableBase}next/`) && ' · API index'}
        </a>
        {siteBuild.channel === 'next' && siteBuild.sourceSha && (
          <a href={`https://github.com/Exoridus/ExoJS/commit/${siteBuild.sourceSha}`}>Commit {siteBuild.sourceSha.slice(0, 12)}</a>
        )}
        {registry?.versions
          .filter(entry => entry.id.startsWith('v'))
          .map(entry => (
            <a key={entry.id} {...destination} href={href(`${stableBase}${entry.id}/`)}>
              {entry.id}
              {entry.applicationBase ? '' : ' (source archive)'}
            </a>
          ))}
        {loading && <span role="status">Loading versions…</span>}
        {unavailable && <span role="status">Release catalog unavailable.</span>}
      </div>
    </details>
  );
};
