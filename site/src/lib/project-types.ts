/** The portable, versioned source of a Playground project. */
export interface PlaygroundProject {
  schemaVersion: 1;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  engine: ProjectEngine;
  entryPath: string;
  files: Record<string, ProjectFile>;
  folders: string[];
  activeFile: string;
  openFiles: string[];
  viewStates: Record<string, unknown>;
  preferences: ProjectPreferences;
  /** `digest` identifies the content the example was shipped with. */
  origin?: { examplePath: string; draftKey?: string; digest?: string };
}

export interface ProjectEngine {
  versionId: string;
  packageVersion: string;
  sourceSha: string;
}

export type ProjectSummary = Pick<PlaygroundProject, 'id' | 'name' | 'updatedAt' | 'engine'>;

export type ProjectFile =
  | { kind: 'text'; content: string; ownership?: 'editable' | 'generated' | 'version' }
  | { kind: 'asset'; blob: Blob };

export interface ProjectPreferences {
  autoRun?: boolean;
  explorerOpen?: boolean;
  layout?: 'split' | 'stacked';
  order?: 'preview-first' | 'editor-first';
  splitPercent?: number;
  previewZoom?: number;
  previewWidth?: number;
  previewHeight?: number;
}

export interface ProjectLimits {
  maxFiles: number;
  maxFolders: number;
  maxFileBytes: number;
  maxBytes: number;
  maxPathLength: number;
}

export const PROJECT_LIMITS: Readonly<ProjectLimits> = {
  maxFiles: 512,
  maxFolders: 256,
  maxFileBytes: 32 * 1024 * 1024,
  maxBytes: 100 * 1024 * 1024,
  maxPathLength: 240,
};
