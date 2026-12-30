import { ProjectError } from './project-errors';
import { type PlaygroundProject, PROJECT_LIMITS, type ProjectEngine, type ProjectFile, type ProjectLimits } from './project-types';

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

const invalid = (message: string): never => {
  throw new ProjectError('invalid', message);
};

/** Paths are also archive names and browser module identities, so they have one canonical spelling. */
export const validateProjectPath = (path: string, maxLength = PROJECT_LIMITS.maxPathLength): void => {
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    path.length > maxLength ||
    path !== path.normalize('NFC') ||
    /[\\:?#<>|"*]/.test(path) ||
    [...path].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) ||
    path
      .split('/')
      .some(
        part =>
          !part ||
          part === '.' ||
          part === '..' ||
          part !== part.trim() ||
          part.endsWith('.') ||
          ['__proto__', 'prototype', 'constructor', '.git', 'node_modules'].includes(part.toLowerCase()) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  ) {
    invalid(`Invalid project path: ${String(path)}.`);
  }
};

const fileBytes = (file: ProjectFile): number =>
  file.kind === 'asset' ? file.blob.size : new TextEncoder().encode(file.content).byteLength;

const validateFile = (file: unknown): file is ProjectFile =>
  record(file) &&
  ((file.kind === 'text' &&
    typeof file.content === 'string' &&
    (file.ownership === undefined ||
      (typeof file.ownership === 'string' && ['editable', 'generated', 'version'].includes(file.ownership)))) ||
    (file.kind === 'asset' && file.blob instanceof Blob));

const finiteTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Validate untrusted imports and persisted records before using any of their paths or content. */
export const validateProject: (value: unknown, overrides?: Partial<ProjectLimits>) => asserts value is PlaygroundProject = (
  value,
  overrides = {},
) => {
  const limits = { ...PROJECT_LIMITS, ...overrides };

  if (!record(value) || value.schemaVersion !== 1) {
    throw new ProjectError(
      'schema',
      'This project uses an unsupported format. Keep the original file and open it with a compatible Playground.',
    );
  }

  if (
    typeof value.id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(value.id) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    value.name.length > 160 ||
    !finiteTime(value.createdAt) ||
    !finiteTime(value.updatedAt) ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0 ||
    !record(value.engine) ||
    typeof value.engine.versionId !== 'string' ||
    typeof value.engine.packageVersion !== 'string' ||
    typeof value.engine.sourceSha !== 'string' ||
    !value.engine.versionId ||
    !record(value.files) ||
    !Array.isArray(value.folders) ||
    !Array.isArray(value.openFiles) ||
    !record(value.viewStates) ||
    !record(value.preferences)
  ) {
    invalid('The project metadata is incomplete or invalid.');
  }

  const project = value as unknown as PlaygroundProject;
  const paths = Object.keys(project.files);

  if (paths.length === 0 || paths.length > limits.maxFiles || project.folders.length > limits.maxFolders) {
    invalid('The project contains too many files or folders, or has no source files.');
  }

  let totalBytes = 0;
  const directories = new Set<string>();

  for (const path of [...paths, ...project.folders]) {
    validateProjectPath(path, limits.maxPathLength);
    const segments = path.split('/');

    for (let index = 1; index < segments.length; index++) {
      directories.add(segments.slice(0, index).join('/'));
    }
  }

  for (const folder of project.folders) {
    directories.add(folder);
  }

  const spellings = new Map<string, string>();

  for (const path of [...directories, ...paths]) {
    const canonical = path.toLowerCase();
    const previous = spellings.get(canonical);

    if (previous !== undefined && previous !== path) {
      invalid('Project paths must have distinct spellings on case-insensitive filesystems.');
    }

    spellings.set(canonical, path);
  }

  if (new Set(project.folders).size !== project.folders.length || paths.some(path => directories.has(path))) {
    invalid('A project path cannot be both a file and a folder.');
  }

  for (const path of paths) {
    const file = project.files[path];

    if (!validateFile(file)) {
      invalid(`The file ${path} has invalid content.`);
    }

    const bytes = fileBytes(file);
    totalBytes += bytes;

    if (bytes > limits.maxFileBytes || totalBytes > limits.maxBytes) {
      invalid('The project exceeds the supported file or total size limit.');
    }
  }

  if (
    typeof project.entryPath !== 'string' ||
    !Object.hasOwn(project.files, project.entryPath) ||
    project.files[project.entryPath].kind !== 'text' ||
    !/\.(?:ts|tsx|js|jsx)$/.test(project.entryPath) ||
    typeof project.activeFile !== 'string' ||
    !Object.hasOwn(project.files, project.activeFile) ||
    project.openFiles.length > limits.maxFiles ||
    new Set(project.openFiles).size !== project.openFiles.length ||
    project.openFiles.some(path => typeof path !== 'string' || !Object.hasOwn(project.files, path)) ||
    Object.keys(project.viewStates).some(path => !Object.hasOwn(project.files, path))
  ) {
    invalid('The project entry or editor files are missing or invalid.');
  }

  const preferences = project.preferences;

  if (
    (preferences.autoRun !== undefined && typeof preferences.autoRun !== 'boolean') ||
    (preferences.explorerOpen !== undefined && typeof preferences.explorerOpen !== 'boolean') ||
    (preferences.layout !== undefined && !['split', 'stacked'].includes(preferences.layout)) ||
    (preferences.order !== undefined && !['preview-first', 'editor-first'].includes(preferences.order)) ||
    (preferences.splitPercent !== undefined &&
      (typeof preferences.splitPercent !== 'number' ||
        !Number.isFinite(preferences.splitPercent) ||
        preferences.splitPercent < 35 ||
        preferences.splitPercent > 70)) ||
    ['previewZoom', 'previewWidth', 'previewHeight'].some(key => {
      const preference = (preferences as Record<string, unknown>)[key];

      return preference !== undefined && (typeof preference !== 'number' || !Number.isFinite(preference) || preference < 0);
    }) ||
    (project.origin !== undefined &&
      (!record(project.origin) ||
        typeof project.origin.examplePath !== 'string' ||
        (project.origin.draftKey !== undefined && typeof project.origin.draftKey !== 'string') ||
        (project.origin.digest !== undefined && typeof project.origin.digest !== 'string')))
  ) {
    invalid('The project settings are invalid.');
  }

  try {
    if (JSON.stringify(project.viewStates).length > 1_000_000) {
      invalid('The project editor state is too large.');
    }

    structuredClone(project);
  } catch (error) {
    if (error instanceof ProjectError) {
      throw error;
    }

    invalid('The project contains editor state that cannot be saved.');
  }
};

export interface CreateProjectOptions {
  name: string;
  engine: ProjectEngine;
  entryPath: string;
  files: Record<string, ProjectFile>;
  folders?: string[];
  origin?: PlaygroundProject['origin'];
}

export const createProject = (options: CreateProjectOptions): PlaygroundProject => {
  const now = Date.now();
  const project: PlaygroundProject = {
    schemaVersion: 1,
    id: crypto.randomUUID(),
    name: options.name.trim(),
    createdAt: now,
    updatedAt: now,
    revision: 0,
    engine: options.engine,
    entryPath: options.entryPath,
    files: options.files,
    folders: options.folders ?? [],
    activeFile: options.entryPath,
    openFiles: [options.entryPath],
    viewStates: {},
    preferences: {},
    ...(options.origin ? { origin: options.origin } : {}),
  };
  validateProject(project);

  return structuredClone(project);
};

export const duplicateProject = (project: PlaygroundProject, name = `${project.name} copy`): PlaygroundProject => {
  validateProject(project);
  const copy = structuredClone(project);
  copy.id = crypto.randomUUID();
  copy.name = name.trim();
  copy.createdAt = copy.updatedAt = Date.now();
  copy.revision = 0;
  validateProject(copy);

  return copy;
};

const hexDigest = async (bytes: BufferSource): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');

/** Identifies the content of a project: its name, entry, folders and files, but none of its editor state. */
export const projectDigest = async (project: PlaygroundProject): Promise<string> => {
  const files = await Promise.all(
    Object.entries(project.files)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(async ([path, file]) => [path, file.kind === 'text' ? file.content : await hexDigest(await file.blob.arrayBuffer()), file.kind]),
  );

  return hexDigest(new TextEncoder().encode(JSON.stringify([project.name, project.entryPath, [...project.folders].sort(), files])));
};

const assertEditable = (project: PlaygroundProject, path: string): void => {
  const file = project.files[path];

  if (file?.kind === 'text' && file.ownership && file.ownership !== 'editable') {
    invalid(`${path} is read-only. Create an editable copy to change it.`);
  }
};

const changed = (project: PlaygroundProject, update: (next: PlaygroundProject) => void): PlaygroundProject => {
  const next = structuredClone(project);
  update(next);
  validateProject(next);

  return next;
};

export const putProjectFile = (project: PlaygroundProject, path: string, file: ProjectFile): PlaygroundProject => {
  validateProjectPath(path);
  assertEditable(project, path);

  return changed(project, next => {
    next.files[path] = structuredClone(file);
  });
};

const remapPaths = (project: PlaygroundProject, rename: (path: string) => string): void => {
  project.files = Object.fromEntries(Object.entries(project.files).map(([path, file]) => [rename(path), file]));
  project.folders = project.folders.map(rename);
  project.entryPath = rename(project.entryPath);
  project.activeFile = rename(project.activeFile);
  project.openFiles = project.openFiles.map(rename);
  project.viewStates = Object.fromEntries(Object.entries(project.viewStates).map(([path, state]) => [rename(path), state]));
};

export const renameProjectFile = (project: PlaygroundProject, from: string, to: string): PlaygroundProject => {
  validateProjectPath(to);
  assertEditable(project, from);

  if (!Object.hasOwn(project.files, from) || Object.hasOwn(project.files, to)) {
    invalid('The source file is missing or the destination already exists.');
  }

  return changed(project, next => remapPaths(next, path => (path === from ? to : path)));
};

export const deleteProjectFile = (project: PlaygroundProject, path: string): PlaygroundProject => {
  assertEditable(project, path);

  if (path === project.entryPath) {
    invalid('Choose another entry file before deleting the current entry.');
  }

  return changed(project, next => {
    delete next.files[path];
    delete next.viewStates[path];
    next.openFiles = next.openFiles.filter(open => open !== path);

    if (next.activeFile === path) {
      next.activeFile = next.entryPath;

      if (!next.openFiles.includes(next.entryPath)) {
        next.openFiles.push(next.entryPath);
      }
    }
  });
};

export const addProjectFolder = (project: PlaygroundProject, path: string): PlaygroundProject => {
  validateProjectPath(path);

  return changed(project, next => {
    if (!next.folders.includes(path)) {
      next.folders.push(path);
    }
  });
};

export const renameProjectFolder = (project: PlaygroundProject, from: string, to: string): PlaygroundProject => {
  validateProjectPath(from);
  validateProjectPath(to);
  const inside = (path: string): boolean => path === from || path.startsWith(`${from}/`);
  const allPaths = [...Object.keys(project.files), ...project.folders];

  if (!allPaths.some(inside) || allPaths.some(path => path === to || path.startsWith(`${to}/`)) || to.startsWith(`${from}/`)) {
    invalid('The source folder is missing or the destination already exists.');
  }

  for (const path of Object.keys(project.files).filter(inside)) {
    assertEditable(project, path);
  }

  return changed(project, next => remapPaths(next, path => (inside(path) ? to + path.slice(from.length) : path)));
};

export const deleteProjectFolder = (project: PlaygroundProject, path: string): PlaygroundProject => {
  validateProjectPath(path);
  const inside = (candidate: string): boolean => candidate === path || candidate.startsWith(`${path}/`);

  if (inside(project.entryPath)) {
    invalid('Choose an entry outside this folder before deleting it.');
  }

  for (const file of Object.keys(project.files).filter(inside)) {
    assertEditable(project, file);
  }

  return changed(project, next => {
    next.files = Object.fromEntries(Object.entries(next.files).filter(([file]) => !inside(file)));
    next.folders = next.folders.filter(folder => !inside(folder));
    next.openFiles = next.openFiles.filter(file => !inside(file));
    next.viewStates = Object.fromEntries(Object.entries(next.viewStates).filter(([file]) => !inside(file)));

    if (inside(next.activeFile)) {
      next.activeFile = next.entryPath;

      if (!next.openFiles.includes(next.entryPath)) {
        next.openFiles.push(next.entryPath);
      }
    }
  });
};

export const projectTextFiles = (project: PlaygroundProject): { path: string; source: string }[] =>
  Object.entries(project.files)
    .filter((entry): entry is [string, Extract<ProjectFile, { kind: 'text' }>] => entry[1].kind === 'text')
    .map(([path, file]) => ({ path, source: file.content }))
    .sort((left, right) => left.path.localeCompare(right.path));
