import { exampleSourceTabs, findExampleCompanions } from './example-companions';
import { loadExampleSource } from './example-store';
import { playgroundDraftKey, playgroundDrafts } from './playground-drafts';
import { ProjectError } from './project-errors';
import { prepareExampleAssets } from './project-example-assets';
import { createProject, projectDigest } from './project-files';
import { acquireProjectSession, acquireStoredProjectSession, type ProjectSession } from './project-session';
import type { PlaygroundProject, ProjectEngine, ProjectFile } from './project-types';
import { createRequest } from './request-manager';
import { siteBuild } from './site-build-info';
import type { Example } from './types';
import { buildExampleUrl, buildPublicUrl } from './url-builder';

export const projectEngine = (versionId: string): ProjectEngine => ({
  versionId,
  packageVersion: versionId === 'current' ? siteBuild.packageVersion : versionId,
  sourceSha: versionId === 'current' ? siteBuild.sourceSha : `v${versionId}`,
});

/** A working copy opened from the catalog. Projects that a person created have a random id. */
export const EXAMPLE_COPY_PREFIX = 'example-';

const entryPathOf = (example: Example): string => (example.language === 'typescript' ? example.path.replace(/\.js$/, '.ts') : example.path);

/** Where shipped files come from: fresh for the visitor who opens an example, or shared between many comparisons. */
interface ExampleReader {
  source(path: string): Promise<string>;
  asset(path: string): Promise<ProjectFile>;
}

const readAsset = async (asset: string, signal?: AbortSignal): Promise<ProjectFile> => {
  const response = await fetch(buildPublicUrl(asset), { signal });

  if (!response.ok) {
    throw new Error(`Could not copy the example resource ${asset} (${response.status}). Retry opening the example.`);
  }

  return asset.endsWith('.txt')
    ? { kind: 'text', content: await response.text(), ownership: 'version' }
    : { kind: 'asset', blob: await response.blob() };
};

/** The example as shipped: its entry, everything it imports from the examples, and the resources these need. */
const loadShippedExample = async (
  example: Example,
  versionId: string,
  reader: ExampleReader,
  signal?: AbortSignal,
): Promise<PlaygroundProject> => {
  const entryPath = entryPathOf(example);
  const files: Record<string, ProjectFile> = {};
  const assets: string[] = [];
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

    const source = await reader.source(file);
    const prepared = prepareExampleAssets(file, source);
    files[file] = { kind: 'text', content: prepared.source, ownership: 'editable' };
    assets.push(...prepared.assets);

    for (const companion of findExampleCompanions(source, file)) {
      if (!seen.has(companion)) {
        queue.push(companion);
      }
    }
  }

  for (const asset of assets) {
    signal?.throwIfAborted();
    files[`public/${asset}`] = await reader.asset(asset);
  }

  return createProject({ name: example.title, engine: projectEngine(versionId), entryPath, files, origin: { examplePath: example.path } });
};

/** One request for each file, however many stored copies are compared with it. A failure is not kept. */
const remember = <T>(read: (path: string) => Promise<T>): ((path: string) => Promise<T>) => {
  const results = new Map<string, Promise<T>>();

  return path => {
    const known = results.get(path);

    if (known) {
      return known;
    }

    const result = read(path);
    results.set(path, result);
    result.catch(() => results.delete(path));

    return result;
  };
};

const sharedReader: ExampleReader = {
  source: remember(path => createRequest(buildExampleUrl(path)).getText()),
  asset: remember(path => readAsset(path, AbortSignal.timeout(15_000))),
};

/** The digest of the example that this deployment ships. */
export const shippedExampleDigest = async (example: Example): Promise<string> =>
  projectDigest(await loadShippedExample(example, 'current', sharedReader));

/** The caller owns the returned session until its acquisition or mounted workspace ends. */
export const loadExampleProjectSession = async (example: Example, versionId: string, signal?: AbortSignal): Promise<ProjectSession> => {
  signal?.throwIfAborted();
  const entryPath = entryPathOf(example);
  const draftKey = playgroundDraftKey(versionId, entryPath);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(draftKey));
  const id = `${EXAMPLE_COPY_PREFIX}${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;

  let unreadable: string | null = null;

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

    // The example still opens, but nobody may take it for the edits they expected here.
    unreadable = `Your saved changes to this example, if any, could not be read. This is the original. ${error instanceof Error ? error.message : ''}`;
  }

  const reader = { source: (path: string) => loadExampleSource(versionId, path), asset: (path: string) => readAsset(path, signal) };
  const original = await loadShippedExample(example, versionId, reader, signal);
  const origin = { examplePath: example.path, draftKey, digest: await projectDigest(original) };
  const draft = playgroundDrafts.load(draftKey);
  const files = { ...original.files };

  if (draft) {
    const edited = {
      [entryPath]: draft.entry,
      ...Object.fromEntries(Object.entries(draft.helpers).map(([path, file]) => [path, file.source])),
    };

    for (const [path, source] of Object.entries(edited)) {
      files[path] = { kind: 'text', content: prepareExampleAssets(path, source).source, ownership: 'editable' };
    }
  }

  const project = { ...original, files, origin };

  signal?.throwIfAborted();

  const entry = files[entryPath];

  if (!draft && entry?.kind === 'text') {
    project.openFiles = exampleSourceTabs(entryPath, entry.content);
    project.activeFile = project.openFiles[0]!;
  }

  return acquireProjectSession(
    { ...project, id, preferences: { autoRun: !draft, layout: 'split', order: 'editor-first' } },
    { pristine: !draft, error: unreadable },
  );
};

/** Export the published lesson, even when the editor has a local draft of it. */
export const loadGuideProject = (example: Example): Promise<PlaygroundProject> =>
  loadShippedExample(example, 'current', { source: path => loadExampleSource('current', path), asset: path => readAsset(path) });
