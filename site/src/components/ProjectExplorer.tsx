import { useEffect, useRef, useState } from 'react';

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
import styles from './ProjectWorkspace.module.scss';
import { css } from './react-utils';

interface ExplorerProps {
  project: PlaygroundProject;
  onChange(project: PlaygroundProject): void;
  onSelect(path: string): void;
}

export const ProjectExplorer = ({ project, onChange, onSelect }: ExplorerProps): JSX.Element => {
  const [selection, setSelection] = useState(project.activeFile);
  const [action, setAction] = useState<'file' | 'folder' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const projectRef = useRef(project);
  useEffect(() => {
    projectRef.current = project;
  }, [project]);
  const paths = Object.keys(project.files).sort();
  const folders = new Set(project.folders);

  for (const path of paths) {
    const segments = path.split('/');

    for (let index = 1; index < segments.length; index++) {
      folders.add(segments.slice(0, index).join('/'));
    }
  }

  const apply = (operation: () => PlaygroundProject): void => {
    try {
      onChange(operation());
      setError(null);
      setAction(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const begin = (next: 'file' | 'folder' | 'rename'): void => {
    setAction(next);
    const initialPath = folders.has(selection) ? `${selection}/` : '';
    setName(next === 'rename' ? selection : initialPath);
    setError(null);
  };

  const renderFolder = (parent: string): JSX.Element => {
    const depth = parent ? parent.split('/').length : 0;
    const children = [...folders].filter(path => path.split('/').length === depth + 1 && (!parent || path.startsWith(`${parent}/`))).sort();
    const files = paths.filter(path => path.split('/').length === depth + 1 && (!parent || path.startsWith(`${parent}/`)));

    return (
      <ul>
        {children.map(folder => (
          <li key={folder}>
            <details open>
              <summary onClick={() => setSelection(folder)} aria-label={`Folder ${folder}`}>
                {folder.split('/').pop()}
              </summary>
              {renderFolder(folder)}
            </details>
          </li>
        ))}
        {files.map(path => {
          const file = project.files[path];
          const ownership = file.kind === 'text' ? (file.ownership ?? 'editable') : 'asset';
          const label = ownership === 'editable' ? '' : ownership;

          return (
            <li key={path}>
              <button
                type="button"
                className={css(styles, 'file')}
                aria-current={project.activeFile === path ? 'true' : undefined}
                title={path}
                onClick={() => {
                  setSelection(path);
                  onSelect(path);
                }}
              >
                <span>{path.split('/').pop()}</span>
                <small>{path === project.entryPath ? 'entry' : label}</small>
              </button>
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <nav className={css(styles, 'explorer')} aria-label="Project files">
      <div className={css(styles, 'explorer-title')}>
        <strong>Files</strong>
        <span>{paths.length}</span>
      </div>
      <div className={css(styles, 'file-actions')}>
        <button type="button" onClick={() => begin('file')}>
          New file
        </button>
        <button type="button" onClick={() => begin('folder')}>
          Folder
        </button>
        <button type="button" onClick={() => inputRef.current?.click()}>
          Import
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
          onSubmit={event => {
            event.preventDefault();
            apply(() => {
              if (action === 'folder') {
                return addProjectFolder(project, name);
              }

              if (action === 'rename') {
                return folders.has(selection) ? renameProjectFolder(project, selection, name) : renameProjectFile(project, selection, name);
              }

              if (Object.hasOwn(project.files, name)) {
                throw new Error('A file with that name already exists.');
              }

              const next = putProjectFile(project, name, { kind: 'text', content: '' });

              return { ...next, activeFile: name, openFiles: [...next.openFiles, name] };
            });
          }}
        >
          <label htmlFor="project-file-name">{action === 'rename' ? 'New path' : 'Project path'}</label>
          <input
            id="project-file-name"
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
      <div className={css(styles, 'file-list')}>{renderFolder('')}</div>
      <div className={css(styles, 'selected-file')}>
        <span title={selection}>{selection}</span>
        <div className={css(styles, 'file-actions')}>
          <button type="button" onClick={() => begin('rename')}>
            Rename
          </button>
          <button
            type="button"
            disabled={selection === project.entryPath}
            onClick={() => {
              if (window.confirm(`Delete ${selection}${folders.has(selection) ? ' and its contents' : ''} from this project?`)) {
                apply(() => (folders.has(selection) ? deleteProjectFolder(project, selection) : deleteProjectFile(project, selection)));
              }
            }}
          >
            Delete
          </button>
          {project.files[selection]?.kind === 'text' && /\.[jt]sx?$/.test(selection) && selection !== project.entryPath && (
            <button
              type="button"
              onClick={() =>
                apply(() => {
                  const next = { ...project, entryPath: selection };
                  validateProject(next);

                  return next;
                })
              }
            >
              Use as entry
            </button>
          )}
        </div>
      </div>
    </nav>
  );
};
