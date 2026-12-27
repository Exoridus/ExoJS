import { ProjectError } from './project-errors';
import { playgroundProjects } from './project-store';
import type { PlaygroundProject } from './project-types';

/** `pristine` is an example nobody has changed yet: there is nothing to save, and nothing to lose. */
export type ProjectSaveState = 'pristine' | 'saving' | 'saved' | 'unsaved' | 'conflict';

export interface ProjectSessionSnapshot {
  project: PlaygroundProject;
  status: ProjectSaveState;
  error: string | null;
}

export interface ProjectSessionOptions {
  /** The project stays in memory until its first change of content. */
  pristine?: boolean;
  /** Something to tell the visitor from the start. */
  error?: string | null;
}

const sessions = new Map<string, ProjectSession>();

const isSettled = (status: ProjectSaveState): boolean => status === 'saved' || status === 'pristine';

/** Compares what a person changes on purpose. Tabs, cursors and layout are not part of it. */
const sameContent = (left: PlaygroundProject, right: PlaygroundProject): boolean => {
  if (left.name !== right.name || left.entryPath !== right.entryPath || left.folders.join('\n') !== right.folders.join('\n')) {
    return false;
  }

  if (left.files === right.files) {
    return true;
  }

  const paths = Object.keys(right.files);

  return (
    paths.length === Object.keys(left.files).length &&
    paths.every(path => {
      const before = left.files[path];
      const after = right.files[path];

      // A replaced asset can have the size of the old one, so only the same object counts as unchanged.
      return (
        before === after ||
        (before?.kind === 'text' && after.kind === 'text' && before.content === after.content) ||
        (before?.kind === 'asset' && after.kind === 'asset' && before.blob === after.blob)
      );
    })
  );
};

/** Blobs are immutable, and keeping them tells an untouched asset from a replaced one. */
const copyFiles = (files: PlaygroundProject['files']): PlaygroundProject['files'] =>
  Object.fromEntries(Object.entries(files).map(([path, file]) => [path, { ...file }]));

const workingCopy = ({ files, ...project }: PlaygroundProject, previous?: PlaygroundProject): PlaygroundProject => {
  const copy = { ...structuredClone(project), files: files === previous?.files ? files : copyFiles(files) };

  if (!previous) {
    return copy;
  }

  return {
    ...copy,
    folders: project.folders === previous.folders ? previous.folders : copy.folders,
    openFiles: project.openFiles === previous.openFiles ? previous.openFiles : copy.openFiles,
    viewStates: project.viewStates === previous.viewStates ? previous.viewStates : copy.viewStates,
    preferences: project.preferences === previous.preferences ? previous.preferences : copy.preferences,
    engine: project.engine === previous.engine ? previous.engine : copy.engine,
    origin: project.origin === previous.origin ? previous.origin : copy.origin,
  };
};

/** Owns a working copy until it is committed or explicitly discarded, including while no editor is mounted. */
export class ProjectSession {
  private snapshot: ProjectSessionSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  /** What an example looked like when it was opened, as long as nothing of it is stored. */
  private readonly original: PlaygroundProject | null;
  private revision: number;
  private owners = 1;
  private pending = false;
  private retired = false;
  private externalGeneration = 0;
  private inFlight: Promise<boolean> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** Prefer acquireProjectSession so reopening a project reuses any unsaved working copy. */
  public constructor(project: PlaygroundProject, { pristine = false, error = null }: ProjectSessionOptions = {}) {
    if (sessions.has(project.id)) {
      throw new ProjectError('invalid', 'This project already has a working session. Reopen the existing session instead.');
    }

    this.revision = project.revision;
    this.snapshot = { project: workingCopy(project), status: project.revision ? 'saved' : 'pristine', error };
    this.original = pristine ? this.snapshot.project : null;
    sessions.set(project.id, this);
    this.unsubscribe = playgroundProjects.subscribe(change => {
      if (
        !this.retired &&
        this.snapshot.status !== 'pristine' &&
        change.external &&
        (change.type === 'invalidated' || change.id === this.snapshot.project.id) &&
        !(change.type === 'saved' && change.revision !== undefined && change.revision <= this.revision)
      ) {
        this.externalGeneration++;
        this.clearTimer();
        this.publish({
          ...this.snapshot,
          status: 'conflict',
          error: 'This project changed in another tab. Reload the saved version or keep your edits as a copy.',
        });
      }
    });

    if (!project.revision && !pristine) {
      this.pending = true;
      this.snapshot = { ...this.snapshot, status: 'saving' };
      this.update(project);
    }
  }

  public getSnapshot = (): ProjectSessionSnapshot => this.snapshot;

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  };

  /** Attaches another editor without replacing a dirty or conflicted working copy. */
  public retain(project: PlaygroundProject): void {
    if (this.retired) {
      throw new ProjectError('unavailable', 'This project session has been closed.');
    }

    this.owners++;

    if (this.snapshot.status === 'saved' && project.revision > this.revision) {
      this.revision = project.revision;
      this.publish({ project: structuredClone(project), status: 'saved', error: null });
    }
  }

  private publish(snapshot: ProjectSessionSnapshot): void {
    this.snapshot = snapshot;

    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A view subscriber cannot interrupt persistence of the working copy.
      }
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  public update = (project: PlaygroundProject): void => {
    if (this.retired || project.id !== this.snapshot.project.id) {
      return;
    }

    if (this.original && this.revision === 0 && !this.inFlight && sameContent(this.original, project)) {
      this.clearTimer();
      this.pending = false;
      this.publish({
        project: { ...workingCopy(project, this.snapshot.project), revision: 0 },
        status: 'pristine',
        error: this.snapshot.status === 'pristine' ? this.snapshot.error : null,
      });

      return;
    }

    this.pending = true;
    const conflict = this.snapshot.status === 'conflict';
    this.publish({
      project: { ...workingCopy(project, this.snapshot.project), revision: this.revision },
      status: conflict ? 'conflict' : 'saving',
      error: conflict ? this.snapshot.error : null,
    });
    this.clearTimer();

    if (!conflict) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.flush();
      }, 200);
    }
  };

  public flush = (): Promise<boolean> => {
    this.clearTimer();

    if (this.retired) {
      return Promise.resolve(true);
    }

    if (this.inFlight) {
      return this.inFlight;
    }

    if (this.snapshot.status === 'conflict') {
      return Promise.resolve(false);
    }

    this.inFlight = this.savePending().then(saved => {
      this.inFlight = null;

      // An edit can arrive after the loop drains but before this continuation runs.
      if (saved && this.pending && !this.retired) {
        return this.flush();
      }

      this.retireIfSaved();

      return saved;
    });

    return this.inFlight;
  };

  private async savePending(): Promise<boolean> {
    while (this.pending && !this.retired) {
      if (this.snapshot.status === 'conflict') {
        return false;
      }

      this.pending = false;
      const project = this.snapshot.project;
      const generation = this.externalGeneration;

      try {
        const saved = await playgroundProjects.save(project, this.revision);

        if (this.retired) {
          return true;
        }

        this.revision = saved.revision;

        if (generation !== this.externalGeneration) {
          this.pending = true;
          this.publish({ ...this.snapshot, project: { ...this.snapshot.project, revision: saved.revision }, status: 'conflict' });

          return false;
        }

        this.publish({
          project: { ...this.snapshot.project, revision: saved.revision, createdAt: saved.createdAt, updatedAt: saved.updatedAt },
          status: this.pending ? 'saving' : 'saved',
          error: null,
        });
      } catch (error) {
        if (this.retired) {
          return true;
        }

        this.pending = true;
        this.publish({
          ...this.snapshot,
          status:
            generation !== this.externalGeneration || (error instanceof ProjectError && error.code === 'conflict') ? 'conflict' : 'unsaved',
          error: error instanceof Error ? error.message : String(error),
        });

        return false;
      }
    }

    return isSettled(this.snapshot.status) || this.retired;
  }

  private retireIfSaved(): void {
    if (this.owners === 0 && !this.pending && !this.inFlight && isSettled(this.snapshot.status)) {
      this.retire();
    }
  }

  private retire(): void {
    this.retired = true;
    this.clearTimer();
    this.unsubscribe();
    this.listeners.clear();

    if (sessions.get(this.snapshot.project.id) === this) {
      sessions.delete(this.snapshot.project.id);
    }
  }

  /** Releases a mounted editor; a failed save retains both the buffer and its reload warning. */
  public dispose(): void {
    if (this.owners === 0 || this.retired) {
      return;
    }

    this.owners--;

    if (this.owners === 0) {
      this.listeners.clear();
      void this.flush();
    }
  }

  /** Explicit discard waits for an already-started transaction before the caller reloads saved data. */
  public async discard(): Promise<void> {
    this.pending = false;
    this.retire();
    await this.inFlight;
  }
}

export const acquireProjectSession = (project: PlaygroundProject, options?: ProjectSessionOptions): ProjectSession => {
  const existing = sessions.get(project.id);

  if (existing) {
    existing.retain(project);

    return existing;
  }

  return new ProjectSession(project, options);
};

/** Holds the live working copy across storage, promise and editor-mount boundaries. */
export const acquireStoredProjectSession = async (id: string, signal?: AbortSignal): Promise<ProjectSession | null> => {
  signal?.throwIfAborted();
  const existing = sessions.get(id);

  if (existing) {
    existing.retain(existing.getSnapshot().project);

    return existing;
  }

  const stored = await playgroundProjects.load(id);
  signal?.throwIfAborted();

  return stored ? acquireProjectSession(stored) : null;
};

export const releaseProjectSession = (session: ProjectSession): void => session.dispose();

export const discardProjectSession = async (id: string): Promise<void> => {
  await sessions.get(id)?.discard();
};

export const getRetainedProject = (id: string): PlaygroundProject | null => {
  const project = sessions.get(id)?.getSnapshot().project;

  return project ? structuredClone(project) : null;
};

/** Working copies whose changes could not be saved. */
export const getRetainedProjects = (): PlaygroundProject[] =>
  [...sessions.values()]
    .filter(session => ['unsaved', 'conflict'].includes(session.getSnapshot().status))
    .map(session => structuredClone(session.getSnapshot().project));

export const flushProjectSessions = async (): Promise<boolean> => {
  const results = await Promise.all([...sessions.values()].map(session => session.flush()));

  return results.every(Boolean);
};

export const hasUnsavedProjects = (): boolean => [...sessions.values()].some(session => !isSettled(session.getSnapshot().status));
