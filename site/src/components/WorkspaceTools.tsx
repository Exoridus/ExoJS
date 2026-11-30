import { useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';

import { localAssetReference } from '../lib/asset-intelligence';
import { collectConsoleDiagnostics } from '../lib/console-diagnostics';
import type { PreviewConsole } from '../lib/preview-console';
import type { PlaygroundProject } from '../lib/project-types';
import type { PreviewErrorEntry } from '../lib/types';
import { buildPublicUrl } from '../lib/url-builder';
import type { DiagnosticJumpEvent } from './DiagnosticsStrip';
import type { EditorDiagnostic } from './EditorCode';
import { OutputPanel } from './OutputPanel';
import { css } from './react-utils';
import { UsedAssets } from './UsedAssets';
import styles from './WorkspaceTools.module.scss';

type ToolTab = 'Console' | 'Assets';

interface WorkspaceToolsProps {
  diagnostics: readonly EditorDiagnostic[];
  onDiagnosticJump(event: DiagnosticJumpEvent): void;
  output: PreviewConsole;
  systemErrors: readonly PreviewErrorEntry[];
  assetSources: readonly string[] | null;
  project?: PlaygroundProject | null;
  versionId?: string;
  compact?: boolean;
  open?: boolean;
  onOpenChange?(open: boolean): void;
}

const LocalAsset = ({ path, blob, sourcePath }: { path: string; blob: Blob; sourcePath: string }): JSX.Element => {
  const [url, setUrl] = useState('');
  const [metadata, setMetadata] = useState('');
  useEffect(() => {
    const source = URL.createObjectURL(blob);
    // eslint-disable-next-line react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect -- Render the browser-owned Blob URL acquired and released by this effect.
    setUrl(source);

    return () => URL.revokeObjectURL(source);
  }, [blob]);
  const image = /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(path);
  const audio = /\.(wav|ogg|mp3|m4a|flac)$/i.test(path);
  const video = /\.(mp4|webm)$/i.test(path);

  return (
    <article className={css(styles, 'asset')}>
      <strong>{path}</strong>
      <span>
        {(blob.size / 1024).toFixed(1)} KB{metadata ? ` · ${metadata}` : ''}
      </span>
      {url && image && (
        <img
          src={url}
          alt={path}
          loading="lazy"
          onLoad={event => setMetadata(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)}
        />
      )}
      {url && audio && (
        <audio
          src={url}
          controls
          preload="metadata"
          onLoadedMetadata={event => setMetadata(`${event.currentTarget.duration.toFixed(1)} s`)}
        />
      )}
      {url && video && (
        <video
          src={url}
          controls
          playsInline
          preload="metadata"
          onLoadedMetadata={event =>
            setMetadata(
              `${event.currentTarget.videoWidth} × ${event.currentTarget.videoHeight} · ${event.currentTarget.duration.toFixed(1)} s`,
            )
          }
        />
      )}
      <code>{`new URL(${JSON.stringify(localAssetReference(path, sourcePath))}, import.meta.url)`}</code>
    </article>
  );
};

export const WorkspaceTools = ({
  diagnostics,
  onDiagnosticJump,
  output,
  systemErrors,
  assetSources,
  project,
  versionId = 'current',
  compact = false,
  open: controlledOpen,
  onOpenChange,
}: WorkspaceToolsProps): JSX.Element => {
  const snapshot = useSyncExternalStore(output.subscribe, output.getSnapshot, output.getSnapshot);
  const [activeChoice, setActiveChoice] = useState<ToolTab>('Console');
  const [openChoice, setOpenChoice] = useState(false);
  const open = controlledOpen ?? openChoice;
  const id = useId();
  const localAssets = Object.entries(project?.files ?? {}).filter(
    (entry): entry is [string, { kind: 'asset'; blob: Blob }] => entry[1].kind === 'asset',
  );
  const currentDiagnostics = useMemo(() => collectConsoleDiagnostics(diagnostics, project?.activeFile), [diagnostics, project?.activeFile]);
  const errors = snapshot.counts.error + systemErrors.length + currentDiagnostics.filter(item => item.severity === 'error').length;
  const warnings = snapshot.counts.warn + currentDiagnostics.filter(item => item.severity === 'warning').length;
  const assetCount = localAssets.length + (assetSources?.length ?? 0);
  // Keep a chosen asset tab available when its last runtime asset is released.
  const tabs: readonly ToolTab[] = assetCount > 0 || activeChoice === 'Assets' ? ['Console', 'Assets'] : ['Console'];
  const locale = typeof document !== 'undefined' && document.documentElement.lang === 'de' ? 'de' : 'en';

  const requestOpen = (next: boolean): void => {
    if (controlledOpen === undefined) {
      setOpenChoice(next);
    }

    onOpenChange?.(next);
  };

  const counts = (
    <>
      {errors > 0 && (
        <span className={css(styles, 'count')} data-error="true" aria-label={`${errors} ${errors === 1 ? 'error' : 'errors'}`}>
          {errors}
        </span>
      )}
      {warnings > 0 && (
        <span className={css(styles, 'count')} data-warning="true" aria-label={`${warnings} ${warnings === 1 ? 'warning' : 'warnings'}`}>
          {warnings}
        </span>
      )}
    </>
  );

  return (
    <section
      className={css(styles, 'root')}
      aria-label="Developer tools"
      data-open={open ? 'true' : undefined}
      data-compact={compact ? 'true' : undefined}
    >
      <div className={css(styles, 'bar')}>
        {open && (
          <div
            key="tabs"
            role="tablist"
            aria-label="Developer tools"
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
                return;
              }

              event.preventDefault();
              const direction = event.key === 'ArrowRight' ? 1 : tabs.length - 1;
              let next = (tabs.indexOf(activeChoice) + direction) % tabs.length;

              if (event.key === 'Home') {
                next = 0;
              } else if (event.key === 'End') {
                next = tabs.length - 1;
              }

              setActiveChoice(tabs[next]);
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
            }}
          >
            {tabs.map(tab => (
              <button
                key={tab}
                type="button"
                id={`${id}-${tab}`}
                role="tab"
                aria-controls={`${id}-${tab}-panel`}
                aria-selected={activeChoice === tab}
                tabIndex={activeChoice === tab ? 0 : -1}
                onClick={() => setActiveChoice(tab)}
              >
                {tab}
                {tab === 'Console' ? counts : assetCount > 0 && <span className={css(styles, 'count')}>{assetCount}</span>}
              </button>
            ))}
          </div>
        )}
        <button
          key="toggle"
          type="button"
          className={css(styles, open ? 'collapse' : 'expand')}
          aria-label={open ? 'Collapse developer tools' : undefined}
          aria-expanded={open}
          aria-controls={`${id}-panels`}
          onClick={() => requestOpen(!open)}
        >
          {!open && (
            <>
              <span>Console</span>
              {counts}
            </>
          )}
          <svg className={css(styles, 'chevron')} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d={open ? 'M4 6 8 10 12 6' : 'M4 10 8 6 12 10'} fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
      </div>
      <div id={`${id}-panels`} hidden={!open} className={css(styles, 'panels')}>
        <div
          id={`${id}-Console-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-Console`}
          hidden={activeChoice !== 'Console'}
          className={css(styles, 'panel')}
        >
          <OutputPanel
            output={output}
            systemErrors={systemErrors}
            diagnostics={diagnostics}
            onDiagnosticJump={onDiagnosticJump}
            defaultPath={project?.activeFile}
            versionId={versionId}
            embedded
            open={open && activeChoice === 'Console'}
          />
        </div>
        {tabs.includes('Assets') && (
          <div
            id={`${id}-Assets-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-Assets`}
            hidden={activeChoice !== 'Assets'}
            className={css(styles, 'panel')}
          >
            {open && activeChoice === 'Assets' && (
              <div className={css(styles, 'asset-panel')}>
                <p className={css(styles, 'asset-note')}>
                  Import local media in Files. Reference it with a static import or <code>new URL(..., import.meta.url)</code>.
                </p>
                {localAssets.length > 0 && (
                  <div className={css(styles, 'assets')}>
                    {localAssets.map(([path, file]) => (
                      <LocalAsset
                        key={path}
                        path={path}
                        blob={file.blob}
                        sourcePath={project?.activeFile ?? project?.entryPath ?? 'src/main.ts'}
                      />
                    ))}
                  </div>
                )}
                <UsedAssets sources={assetSources} />
                {assetCount === 0 && <p className={css(styles, 'empty')}>This project has no local assets or active asset references.</p>}
                <a href={buildPublicUrl(`${locale}/tools/asset-browser/`)} target="_blank" rel="noopener noreferrer">
                  Browse the demo asset catalog
                </a>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
