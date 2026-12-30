export const isEditableSharedFile = (path: string | null): boolean =>
  path === 'shared/runtime.ts' ||
  path === 'shared/gallery-transitions.ts' ||
  path === 'shared/graphics-lab.ts' ||
  path === 'shared/vfx-scene.ts' ||
  path === 'shared/spatial-showcase.ts' ||
  path === 'shared/ragdoll.ts' ||
  path === 'shared/transfer.ts' ||
  path === 'shared/wayfarer-animation.ts' ||
  path === 'shared/advanced-lighting.ts' ||
  path === 'shared/radiance-showcase.ts';

export const serializePreviewModules = (modules: Readonly<Record<string, string>> | undefined): string | null => {
  const edited = Object.fromEntries(Object.entries(modules ?? {}).filter(([path]) => isEditableSharedFile(path)));

  return Object.keys(edited).length > 0 ? JSON.stringify(edited) : null;
};

import type { PlaygroundExecutionProject } from './playground-compiler';

export interface StagedPreviewProject {
  snapshot: string;
  release(): void;
}

/** Blob URLs transfer assets without encoding large uploads into session storage. */
export const stagePreviewProject = (project: PlaygroundExecutionProject): StagedPreviewProject => {
  const urls: string[] = [];

  const release = (): void => {
    for (const url of urls.splice(0)) {
      URL.revokeObjectURL(url);
    }
  };

  try {
    const assets = Object.fromEntries(
      Object.entries(project.assets).map(([path, blob]) => {
        const url = URL.createObjectURL(blob);
        urls.push(url);

        return [path, url];
      }),
    );

    return {
      snapshot: JSON.stringify({
        version: 1,
        entryPath: project.entryPath,
        modules: project.modules,
        assets,
        sourceBaseUrl: project.sourceBaseUrl,
        workers: project.workers,
      }),
      release,
    };
  } catch (error) {
    release();

    throw error;
  }
};
