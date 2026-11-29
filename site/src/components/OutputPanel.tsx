import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { collectConsoleDiagnostics, type ConsoleDiagnostic, consoleDiagnosticSourceLabel } from '../lib/console-diagnostics';
import type { ConsoleSeverity, OutputEntry, PreviewConsole } from '../lib/preview-console';
import type { PreviewErrorEntry } from '../lib/types';
import { buildPublicUrl } from '../lib/url-builder';
import type { DiagnosticJumpEvent } from './DiagnosticsStrip';
import type { EditorDiagnostic, EditorDiagnosticSeverity } from './EditorCode';
import styles from './OutputPanel.module.scss';
import { css } from './react-utils';

export interface OutputPanelProps {
  output: PreviewConsole;
  systemErrors: readonly PreviewErrorEntry[];
  diagnostics?: readonly EditorDiagnostic[];
  onDiagnosticJump?(event: DiagnosticJumpEvent): void;
  defaultPath?: string;
  versionId?: string;
  embedded?: boolean;
  open?: boolean;
  onOpenChange?(open: boolean): void;
}

type OutputFilter = 'all' | 'error' | 'warn' | 'info' | 'log';

const emptyDiagnostics: readonly EditorDiagnostic[] = [];
const filterOf: Record<ConsoleSeverity, OutputFilter> = { error: 'error', warn: 'warn', info: 'info', log: 'log', debug: 'log' };
const diagnosticFilterOf: Record<EditorDiagnosticSeverity, OutputFilter> = { error: 'error', warning: 'warn', info: 'info', hint: 'info' };
const severityLabels: Record<ConsoleSeverity, string> = { error: 'Error', warn: 'Warning', info: 'Info', log: 'Log', debug: 'Debug' };

/** Current authoring diagnostics and chronological preview messages share one explicitly opened console. */
export const OutputPanel = ({
  output,
  systemErrors,
  diagnostics = emptyDiagnostics,
  onDiagnosticJump,
  defaultPath,
  versionId = 'current',
  embedded = false,
  open: controlledOpen,
  onOpenChange,
}: OutputPanelProps): JSX.Element => {
  const snapshot = useSyncExternalStore(output.subscribe, output.getSnapshot, output.getSnapshot);
  const [openChoice, setOpenChoice] = useState(false);
  const [filter, setFilter] = useState<OutputFilter>('all');
  const [copied, setCopied] = useState(false);
  const listId = useId();
  const listRef = useRef<HTMLDivElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const open = controlledOpen ?? openChoice;
  const currentDiagnostics = useMemo(() => collectConsoleDiagnostics(diagnostics, defaultPath), [diagnostics, defaultPath]);
  const visibleDiagnostics = currentDiagnostics.filter(
    diagnostic => filter === 'all' || filter === diagnosticFilterOf[diagnostic.severity],
  );
  const visibleEntries = snapshot.entries.filter(entry => filter === 'all' || filter === filterOf[entry.severity]);
  const visibleSystemErrors = filter === 'all' || filter === 'error' ? systemErrors : [];
  const errorCount = snapshot.counts.error + systemErrors.length + currentDiagnostics.filter(item => item.severity === 'error').length;
  const hasMessages = currentDiagnostics.length > 0 || systemErrors.length > 0 || snapshot.entries.length > 0;

  useLayoutEffect(() => {
    const list = listRef.current;

    if (list && pinnedToBottomRef.current && currentDiagnostics.length === 0 && systemErrors.length === 0) {
      list.scrollTop = list.scrollHeight;
    }
  }, [open, snapshot, currentDiagnostics.length, systemErrors.length]);

  const toggle = (): void => {
    if (controlledOpen === undefined) {
      setOpenChoice(!open);
    }

    onOpenChange?.(!open);
  };

  const copyAll = async (): Promise<void> => {
    const text = [
      ...currentDiagnostics.map(diagnostic => {
        const location = `${diagnostic.path ?? 'Source'}:${diagnostic.startLineNumber}:${diagnostic.startColumn}`;
        const sources = diagnostic.sources.map(consoleDiagnosticSourceLabel).join(', ');

        return `[${diagnostic.severity}] [${sources}] ${location} ${diagnostic.message}`;
      }),
      ...systemErrors.map(error => `[error] [Preview] ${error.summary}${error.details ? `\n${error.details}` : ''}`),
      ...snapshot.entries.map(formatEntryForCopy),
    ].join('\n');

    try {
      if (!navigator.clipboard) {
        return;
      }

      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      className={css(styles, 'root')}
      data-open={open ? 'true' : undefined}
      data-embedded={embedded ? 'true' : undefined}
      aria-label="Console"
    >
      <div className={css(styles, 'bar')}>
        {!embedded && (
          <button type="button" className={css(styles, 'toggle')} aria-expanded={open} aria-controls={listId} onClick={toggle}>
            <span>Console</span>
            {errorCount > 0 && <span className={css(styles, 'error-count')}>{errorCount} errors</span>}
            <span aria-hidden="true">{open ? '−' : '+'}</span>
          </button>
        )}
        {open && (
          <div className={css(styles, 'tools')}>
            <select
              className={css(styles, 'filter')}
              aria-label="Console severity"
              value={filter}
              onChange={event => setFilter(event.currentTarget.value as OutputFilter)}
            >
              <option value="all">All levels</option>
              <option value="error">Errors</option>
              <option value="warn">Warnings</option>
              <option value="info">Info</option>
              <option value="log">Logs</option>
            </select>
            <details
              className={css(styles, 'overflow')}
              onKeyDown={event => {
                if (event.key === 'Escape' && event.currentTarget.open) {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }
              }}
            >
              <summary aria-label="Console actions" title="Console actions">
                <span aria-hidden="true">···</span>
              </summary>
              <div className={css(styles, 'menu')}>
                <button type="button" onClick={() => void copyAll()} onBlur={() => setCopied(false)} disabled={!hasMessages}>
                  {copied ? 'Copied' : 'Copy console'}
                </button>
                <button
                  type="button"
                  aria-label="Clear runtime messages"
                  disabled={snapshot.entries.length === 0}
                  onClick={event => {
                    output.clear();
                    event.currentTarget.closest('details')?.removeAttribute('open');
                  }}
                >
                  Clear runtime messages
                </button>
              </div>
            </details>
          </div>
        )}
      </div>
      <div
        ref={listRef}
        id={listId}
        className={css(styles, 'list')}
        hidden={!open}
        tabIndex={open ? 0 : -1}
        role="region"
        aria-label="Console messages"
        onScroll={event => {
          const list = event.currentTarget;

          pinnedToBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 8;
        }}
      >
        {open && visibleDiagnostics.length > 0 && (
          <>
            <h3 className={css(styles, 'group-title')}>Current diagnostics</h3>
            <ul className={css(styles, 'entries')} aria-label="Current diagnostics">
              {visibleDiagnostics.map(diagnostic => (
                <DiagnosticRow key={diagnostic.id} diagnostic={diagnostic} onJump={onDiagnosticJump} versionId={versionId} />
              ))}
            </ul>
          </>
        )}
        {open && visibleSystemErrors.length > 0 && (
          <ul className={css(styles, 'entries')} aria-label="Preview failures">
            {visibleSystemErrors.map(error => (
              <SystemErrorRow key={`${error.summary}::${error.details ?? ''}`} error={error} />
            ))}
          </ul>
        )}
        {open && visibleEntries.length > 0 && (
          <>
            <h3 className={css(styles, 'group-title')}>Runtime</h3>
            <ol className={css(styles, 'entries')} aria-label="Runtime messages">
              {snapshot.evicted > 0 && (
                <li className={css(styles, 'notice')}>{snapshot.evicted} older messages were removed to keep the list short.</li>
              )}
              {visibleEntries.map(entry => (
                <EntryRow key={entry.id} entry={entry} versionId={versionId} />
              ))}
            </ol>
          </>
        )}
        {open && visibleDiagnostics.length === 0 && visibleSystemErrors.length === 0 && visibleEntries.length === 0 && (
          <p className={css(styles, 'notice')}>
            {hasMessages ? 'No messages match this severity.' : 'No diagnostics or runtime messages.'}
          </p>
        )}
      </div>
    </section>
  );
};

const DiagnosticRow = ({
  diagnostic,
  onJump,
  versionId,
}: {
  diagnostic: ConsoleDiagnostic;
  onJump?: (event: DiagnosticJumpEvent) => void;
  versionId: string;
}): JSX.Element => {
  const location = `${diagnostic.path ?? 'Source'}:${diagnostic.startLineNumber}:${diagnostic.startColumn}`;

  return (
    <li className={css(styles, 'diagnostic')} data-kind="diagnostic" data-severity={diagnostic.severity}>
      <button
        type="button"
        className={css(styles, 'diagnostic-link')}
        title={`Go to ${location}`}
        disabled={!onJump}
        onClick={() => onJump?.({ path: diagnostic.path, lineNumber: diagnostic.startLineNumber, column: diagnostic.startColumn })}
      >
        <span className={css(styles, 'source')}>
          <span className={css(styles, 'level')}>{diagnostic.severity}</span>
          {diagnostic.sources.map(consoleDiagnosticSourceLabel).join(' · ')}
          {diagnostic.code && <code>{diagnostic.code}</code>}
        </span>
        <span className={css(styles, 'text')} data-message>
          {diagnostic.message}
        </span>
        <span className={css(styles, 'location')}>{location}</span>
      </button>
      {versionId === 'current' && diagnostic.source === 'authoring' && /(?:app|application)\.start/.test(diagnostic.message) && (
        <a className={css(styles, 'help')} href={apiUrl('application')} target="_blank" rel="noopener noreferrer">
          Application lifecycle API
        </a>
      )}
    </li>
  );
};

const EntryRow = ({ entry, versionId }: { entry: OutputEntry; versionId: string }): JSX.Element => {
  const assetFailure = /\bAsset(Network|Decode|Cache)Error\b/.exec(`${entry.text} ${entry.details ?? ''}`)?.[1].toLowerCase();
  const runtimeSource = entry.kind === 'exception' ? 'Runtime exception' : 'Runtime';

  return (
    <li className={css(styles, 'entry')} data-severity={entry.severity} data-kind={entry.kind}>
      <span className={css(styles, 'time')}>{formatTime(entry.time)}</span>
      <div className={css(styles, 'body')}>
        <span className={css(styles, 'source')}>
          <span className={css(styles, 'level')}>{severityLabels[entry.severity]}</span>
          {assetFailure ? 'Asset acquisition' : runtimeSource}
        </span>
        <span className={css(styles, 'text')} data-message>
          {entry.text}
        </span>
        {entry.count > 1 && (
          <span className={css(styles, 'repeat')} title={`Repeated ${entry.count} times`}>
            x{entry.count}
          </span>
        )}
        {entry.details && (
          <details className={css(styles, 'details')}>
            <summary>Details</summary>
            <pre>{entry.details}</pre>
          </details>
        )}
        {versionId === 'current' && assetFailure && (
          <a className={css(styles, 'help')} href={apiUrl(`asset-${assetFailure}-error`)} target="_blank" rel="noopener noreferrer">
            Asset {assetFailure} error API
          </a>
        )}
      </div>
    </li>
  );
};

const SystemErrorRow = ({ error }: { error: PreviewErrorEntry }): JSX.Element => (
  <li className={css(styles, 'entry')} data-severity="error" data-kind="system">
    <span className={css(styles, 'time')} aria-hidden="true">
      —
    </span>
    <div className={css(styles, 'body')}>
      <span className={css(styles, 'source')}>
        <span className={css(styles, 'level')}>Error</span>Preview
      </span>
      <span className={css(styles, 'text')} data-message>
        {error.summary}
      </span>
      {error.details && error.details !== error.summary && (
        <details className={css(styles, 'details')}>
          <summary>Details</summary>
          <pre>{error.details}</pre>
        </details>
      )}
    </div>
  </li>
);

const apiUrl = (path: string): string =>
  buildPublicUrl(`${typeof document !== 'undefined' && document.documentElement.lang === 'de' ? 'de' : 'en'}/api/${path}/`);

const formatTime = (milliseconds: number): string => `${(milliseconds / 1000).toFixed(2)}s`;

const formatEntryForCopy = (entry: OutputEntry): string => {
  const label = entry.kind === 'exception' ? 'uncaught' : entry.severity;
  const repeat = entry.count > 1 ? ` (x${entry.count})` : '';

  return `[${formatTime(entry.time)}] [${label}] ${entry.text}${repeat}${entry.details ? `\n${entry.details}` : ''}`;
};
