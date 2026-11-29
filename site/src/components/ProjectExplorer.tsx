import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  addProjectFolder,
  deleteProjectFile,
  deleteProjectFolder,
  putProjectFile,
  renameProjectFile,
  renameProjectFolder,
  validateProject,
} from '../lib/project-files';
import { type PlaygroundProject, PROJECT_LIMITS, type ProjectFile } from '../lib/project-types';
import styles from './ProjectExplorer.module.scss';
import { css } from './react-utils';

interface ExplorerProps {
  project: PlaygroundProject;
  onChange(project: PlaygroundProject): void;
  onSelect(path: string): void;
  readOnly?: boolean;
}

interface ExplorerMenu {
  path: string;
  kind: 'create' | 'node';
  x: number;
  y: number;
}

interface DeletedFiles {
  path: string;
  files: PlaygroundProject['files'];
  folders: string[];
  openFiles: string[];
  viewStates: PlaygroundProject['viewStates'];
}

const restoreDeletedFiles = (current: PlaygroundProject, deleted: DeletedFiles): PlaygroundProject => {
  if (Object.keys(deleted.files).some(path => Object.hasOwn(current.files, path))) {
    throw new Error('A file now uses the deleted path. Rename it before undoing this deletion.');
  }

  const next = {
    ...current,
    files: { ...current.files, ...deleted.files },
    folders: [...new Set([...current.folders, ...deleted.folders])],
    openFiles: [...new Set([...current.openFiles, ...deleted.openFiles])],
    viewStates: { ...current.viewStates, ...deleted.viewStates },
  };
  validateProject(next);

  return next;
};

const FileGlyph = ({ path, folder = false, expanded = false }: { path: string; folder?: boolean; expanded?: boolean }): JSX.Element => (
  <svg
    className={css(styles, 'file-icon')}
    data-kind={folder ? 'folder' : 'file'}
    data-code={(!folder && /\.[jt]sx?$/.test(path)) || undefined}
    viewBox="0 0 20 20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    aria-hidden="true"
  >
    {folder && <path d={expanded ? 'M2.5 7V4.5h5l2 2h8v2M2 8.5h16l-2 8H4z' : 'M2.5 4.5h5l2 2h8v10h-15z'} />}
    {!folder && (
      <>
        <path d="M5 2.5h6l4 4v11H5zM11 2.5v4h4" />
        <path d={/\.[jt]sx?$/.test(path) ? 'm8 10-1.5 1.5L8 13m4-3 1.5 1.5L12 13' : 'M7 10h6M7 13h5'} />
      </>
    )}
  </svg>
);

export const ProjectExplorer = ({ project, onChange, onSelect, readOnly = false }: ExplorerProps): JSX.Element => {
  const [selection, setSelection] = useState(project.activeFile);
  const [action, setAction] = useState<'file' | 'folder' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(() => new Set<string>());
  const [menu, setMenu] = useState<ExplorerMenu | null>(null);
  const [deleted, setDeleted] = useState<DeletedFiles | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLElement | null>(null);
  const projectRef = useRef(project);
  const id = useId();
  useEffect(() => {
    projectRef.current = project;
  }, [project]);
  useEffect(() => {
    // Selection follows tabs and diagnostics that open a file outside the tree.
    /* eslint-disable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect */
    setSelection(project.activeFile);
    setCollapsed(current => new Set([...current].filter(folder => !project.activeFile.startsWith(`${folder}/`))));
    /* eslint-enable @eslint-react/set-state-in-effect, react-hooks/set-state-in-effect */
  }, [project.activeFile]);
  const paths = Object.keys(project.files).sort();
  const folders = new Set(project.folders);

  for (const path of paths) {
    const segments = path.split('/');

    for (let index = 1; index < segments.length; index++) {
      folders.add(segments.slice(0, index).join('/'));
    }
  }

  const selectedPath = folders.has(selection) || project.files[selection] ? selection : project.activeFile;

  const revealSelection = (path: string): void => {
    setSelection(path);
    setCollapsed(current => new Set([...current].filter(folder => !path.startsWith(`${folder}/`))));
    requestAnimationFrame(() => {
      const rows = treeRef.current?.querySelectorAll<HTMLButtonElement>('[data-tree-path]') ?? [];
      Array.from(rows)
        .find(row => row.dataset.treePath === path)
        ?.focus();
    });
  };

  const apply = (operation: () => PlaygroundProject): void => {
    try {
      const next = operation();
      projectRef.current = next;
      onChange(next);
      setError(null);
      setAction(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const begin = (next: 'file' | 'folder' | 'rename', path = selectedPath): void => {
    setSelection(path);
    setAction(next);
    const parent = folders.has(path) ? path : path.slice(0, Math.max(0, path.lastIndexOf('/')));
    const initialPath = parent ? `${parent}/` : '';
    setName(next === 'rename' ? path : initialPath);
    setError(null);
    setMenu(null);
  };

  useEffect(() => {
    if (action) {
      nameRef.current?.focus();
      nameRef.current?.setSelectionRange(nameRef.current.value.lastIndexOf('/') + 1, nameRef.current.value.length);
    }
  }, [action]);

  useEffect(() => {
    if (!menu) {
      return;
    }

    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();

    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target) && !menuTriggerRef.current?.contains(event.target)) {
        setMenu(null);
      }
    };

    document.addEventListener('pointerdown', outside);

    return () => document.removeEventListener('pointerdown', outside);
  }, [menu]);

  const openMenu = (target: HTMLElement, path: string, kind: ExplorerMenu['kind'], x?: number, y?: number): void => {
    const rect = target.getBoundingClientRect();
    menuTriggerRef.current = target;
    setSelection(path);
    setMenu({
      path,
      kind,
      x: Math.max(8, Math.min(x ?? rect.left, window.innerWidth - 220)),
      y: Math.max(8, Math.min(y ?? rect.bottom + 4, window.innerHeight - 185)),
    });
  };

  const closeMenu = (): void => {
    setMenu(null);
    menuTriggerRef.current?.focus();
  };

  const toggleFolder = (path: string): void => {
    setCollapsed(current => {
      const next = new Set(current);

      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }

      return next;
    });
  };

  const treeKeys = (event: KeyboardEvent<HTMLButtonElement>, path: string, folder: boolean): void => {
    const rows = Array.from(treeRef.current?.querySelectorAll<HTMLButtonElement>('[data-tree-path]') ?? []);
    const index = rows.indexOf(event.currentTarget);
    let target: HTMLButtonElement | undefined;

    switch (event.key) {
      case 'ArrowDown':
        target = rows[Math.min(index + 1, rows.length - 1)];
        break;
      case 'ArrowUp':
        target = rows[Math.max(0, index - 1)];
        break;
      case 'Home':
        target = rows[0];
        break;
      case 'End':
        target = rows.at(-1);
        break;
      case 'ArrowRight':
        if (folder) {
          if (collapsed.has(path)) {
            toggleFolder(path);
          } else {
            target = rows[index + 1]?.dataset.treePath?.startsWith(`${path}/`) ? rows[index + 1] : undefined;
          }
        }

        break;
      case 'ArrowLeft':
        if (folder && !collapsed.has(path)) {
          toggleFolder(path);
        } else {
          const parent = path.slice(0, path.lastIndexOf('/'));
          target = rows.find(row => row.dataset.treePath === parent);
        }

        break;
      case 'F2':
        if (!readOnly) {
          begin('rename', path);
        }

        break;
      case 'F10':
        if (!event.shiftKey) {
          return;
        }

        openMenu(event.currentTarget, path, 'node');
        break;
      case 'ContextMenu':
        openMenu(event.currentTarget, path, 'node');
        break;
      default:
        return;
    }

    event.preventDefault();
    target?.focus();
  };

  const remove = (path: string): void => {
    closeMenu();

    if (!window.confirm(`Delete ${path}${folders.has(path) ? ' and its contents' : ''}? You can undo this deletion.`)) {
      return;
    }

    apply(() => {
      const current = projectRef.current;
      const next = folders.has(path) ? deleteProjectFolder(current, path) : deleteProjectFile(current, path);
      const removed = Object.keys(current.files).filter(file => !Object.hasOwn(next.files, file));
      setDeleted({
        path,
        files: Object.fromEntries(removed.map(file => [file, current.files[file]])),
        folders: current.folders.filter(folder => !next.folders.includes(folder)),
        openFiles: current.openFiles.filter(file => removed.includes(file)),
        viewStates: Object.fromEntries(
          removed.filter(file => Object.hasOwn(current.viewStates, file)).map(file => [file, current.viewStates[file]]),
        ),
      });
      setSelection(next.activeFile);

      return next;
    });
  };

  const locked = (path: string): boolean =>
    readOnly ||
    Object.entries(project.files).some(
      ([filePath, file]) =>
        (filePath === path || filePath.startsWith(`${path}/`)) && file.kind === 'text' && file.ownership && file.ownership !== 'editable',
    );

  const renderFolder = (parent: string): JSX.Element => {
    const depth = parent ? parent.split('/').length : 0;
    const children = [...folders].filter(path => path.split('/').length === depth + 1 && (!parent || path.startsWith(`${parent}/`))).sort();
    const files = paths.filter(path => path.split('/').length === depth + 1 && (!parent || path.startsWith(`${parent}/`)));

    return (
      <ul
        id={parent ? `${id}-folder-${encodeURIComponent(parent)}` : undefined}
        role={parent ? 'group' : 'tree'}
        aria-label={parent ? undefined : 'Project files'}
      >
        {[...children, ...files].map(path => {
          const folder = folders.has(path);
          const expanded = folder && !collapsed.has(path);
          const entry = path === project.entryPath;
          const file = project.files[path];
          const immutable = file?.kind === 'text' && file.ownership && file.ownership !== 'editable';

          return (
            <li key={path} role="presentation">
              <div className={css(styles, 'row')} data-selected={selectedPath === path || undefined}>
                <button
                  type="button"
                  className={css(styles, 'file')}
                  role="treeitem"
                  aria-label={`${folder ? 'Folder ' : ''}${path}${entry ? ', entry file' : ''}${immutable ? ', read only' : ''}`}
                  aria-level={depth + 1}
                  aria-expanded={folder ? expanded : undefined}
                  aria-owns={expanded ? `${id}-folder-${encodeURIComponent(path)}` : undefined}
                  aria-selected={selectedPath === path}
                  aria-current={!folder && project.activeFile === path ? 'true' : undefined}
                  aria-keyshortcuts="Shift+F10"
                  tabIndex={selectedPath === path ? 0 : -1}
                  data-tree-path={path}
                  style={{ paddingLeft: `${depth * 14 + 8}px` }}
                  title={path}
                  onFocus={() => setSelection(path)}
                  onClick={() => {
                    setSelection(path);

                    if (folder) {
                      toggleFolder(path);
                    } else {
                      onSelect(path);
                    }
                  }}
                  onKeyDown={event => treeKeys(event, path, folder)}
                  onContextMenu={event => {
                    event.preventDefault();
                    openMenu(event.currentTarget, path, 'node', event.clientX, event.clientY);
                  }}
                >
                  <span className={css(styles, 'chevron')} aria-hidden="true">
                    {folder && (expanded ? '⌄' : '›')}
                  </span>
                  <FileGlyph path={path} folder={folder} expanded={expanded} />
                  <span className={css(styles, 'file-name')}>{path.split('/').pop()}</span>
                  {entry && (
                    <svg className={css(styles, 'entry-icon')} viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                      <path d="m4 2 6 4-6 4z" />
                    </svg>
                  )}
                  {immutable && (
                    <svg className={css(styles, 'entry-icon')} viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true">
                      <rect x="2.5" y="5" width="7" height="5" rx="1" />
                      <path d="M4 5V3a2 2 0 0 1 4 0v2" />
                    </svg>
                  )}
                </button>
                <button
                  type="button"
                  className={css(styles, 'node-menu')}
                  aria-label={`Actions for ${path}`}
                  tabIndex={-1}
                  aria-haspopup="menu"
                  onClick={event => openMenu(event.currentTarget, path, 'node')}
                >
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true">
                    <circle cx="4" cy="10" r="1.4" />
                    <circle cx="10" cy="10" r="1.4" />
                    <circle cx="16" cy="10" r="1.4" />
                  </svg>
                </button>
              </div>
              {expanded && renderFolder(path)}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <nav className={css(styles, 'explorer')} aria-label="Project files">
      <div className={css(styles, 'header')}>
        <strong>Files</strong>
        <button
          type="button"
          aria-label="File explorer actions"
          aria-haspopup="menu"
          disabled={readOnly}
          onClick={event => openMenu(event.currentTarget, selectedPath, 'create')}
        >
          <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M10 4v12M4 10h12" />
          </svg>
        </button>
      </div>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={event => {
          const incoming = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';

          if (!incoming.length) {
            return;
          }

          const current = projectRef.current;
          const oversized = incoming.find(file => file.size > PROJECT_LIMITS.maxFileBytes);

          if (oversized) {
            setError(`${oversized.name} exceeds the ${PROJECT_LIMITS.maxFileBytes / (1024 * 1024)} MiB file limit.`);

            return;
          }

          if (Object.keys(current.files).length + incoming.length > PROJECT_LIMITS.maxFiles) {
            setError(`This import would exceed the ${PROJECT_LIMITS.maxFiles}-file workspace limit.`);

            return;
          }

          const incomingBytes = incoming.reduce((total, file) => total + file.size, 0);
          const encoder = new TextEncoder();
          const existingBytes = Object.values(current.files).reduce(
            (total, file) => total + (file.kind === 'asset' ? file.blob.size : encoder.encode(file.content).byteLength),
            0,
          );

          if (incomingBytes + existingBytes > PROJECT_LIMITS.maxBytes) {
            setError(`This import would exceed the ${PROJECT_LIMITS.maxBytes / (1024 * 1024)} MiB workspace limit.`);

            return;
          }

          void Promise.all(
            incoming.map(async file => {
              const text = /\.(?:ts|tsx|js|jsx|json|txt|md|vert|frag|wgsl|glsl|css|html)$/.test(file.name);
              const rootPath = text ? `src/${file.name}` : `public/assets/${file.name}`;
              const destination = folders.has(selection) ? `${selection}/${file.name}` : rootPath;
              const value: ProjectFile = text ? { kind: 'text', content: await file.text() } : { kind: 'asset', blob: file };

              return { destination, value };
            }),
          )
            .then(files =>
              apply(() => {
                let next = projectRef.current;

                for (const file of files) {
                  if (Object.hasOwn(next.files, file.destination)) {
                    throw new Error(`${file.destination} already exists. Rename the file before importing.`);
                  }

                  next = putProjectFile(next, file.destination, file.value);
                }

                return next;
              }),
            )
            .catch(failure => setError(String(failure)));
        }}
      />
      {action && (
        <form
          className={css(styles, 'file-form')}
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setAction(null);
              menuTriggerRef.current?.focus();
            }
          }}
          onSubmit={event => {
            event.preventDefault();
            apply(() => {
              const current = projectRef.current;
              const destination = name.trim();

              if (action === 'folder') {
                const next = addProjectFolder(current, destination);
                revealSelection(destination);

                return next;
              }

              if (action === 'rename') {
                const next = folders.has(selection)
                  ? renameProjectFolder(current, selection, destination)
                  : renameProjectFile(current, selection, destination);
                revealSelection(destination);

                return next;
              }

              if (Object.hasOwn(current.files, destination)) {
                throw new Error('A file with that name already exists.');
              }

              const next = putProjectFile(current, destination, { kind: 'text', content: '' });
              revealSelection(destination);

              return { ...next, activeFile: destination, openFiles: [...next.openFiles, destination] };
            });
          }}
        >
          <label htmlFor={`${id}-name`}>{{ rename: 'Rename path', folder: 'New folder path', file: 'New file path' }[action]}</label>
          <input
            ref={nameRef}
            id={`${id}-name`}
            value={name}
            onChange={event => setName(event.target.value)}
            placeholder="src/scenes/Scene.ts"
            required
          />
          <div>
            <button type="submit">{action === 'rename' ? 'Rename' : 'Create'}</button>
            <button type="button" onClick={() => setAction(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className={css(styles, 'error')}>
          {error}
        </p>
      )}
      <div ref={treeRef} className={css(styles, 'file-list')}>
        {renderFolder('')}
      </div>
      {deleted && (
        <div className={css(styles, 'recovery')} role="status">
          <span>Deleted {deleted.path.split('/').pop()}</span>
          <button
            type="button"
            onClick={() =>
              apply(() => {
                const next = restoreDeletedFiles(projectRef.current, deleted);
                setDeleted(null);

                return next;
              })
            }
          >
            Undo delete
          </button>
        </div>
      )}
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className={css(styles, 'context-menu')}
            style={{ left: menu.x, top: menu.y }}
            role="menu"
            aria-label={menu.kind === 'create' ? 'File explorer actions' : `Actions for ${menu.path}`}
            onKeyDown={event => {
              if (event.key === 'Escape' || event.key === 'Tab') {
                closeMenu();

                if (event.key === 'Escape') {
                  event.preventDefault();
                }

                return;
              }

              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'));
                const current = items.indexOf(document.activeElement as HTMLButtonElement);
                let next = (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;

                if (event.key === 'Home') {
                  next = 0;
                } else if (event.key === 'End') {
                  next = items.length - 1;
                }

                items[next]?.focus();
              }
            }}
          >
            {menu.kind === 'create' ? (
              <>
                <button type="button" role="menuitem" tabIndex={-1} onClick={() => begin('file')}>
                  New file
                </button>
                <button type="button" role="menuitem" tabIndex={-1} onClick={() => begin('folder')}>
                  New folder
                </button>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => {
                    closeMenu();
                    inputRef.current?.click();
                  }}
                >
                  Import files
                </button>
              </>
            ) : (
              <>
                <button type="button" role="menuitem" tabIndex={-1} disabled={locked(menu.path)} onClick={() => begin('rename', menu.path)}>
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={locked(menu.path) || menu.path === project.entryPath || project.entryPath.startsWith(`${menu.path}/`)}
                  onClick={() => remove(menu.path)}
                >
                  Delete
                </button>
                {project.files[menu.path]?.kind === 'text' && /\.[jt]sx?$/.test(menu.path) && menu.path !== project.entryPath && (
                  <button
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    disabled={readOnly}
                    onClick={() => {
                      const path = menu.path;
                      closeMenu();
                      apply(() => {
                        const next = { ...projectRef.current, entryPath: path };
                        validateProject(next);

                        return next;
                      });
                    }}
                  >
                    Use as entry
                  </button>
                )}
                {folders.has(menu.path) && (
                  <button type="button" role="menuitem" tabIndex={-1} disabled={readOnly} onClick={() => begin('file', menu.path)}>
                    New file here
                  </button>
                )}
              </>
            )}
          </div>,
          document.body,
        )}
    </nav>
  );
};
