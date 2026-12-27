import { exampleSourceTabs, findExampleCompanions } from './example-companions';
import { loadExampleSource } from './example-store';
import { playgroundDraftKey, playgroundDrafts } from './playground-drafts';
import { ProjectError } from './project-errors';
import { prepareExampleAssets } from './project-example-assets';
import { createProject, projectDigest } from './project-files';
import { acquireProjectSession, acquireStoredProjectSession, type ProjectSession } from './project-session';
import type { PlaygroundProject, ProjectEngine, ProjectFile } from './project-types';
import { siteBuild } from './site-build-info';
import type { Example } from './types';
import { buildPublicUrl } from './url-builder';

export const projectEngine = (versionId: string): ProjectEngine => ({
  versionId,
  packageVersion: versionId === 'current' ? siteBuild.packageVersion : versionId,
  sourceSha: versionId === 'current' ? siteBuild.sourceSha : `v${versionId}`,
});

/** A working copy opened from the catalog. Projects that a person created have a random id. */
export const EXAMPLE_COPY_PREFIX = 'example-';

const entryPathOf = (example: Example): string => (example.language === 'typescript' ? example.path.replace(/\.js$/, '.ts') : example.path);

/** The entry and everything it imports from the examples, as shipped. */
const loadExampleFiles = async (entryPath: string, versionId: string, signal?: AbortSignal): Promise<Record<string, ProjectFile>> => {
  const files: Record<string, ProjectFile> = {};
  const queue = [entryPath];
  const seen = new Set<string>();

  while (queue.length) {
    signal?.throwIfAborted();
    const file = queue.shift()!;

    if (seen.has(file)) {
      continue;
    }

    seen.add(file);

    if (seen.size > 100) {
      throw new Error('This example has too many companion files to open as a local project.');
    }

    const source = await loadExampleSource(versionId, file);
    files[file] = { kind: 'text', content: source, ownership: 'editable' };

    for (const companion of findExampleCompanions(source, file)) {
      if (!seen.has(companion)) {
        queue.push(companion);
      }
    }
  }

  return files;
};

/** Points the sources at project-local resources and lists the ones to copy. */
const prepareExampleFiles = (files: Record<string, ProjectFile>): { files: Record<string, ProjectFile>; assets: string[] } => {
  const prepared: Record<string, ProjectFile> = {};
  const assets: string[] = [];

  for (const [path, file] of Object.entries(files)) {
    const result = file.kind === 'text' ? prepareExampleAssets(path, file.content) : null;
    prepared[path] = result && file.kind === 'text' ? { ...file, content: result.source } : file;
    assets.push(...(result?.assets ?? []));
  }

  return { files: prepared, assets };
};

/** Whether a stored copy still has the sources this deployment ships. */
export const matchesShippedExample = async (project: PlaygroundProject, example: Example): Promise<boolean> => {
  if (project.name !== example.title || project.entryPath !== entryPathOf(example)) {
    return false;
  }

  const { files } = prepareExampleFiles(await loadExampleFiles(project.entryPath, 'current'));
  const stored = Object.entries(project.files).filter(([, file]) => file.kind === 'asset' || file.ownership !== 'version');

  return (
    stored.every(([path, file]) => {
      const shipped = files[path];

      return path.startsWith('public/vendor/') || (file.kind === 'text' && shipped?.kind === 'text' && shipped.content === file.content);
    }) && Object.keys(files).every(path => Object.hasOwn(project.files, path))
  );
};

/** The caller owns the returned session until its acquisition or mounted workspace ends. */
export const loadExampleProjectSession = async (example: Example, versionId: string, signal?: AbortSignal): Promise<ProjectSession> => {
  signal?.throwIfAborted();
  const entryPath = entryPathOf(example);
  const draftKey = playgroundDraftKey(versionId, entryPath);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(draftKey));
  const id = `${EXAMPLE_COPY_PREFIX}${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;

  try {
    const stored = await acquireStoredProjectSession(id, signal);

    if (stored) {
      return stored;
    }
  } catch (error) {
    signal?.throwIfAborted();

    if (error instanceof ProjectError && (error.code === 'corrupt' || error.code === 'schema')) {
      throw error;
    }
    // Editing remains available when durable storage is denied; the save UI reports that failure.
  }

  const shipped = prepareExampleFiles(await loadExampleFiles(entryPath, versionId, signal));

  for (const asset of shipped.assets) {
    const response = await fetch(buildPublicUrl(asset), { signal });

    if (!response.ok) {
      throw new Error(`Could not copy the example resource ${asset} (${response.status}). Retry opening the example.`);
    }

    shipped.files[`public/${asset}`] = asset.endsWith('.txt')
      ? { kind: 'text', content: await response.text(), ownership: 'version' }
      : { kind: 'asset', blob: await response.blob() };
  }

  const original = createProject({
    name: example.title,
    engine: projectEngine(versionId),
    entryPath,
    files: shipped.files,
    origin: { examplePath: example.path, draftKey },
  });
  const origin = { ...original.origin!, digest: await projectDigest(original) };
  const draft = playgroundDrafts.load(draftKey);
  const files = { ...shipped.files };

  if (draft) {
    const edited: Record<string, ProjectFile> = { [entryPath]: { kind: 'text', content: draft.entry, ownership: 'editable' } };

    for (const [file, helper] of Object.entries(draft.helpers)) {
      edited[file] = { kind: 'text', content: helper.source, ownership: 'editable' };
    }

    Object.assign(files, prepareExampleFiles(edited).files);
  }

  const project = { ...original, files, origin };

  signal?.throwIfAborted();

  const entry = files[entryPath];

  if (!draft && entry?.kind === 'text') {
    project.openFiles = exampleSourceTabs(entryPath, entry.content);
    project.activeFile = project.openFiles[0]!;
  }

  return acquireProjectSession({ ...project, id, preferences: { autoRun: !draft, layout: 'split', order: 'editor-first' } }, !draft);
};
