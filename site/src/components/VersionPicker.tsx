import { useRef, useState } from 'react';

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
  const [locationSuffix, setLocationSuffix] = useState('');
  const route = currentPath.startsWith(baseUrl) ? currentPath.slice(baseUrl.length) : '';
  const stableBase = previewNumber(baseUrl) ? STABLE_SITE : '/ExoJS/';
  const href = (base: string): string => base + route + locationSuffix;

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
          load();
        }
      }}
      className="version-picker"
    >
      <summary aria-label={`ExoJS version: ${label}`}>
        {label} <Glyph name="down" size={14} />
      </summary>
      <div className="version-picker-links">
        <a href={href(stableBase)}>Stable{registry?.stable ? ` · ${registry.stable}` : ' (latest release)'}</a>
        <a href={href(`${stableBase}next/`)}>Next (development preview)</a>
        {registry?.versions
          .filter(entry => entry.id.startsWith('v'))
          .map(entry => (
            <a key={entry.id} href={href(`${stableBase}${entry.id}/`)}>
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
