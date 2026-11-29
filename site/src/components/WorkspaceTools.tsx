import { useEffect, useId, useState, useSyncExternalStore } from 'react';

import { localAssetReference } from '../lib/asset-intelligence';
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

type ToolTab = 'Problems' | 'Console' | 'Assets';
const TABS: ToolTab[] = ['Problems', 'Console', 'Assets'];

interface WorkspaceToolsProps {
  diagnostics: readonly EditorDiagnostic[];
  onDiagnosticJump(event: DiagnosticJumpEvent): void;
  output: PreviewConsole;
  systemErrors: readonly PreviewErrorEntry[];
  assetSources: readonly string[] | null;
  project?: PlaygroundProject | null;
  versionId?: string;
  onRun?(): void;
}

const diagnosticLabel = (diagnostic: EditorDiagnostic): string => {
  if (diagnostic.source === 'authoring') {
    return 'ExoJS authoring';
  }

  if (diagnostic.source === 'module') {
    return 'Module resolution';
  }

  if (diagnostic.source === 'compile') {
    return 'Compilation';
  }

  return 'TypeScript';
};

const assetFailure = (text: string): string | null => /\bAsset(Network|Decode|Cache)Error\b/.exec(text)?.[1].toLowerCase() ?? null;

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
  onRun,
}: WorkspaceToolsProps): JSX.Element => {
  const snapshot = useSyncExternalStore(output.subscribe, output.getSnapshot, output.getSnapshot);
  const [activeChoice, setActiveChoice] = useState<ToolTab>('Problems');
  const [openChoice, setOpenChoice] = useState(false);
  const [dismissedGeneration, setDismissedGeneration] = useState(-1);
  const needsAttention = (snapshot.exceptions > 0 || systemErrors.length > 0) && dismissedGeneration !== snapshot.generation;
  const active = needsAttention ? 'Console' : activeChoice;
  const open = needsAttention || openChoice;
  const id = useId();
  const localAssets = Object.entries(project?.files ?? {}).filter(
    (entry): entry is [string, { kind: 'asset'; blob: Blob }] => entry[1].kind === 'asset',
  );
  const errors = diagnostics.filter(diagnostic => diagnostic.severity === 'error').length;
  const consoleErrors = snapshot.counts.error + systemErrors.length;
  const counts: Record<ToolTab, number> = {
    Problems: diagnostics.length,
    Console: snapshot.entries.length + systemErrors.length,
    Assets: localAssets.length + (assetSources?.length ?? 0),
  };
  const errorCounts: Record<ToolTab, number> = { Problems: errors, Console: consoleErrors, Assets: 0 };
  const locale = typeof document !== 'undefined' && document.documentElement.lang === 'de' ? 'de' : 'en';

  return (
    <section className={css(styles, 'root')} aria-label="Developer tools">
      <div className={css(styles, 'bar')}>
        <div
          role="tablist"
          aria-label="Developer tools"
          onKeyDown={event => {
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              let next = (TABS.indexOf(active) + (event.key === 'ArrowRight' ? 1 : 2)) % 3;

              if (event.key === 'Home') {
                next = 0;
              }

              if (event.key === 'End') {
                next = 2;
              }

              setDismissedGeneration(snapshot.generation);
              setActiveChoice(TABS[next]);
              setOpenChoice(true);
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
            }
          }}
        >
          {TABS.map(tab => (
            <button
              key={tab}
              type="button"
              id={`${id}-${tab}`}
              role="tab"
              aria-controls={`${id}-panel`}
              aria-selected={active === tab}
              tabIndex={active === tab ? 0 : -1}
              onClick={() => {
                setDismissedGeneration(snapshot.generation);
                setActiveChoice(tab);
                setOpenChoice(true);
              }}
            >
              {tab}
              {tab === 'Console' && (consoleErrors > 0 || snapshot.counts.warn > 0) ? (
                <>
                  {consoleErrors > 0 && (
                    <span
                      data-error="true"
                      aria-label={`${consoleErrors} ${consoleErrors === 1 ? 'error' : 'errors'}`}
                      title={`${consoleErrors} ${consoleErrors === 1 ? 'error' : 'errors'}`}
                    >
                      {consoleErrors}
                    </span>
                  )}
                  {snapshot.counts.warn > 0 && (
                    <span
                      data-warning="true"
                      aria-label={`${snapshot.counts.warn} ${snapshot.counts.warn === 1 ? 'warning' : 'warnings'}`}
                      title={`${snapshot.counts.warn} ${snapshot.counts.warn === 1 ? 'warning' : 'warnings'}`}
                    >
                      {snapshot.counts.warn}
                    </span>
                  )}
                </>
              ) : (
                counts[tab] > 0 && <span data-error={errorCounts[tab] > 0 ? 'true' : undefined}>{counts[tab]}</span>
              )}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={css(styles, 'collapse')}
          aria-expanded={open}
          aria-controls={`${id}-panel`}
          onClick={() => {
            setOpenChoice(!open);
            setActiveChoice(active);

            if (open) {
              setDismissedGeneration(snapshot.generation);
            }
          }}
        >
          {open ? 'Collapse' : 'Expand'}
        </button>
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${active}`} hidden={!open} className={css(styles, 'panel')}>
        {open && active === 'Problems' && (
          <>
            {!diagnostics.length && (
              <p className={css(styles, 'empty')}>
                No authoring problems reported. Run your project to check compilation and preview execution.
              </p>
            )}
            <ul className={css(styles, 'problems')}>
              {diagnostics.map(diagnostic => (
                <li
                  key={`${diagnostic.path ?? ''}:${diagnostic.startLineNumber}:${diagnostic.startColumn}:${diagnostic.code ?? ''}:${diagnostic.message}`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      onDiagnosticJump({ path: diagnostic.path, lineNumber: diagnostic.startLineNumber, column: diagnostic.startColumn })
                    }
                  >
                    <span className={css(styles, 'severity')} data-severity={diagnostic.severity}>
                      {diagnostic.severity}
                    </span>
                    <span>
                      <strong>{diagnosticLabel(diagnostic)}: </strong>
                      {diagnostic.message}
                      <small>
                        {diagnostic.path ?? project?.activeFile ?? 'Source'}:{diagnostic.startLineNumber}:{diagnostic.startColumn}
                        {diagnostic.code ? ` · ${diagnostic.code}` : ''}
                      </small>
                    </span>
                  </button>
                  {versionId === 'current' &&
                    diagnostic.source === 'authoring' &&
                    /(?:app|application)\.start/.test(diagnostic.message) && (
                      <a href={buildPublicUrl(`${locale}/api/application/`)} target="_blank" rel="noopener noreferrer">
                        Application lifecycle API
                      </a>
                    )}
                </li>
              ))}
            </ul>
          </>
        )}
        {active === 'Console' && (
          <>
            {open && onRun && (
              <div className={css(styles, 'console-controls')}>
                <button type="button" onClick={onRun}>
                  Run again
                </button>
              </div>
            )}
            <OutputPanel output={output} systemErrors={systemErrors} embedded open={open} />
            {open && !snapshot.entries.length && !systemErrors.length && (
              <p className={css(styles, 'empty')}>Console output from the current preview will appear here.</p>
            )}
            {open &&
              versionId === 'current' &&
              [
                ...new Set(
                  snapshot.entries
                    .map(entry => assetFailure(`${entry.text} ${entry.details ?? ''}`))
                    .filter((kind): kind is string => Boolean(kind)),
                ),
              ].map(kind => (
                <p key={kind}>
                  <a href={buildPublicUrl(`${locale}/api/asset-${kind}-error/`)} target="_blank" rel="noopener noreferrer">
                    Asset {kind} error API
                  </a>
                </p>
              ))}
          </>
        )}
        {open && active === 'Assets' && (
          <>
            <p className={css(styles, 'asset-note')}>
              Import local media in Files. Reference it with a static import or <code>new URL(..., import.meta.url)</code>. Media plays only
              when you start it.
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
            {!localAssets.length && !assetSources?.length && (
              <p className={css(styles, 'empty')}>This project has no local assets or active asset references.</p>
            )}
            <a
              href={buildPublicUrl(
                `${typeof document !== 'undefined' && document.documentElement.lang === 'de' ? 'de' : 'en'}/tools/asset-browser/`,
              )}
              target="_blank"
              rel="noopener noreferrer"
            >
              Browse the demo asset catalog
            </a>
          </>
        )}
      </div>
    </section>
  );
};
