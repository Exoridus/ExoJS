export type ProjectErrorCode = 'invalid' | 'conflict' | 'quota' | 'unavailable' | 'blocked' | 'corrupt' | 'schema' | 'archive';

/** A recoverable project failure; the caller keeps its current working copy. */
export class ProjectError extends Error {
  readonly code: ProjectErrorCode;
  readonly projectId?: string;

  constructor(code: ProjectErrorCode, message: string, options: { cause?: unknown; projectId?: string } = {}) {
    super(message, { cause: options.cause });
    this.name = 'ProjectError';
    this.code = code;
    this.projectId = options.projectId;
  }
}
