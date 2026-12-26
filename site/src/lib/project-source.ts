import { exampleSourceTabs, findExampleCompanions } from './example-companions';
import { loadExampleSource } from './example-store';
import { playgroundDraftKey, playgroundDrafts } from './playground-drafts';
import { ProjectError } from './project-errors';
import { prepareExampleAssets } from './project-example-assets';
import { createProject } from './project-files';
import { acquireProjectSession, acquireStoredProjectSession, type ProjectSession } from './project-session';
import type { ProjectEngine, ProjectFile } from './project-types';
import { siteBuild } from './site-build-info';
import type { Example } from './types';
import { buildPublicUrl } from './url-builder';

export const projectEngine = (versionId: string): ProjectEngine => ({
  versionId,
  packageVersion: versionId === 'current' ? siteBuild.packageVersion : versionId,
  sourceSha: versionId === 'current' ? siteBuild.sourceSha : `v${versionId}`,
});

/** The caller owns the returned session until its acquisition or mounted workspace ends. */
export const loadExampleProjectSession = async (example: Example, versionId: string, signal?: AbortSignal): Promise<ProjectSession> => {
  signal?.throwIfAborted();
  const entryPath = example.language === 'typescript' ? example.path.replace(/\.js$/, '.ts') : example.path;
  const draftKey = playgroundDraftKey(versionId, entryPath);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(draftKey));
  const id = `example-${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')}`;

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

  const draft = playgroundDrafts.load(draftKey);

  if (draft) {
    files[entryPath] = { kind: 'text', content: draft.entry, ownership: 'editable' };

    for (const [file, helper] of Object.entries(draft.helpers)) {
      files[file] = { kind: 'text', content: helper.source, ownership: 'editable' };
    }
  }

  for (const [path, file] of Object.entries(files)) {
    signal?.throwIfAborted();

    if (file.kind !== 'text') {
      continue;
    }

    const prepared = prepareExampleAssets(path, file.content);
    files[path] = { ...file, content: prepared.source };

    for (const asset of prepared.assets) {
      const response = await fetch(buildPublicUrl(asset), { signal });

      if (!response.ok) {
        throw new Error(`Could not copy the example resource ${asset} (${response.status}). Retry opening the example.`);
      }

      files[`public/${asset}`] = asset.endsWith('.txt')
        ? { kind: 'text', content: await response.text(), ownership: 'version' }
        : { kind: 'asset', blob: await response.blob() };
    }
  }

  const project = createProject({
    name: example.title,
    engine: projectEngine(versionId),
    entryPath,
    files,
    origin: { examplePath: example.path, draftKey },
  });

  signal?.throwIfAborted();

  const entry = files[entryPath];

  if (!draft && entry?.kind === 'text') {
    project.openFiles = exampleSourceTabs(entryPath, entry.content);
    project.activeFile = project.openFiles[0]!;
  }

  return acquireProjectSession({ ...project, id, preferences: { autoRun: !draft, layout: 'split', order: 'editor-first' } });
};
