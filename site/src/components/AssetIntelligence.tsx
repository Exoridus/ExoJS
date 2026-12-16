import type * as Monaco from 'monaco-editor';
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  assetMediaKind,
  assetReferenceInsertion,
  type AssetSuggestion,
  installAssetIntelligence,
  loadAssetSuggestions,
  localAssetSuggestions,
  suggestedAssetType,
} from '../lib/asset-intelligence';
import type { PlaygroundProject } from '../lib/project-types';
import { buildPublicUrl } from '../lib/url-builder';
import styles from './AssetIntelligence.module.scss';
import { css } from './react-utils';

const SelectedAsset = ({ asset }: { asset: AssetSuggestion }): JSX.Element => {
  const [url, setUrl] = useState(asset.source ?? '');
  const [metadata, setMetadata] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!asset.blob) {
      return;
    }

    const objectUrl = URL.createObjectURL(asset.blob);
    // eslint-disable-next-line react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect -- A Blob URL is an external resource acquired and released with this preview.
    setUrl(objectUrl);

    return () => URL.revokeObjectURL(objectUrl);
  }, [asset.blob]);
  const kind = assetMediaKind(asset.path);
  const imageUrl = kind === 'video' ? undefined : (asset.preview ?? (kind === 'image' ? url : undefined));
  const facts = asset.properties ?? metadata;

  return (
    <div className={css(styles, 'preview')} aria-live="polite">
      <strong>{asset.title ?? asset.key}</strong>
      <small>
        {asset.format ?? asset.type} · {(asset.bytes / 1024).toFixed(1)} KB
        {facts && ` · ${facts}`}
      </small>
      {failed ? (
        <p>Preview unavailable. The asset reference can still be inspected in the Asset Browser.</p>
      ) : (
        <>
          {imageUrl && (
            <img
              src={imageUrl}
              alt={asset.title ?? asset.key}
              onLoad={event => setMetadata(`${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`)}
              onError={() => setFailed(true)}
            />
          )}
          {url && kind === 'audio' && (
            <audio
              src={url}
              controls
              preload="metadata"
              aria-label={`Play ${asset.key}`}
              onLoadedMetadata={event => setMetadata(`${event.currentTarget.duration.toFixed(1)} s`)}
              onError={() => setFailed(true)}
            />
          )}
          {url && kind === 'video' && (
            <video
              src={url}
              controls
              poster={asset.preview}
              playsInline
              preload="metadata"
              aria-label={`Play ${asset.key}`}
              onLoadedMetadata={event =>
                setMetadata(
                  `${event.currentTarget.videoWidth} × ${event.currentTarget.videoHeight} · ${event.currentTarget.duration.toFixed(1)} s`,
                )
              }
              onError={() => setFailed(true)}
            />
          )}
        </>
      )}
      {asset.description && <p>{asset.description}</p>}
      {asset.credit && <small>{asset.credit}</small>}
      <code>{asset.path}</code>
      {!asset.local && (
        <a
          href={buildPublicUrl(`${document.documentElement.lang === 'de' ? 'de' : 'en'}/tools/asset-browser/`, {
            asset: `${asset.category}.${asset.key}`,
          })}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open in Asset Browser
        </a>
      )}
    </div>
  );
};

export const AssetIntelligence = ({
  api,
  editor,
  project,
  open: controlledOpen,
  onOpenChange,
  anchor,
}: {
  api: typeof Monaco;
  editor: Monaco.editor.IStandaloneCodeEditor | null;
  project: PlaygroundProject;
  open?: boolean;
  onOpenChange?(open: boolean): void;
  anchor?: RefObject<HTMLElement | null>;
}): JSX.Element => {
  const [catalog, setCatalog] = useState<readonly AssetSuggestion[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = useCallback(
    (next: boolean): void => {
      setInternalOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [selected, setSelected] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const pickerRef = useRef<HTMLElement | null>(null);
  const projectRef = useRef(project);
  const catalogRef = useRef(catalog);
  const id = useId();
  useEffect(() => {
    if (!open) {
      return;
    }

    const position = editor?.getPosition();
    const model = editor?.getModel();
    // Both the standalone trigger and the editor menu open this same picker.
    /* eslint-disable react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect */
    setKind(
      position && model ? (suggestedAssetType(model.getLineContent(position.lineNumber).slice(0, position.column - 1)) ?? 'all') : 'all',
    );
    setSelected(0);
    /* eslint-enable react-hooks/set-state-in-effect, @eslint-react/set-state-in-effect */
  }, [editor, open]);
  useEffect(() => {
    projectRef.current = project;
    catalogRef.current = catalog;
  }, [project, catalog]);
  useEffect(() => {
    let disposed = false;
    void loadAssetSuggestions()
      .then(entries => {
        if (!disposed) {
          setCatalog(entries);
        }
      })
      .catch(failure => {
        if (!disposed) {
          setError(String(failure));
        }
      });

    return () => {
      disposed = true;
    };
  }, []);
  useEffect(() => {
    if (!editor) {
      return;
    }

    const registration = installAssetIntelligence(
      api,
      editor,
      () => projectRef.current,
      () => catalogRef.current,
    );

    return () => registration.dispose();
  }, [api, editor]);
  useEffect(() => {
    const picker = pickerRef.current;
    const button = anchor?.current ?? buttonRef.current;

    if (!open || !picker || !button) {
      return;
    }

    const position = (): void => {
      const anchor = button.getBoundingClientRect();
      const width = Math.min(560, window.innerWidth - 32);
      picker.style.left = `${Math.max(16, Math.min(anchor.right - width, window.innerWidth - width - 16))}px`;
      picker.style.top = `${Math.max(16, Math.min(anchor.bottom + 8, window.innerHeight - Math.min(picker.scrollHeight, window.innerHeight - 32) - 16))}px`;
    };

    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !picker.contains(event.target) && !button.contains(event.target)) {
        setOpen(false);
      }
    };

    const observer = new ResizeObserver(position);
    observer.observe(picker);
    position();
    searchRef.current?.focus();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', outside);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', outside);
    };
  }, [anchor, open, setOpen]);
  const entries = [...localAssetSuggestions(project), ...catalog].filter(
    asset =>
      (kind === 'all' || assetMediaKind(asset.path) === kind) &&
      `${asset.title ?? asset.key} ${asset.key} ${asset.path} ${asset.category}`.toLowerCase().includes(query.toLowerCase()),
  );
  const visible = entries.slice(0, 60);
  const active = visible[Math.min(selected, visible.length - 1)];
  useEffect(() => {
    if (open) {
      document.getElementById(`${id}-asset-${Math.min(selected, visible.length - 1)}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [id, open, selected, visible.length]);

  const close = (): void => {
    setOpen(false);
    (anchor?.current ?? buttonRef.current)?.focus();
  };

  const insert = (): void => {
    const model = editor?.getModel();
    const selection = editor?.getSelection();

    if (!active || !editor || !model || !selection || editor.getOption(api.editor.EditorOption.readOnly)) {
      return;
    }

    const source = model.getValue();
    const path = model.uri.path.split('/').slice(4).join('/') || project.activeFile;
    let edit: ReturnType<typeof assetReferenceInsertion>;

    try {
      edit = assetReferenceInsertion(
        source,
        model.getOffsetAt(selection.getStartPosition()),
        model.getOffsetAt(selection.getEndPosition()),
        path,
        active,
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));

      return;
    }

    const from = model.getPositionAt(edit.start);
    const to = model.getPositionAt(edit.end);
    const range = new api.Range(from.lineNumber, from.column, to.lineNumber, to.column);

    editor.pushUndoStop();
    editor.executeEdits('asset-picker', [{ range, text: edit.text, forceMoveMarkers: true }]);

    if (edit.importText) {
      editor.executeEdits('asset-picker', [{ range: new api.Range(1, 1, 1, 1), text: edit.importText, forceMoveMarkers: true }]);
    }

    editor.pushUndoStop();
    setOpen(false);
    editor.focus();
  };

  return (
    <div className={css(styles, 'root')}>
      {controlledOpen === undefined && (
        <button
          ref={buttonRef}
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-picker`}
          onClick={() => {
            if (open) {
              close();

              return;
            }

            setOpen(true);
          }}
        >
          Insert asset
        </button>
      )}
      {open &&
        createPortal(
          <section
            ref={pickerRef}
            id={`${id}-picker`}
            className={css(styles, 'picker')}
            role="dialog"
            aria-label="Asset suggestions"
            onKeyDown={event => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                close();
              }

              if (event.target === searchRef.current && ['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
                event.preventDefault();

                if (event.key === 'Enter') {
                  insert();
                } else {
                  setSelected(index => Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1))));
                }
              }
            }}
          >
            <div className={css(styles, 'header')}>
              <strong>Choose an asset</strong>
              <button type="button" onClick={close}>
                Close
              </button>
            </div>
            <label className={css(styles, 'search')}>
              Find asset
              <input
                ref={searchRef}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded="true"
                aria-controls={`${id}-list`}
                aria-activedescendant={active ? `${id}-asset-${Math.min(selected, visible.length - 1)}` : undefined}
                value={query}
                onChange={event => {
                  setQuery(event.target.value);
                  setSelected(0);
                }}
                placeholder="Ship, sound, background..."
              />
            </label>
            <label className={css(styles, 'filter')}>
              Type
              <select
                value={kind}
                onChange={event => {
                  setKind(event.target.value);
                  setSelected(0);
                }}
              >
                <option value="all">All assets</option>
                <option value="image">Images and sprites</option>
                <option value="audio">Audio</option>
                <option value="video">Video</option>
                <option value="file">Other files</option>
              </select>
            </label>
            {error && <p role="status">{error}</p>}
            <div className={css(styles, 'results')}>
              <ul id={`${id}-list`} role="listbox" aria-label="Matching assets">
                {visible.map((entry, index) => (
                  <li
                    key={`${entry.local ? 'local' : 'catalog'}:${entry.key}`}
                    id={`${id}-asset-${index}`}
                    role="option"
                    aria-selected={active === entry}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => setSelected(index)}
                  >
                    {entry.key}
                    <small>{entry.local ? 'Local file' : entry.type}</small>
                  </li>
                ))}
              </ul>
              {active ? (
                <SelectedAsset key={`${active.local ? 'local' : 'catalog'}:${active.key}`} asset={active} />
              ) : (
                <p>No matching assets.</p>
              )}
            </div>
            <div className={css(styles, 'footer')}>
              <small>{entries.length > 60 ? 'First 60 matches. Narrow the search.' : `${entries.length} matching assets`}</small>
              <button type="button" disabled={!active || !editor} onClick={insert}>
                Insert reference
              </button>
            </div>
          </section>,
          document.body,
        )}
    </div>
  );
};
