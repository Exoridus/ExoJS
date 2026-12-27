import type { PlaygroundDraft } from './playground-drafts';
import { ProjectError, type ProjectErrorCode } from './project-errors';
import { createProject, validateProject } from './project-files';
import type { PlaygroundProject, ProjectEngine, ProjectFile, ProjectSummary } from './project-types';
import { channelStorageKey } from './site-build-info';
import { buildPublicUrl } from './url-builder';

export interface ProjectListResult {
  projects: ProjectSummary[];
  issues: { id: string; code: ProjectErrorCode; message: string }[];
}

export interface ProjectChange {
  type: 'saved' | 'deleted' | 'invalidated';
  id?: string;
  revision?: number;
  external: boolean;
}

export interface ProjectMigrationResult {
  created: string[];
  skipped: number;
  issues: { key: string; message: string }[];
}

export interface ProjectStore {
  list(): Promise<ProjectListResult>;
  load(id: string): Promise<PlaygroundProject | null>;
  save(project: PlaygroundProject, expectedRevision?: number): Promise<PlaygroundProject>;
  remove(id: string, expectedRevision: number): Promise<void>;
  migrateDrafts(drafts: readonly (readonly [string, PlaygroundDraft])[]): Promise<ProjectMigrationResult>;
  subscribe(listener: (change: ProjectChange) => void): () => void;
  dispose(): void;
}

export interface ProjectStoreOptions {
  indexedDB?: IDBFactory | (() => IDBFactory);
  databaseName?: string;
  broadcast?: boolean;
}

const storageError = (error: unknown): ProjectError => {
  if (error instanceof ProjectError) {
    return error;
  }

  const name = error instanceof Error ? error.name : '';

  if (name === 'QuotaExceededError') {
    return new ProjectError(
      'quota',
      'Browser storage is full. Your current edits are still open; export the project before closing this page.',
      { cause: error },
    );
  }

  if (name === 'VersionError') {
    return new ProjectError(
      'schema',
      'These projects were saved by a newer Playground. Reload an updated version; stored projects have not been changed.',
      { cause: error },
    );
  }

  return new ProjectError(
    'unavailable',
    'Projects could not be saved in this browser. Your current edits are still open; export the project to keep them.',
    { cause: error },
  );
};

const persistedProject = (value: unknown, id: string): PlaygroundProject => {
  try {
    validateProject(value);

    return value;
  } catch (error) {
    throw new ProjectError(
      error instanceof ProjectError && error.code === 'schema' ? 'schema' : 'corrupt',
      `Project ${id} could not be read. Its stored data has been preserved.`,
      { cause: error, projectId: id },
    );
  }
};

/**
 * WebKit deletes the files behind a record's blobs when the record is replaced, even when the replacement holds the same
 * blobs. Bytes in memory survive the next save.
 */
const detachAssets = async (project: PlaygroundProject): Promise<{ project: PlaygroundProject; lost: string[] }> => {
  const lost: string[] = [];
  const files = await Promise.all(
    Object.entries(project.files).map(async ([path, file]): Promise<[string, ProjectFile]> => {
      if (file.kind === 'text') {
        return [path, file];
      }

      try {
        return [path, { ...file, blob: new Blob([await file.blob.arrayBuffer()], { type: file.blob.type }) }];
      } catch {
        // One lost asset must not lock the sources of its project away.
        lost.push(path);

        return [path, file];
      }
    }),
  );

  return { project: { ...project, files: Object.fromEntries(files) }, lost };
};

/** Resources that examples share belong to the site, so a lost copy can be fetched again. */
const shippedResource = async (path: string): Promise<Blob | null> => {
  if (!path.startsWith('public/vendor/')) {
    return null;
  }

  try {
    const response = await fetch(buildPublicUrl(path.slice('public/'.length)), { signal: AbortSignal.timeout(15_000) });

    return response.ok ? await response.blob() : null;
  } catch {
    return null;
  }
};

interface TransactionContext<T> {
  transaction: IDBTransaction;
  result(value: T): void;
  success<V>(request: IDBRequest<V>, callback: (value: V) => void): void;
}

/** Request success precedes transaction commit; only the latter acknowledges durability. */
const transact = <T>(
  database: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  start: (context: TransactionContext<T>) => void,
): Promise<T> =>
  new Promise((resolve, reject) => {
    let transaction: IDBTransaction;

    try {
      transaction = database.transaction(stores, mode);
    } catch (error) {
      reject(storageError(error));

      return;
    }

    let value: T;
    let failure: unknown;

    const guard = (callback: () => void): void => {
      try {
        callback();
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };

    transaction.oncomplete = () => resolve(value);
    transaction.onabort = () => reject(storageError(failure ?? transaction.error));

    transaction.onerror = () => {
      failure ??= transaction.error;
    };

    guard(() =>
      start({
        transaction,
        result: result => {
          value = result;
        },
        success: (request, callback) => {
          request.onsuccess = () => guard(() => callback(request.result));
        },
      }),
    );
  });

const recoveryProject = (key: string, draft: PlaygroundDraft): PlaygroundProject => {
  let identity: unknown;

  try {
    identity = JSON.parse(key);
  } catch {
    throw new ProjectError('invalid', 'The session draft has an unknown source identity. The original draft has been kept.');
  }

  if (!Array.isArray(identity) || !identity.every(part => typeof part === 'string') || (identity.length !== 2 && identity.length !== 4)) {
    throw new ProjectError('invalid', 'The session draft has an unsupported source identity. The original draft has been kept.');
  }

  const entryPath = identity.at(-1)!;
  const engine: ProjectEngine =
    identity.length === 4
      ? { versionId: identity[0], packageVersion: identity[1], sourceSha: identity[2] }
      : { versionId: identity[0], packageVersion: identity[0] === 'current' ? '' : identity[0], sourceSha: '' };
  const files: Record<string, ProjectFile> = { [entryPath]: { kind: 'text', content: draft.entry } };

  for (const [path, helper] of Object.entries(draft.helpers)) {
    files[path] = { kind: 'text', content: helper.source };
  }

  return createProject({
    name: `Recovered ${entryPath.split('/').at(-1) ?? 'draft'}`,
    engine,
    entryPath,
    files,
    origin: { examplePath: entryPath, draftKey: key },
  });
};

/** Browser-owned projects are never evicted or replaced to recover from a storage failure. */
export const createProjectStore = (options: ProjectStoreOptions = {}): ProjectStore => {
  const databaseName = options.databaseName ?? channelStorageKey('playground-projects');
  const listeners = new Set<(change: ProjectChange) => void>();
  const source = crypto.randomUUID();
  let connection: IDBDatabase | null = null;
  let opening: Promise<IDBDatabase> | null = null;
  let disposed = false;
  let channel: BroadcastChannel | null = null;

  const emit = (change: ProjectChange): void => {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch {
        // A subscriber cannot change the outcome of an already committed write.
      }
    }

    if (!change.external) {
      try {
        channel?.postMessage({ ...change, source });
      } catch {
        // Revision checks remain authoritative when tab notifications are unavailable.
      }
    }
  };

  if (options.broadcast !== false && typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(databaseName);

      channel.onmessage = (event: MessageEvent<unknown>) => {
        const data = event.data as (Partial<ProjectChange> & { source?: unknown }) | null;

        if (
          data &&
          typeof data === 'object' &&
          data.source !== source &&
          ['saved', 'deleted', 'invalidated'].includes(String(data.type)) &&
          (data.id === undefined || typeof data.id === 'string')
        ) {
          emit({ type: data.type!, id: data.id, revision: data.revision, external: true });
        }
      };
    } catch {
      // Restricted contexts can still save with IndexedDB and revision checks.
    }
  }

  const open = async (): Promise<IDBDatabase> => {
    if (disposed) {
      throw new ProjectError('unavailable', 'The project store has been closed.');
    }

    if (connection) {
      return connection;
    }

    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      let abandoned = false;

      try {
        const factory = typeof options.indexedDB === 'function' ? options.indexedDB() : (options.indexedDB ?? globalThis.indexedDB);

        if (!factory) {
          throw new Error('IndexedDB is unavailable.');
        }

        request = factory.open(databaseName, 1);
      } catch (error) {
        reject(storageError(error));

        return;
      }

      request.onupgradeneeded = event => {
        if (event.oldVersion === 0) {
          request.result.createObjectStore('projects', { keyPath: 'id' });
          request.result.createObjectStore('migrations', { keyPath: 'id' });
        }
      };

      request.onblocked = () => {
        abandoned = true;
        reject(new ProjectError('blocked', 'Another Playground tab is blocking project storage. Close or reload that tab, then retry.'));
      };

      request.onerror = () => reject(storageError(request.error));

      request.onsuccess = () => {
        const database = request.result;

        if (abandoned || disposed) {
          database.close();

          if (disposed) {
            reject(new ProjectError('unavailable', 'The project store has been closed.'));
          }

          return;
        }

        if (!database.objectStoreNames.contains('projects') || !database.objectStoreNames.contains('migrations')) {
          database.close();
          reject(new ProjectError('schema', 'Project storage has an unsupported schema. Its contents have been preserved.'));

          return;
        }

        connection = database;

        database.onversionchange = () => {
          database.close();
          connection = null;
          opening = null;
          emit({ type: 'invalidated', external: true });
        };

        database.onclose = () => {
          if (connection === database) {
            connection = null;
            opening = null;
          }
        };

        resolve(database);
      };
    });

    const attempt = opening;

    try {
      return await attempt;
    } catch (error) {
      if (opening === attempt) {
        opening = null;
      }

      throw storageError(error);
    }
  };

  return {
    async list(): Promise<ProjectListResult> {
      const database = await open();

      return transact<ProjectListResult>(database, ['projects'], 'readonly', ({ transaction, success, result }) => {
        const listed: ProjectListResult = { projects: [], issues: [] };
        success(transaction.objectStore('projects').openCursor(), cursor => {
          if (!cursor) {
            listed.projects.sort((left, right) => right.updatedAt - left.updatedAt || left.name.localeCompare(right.name));
            result(listed);

            return;
          }

          const record: unknown = cursor.value;
          const id = typeof record === 'object' && record !== null && 'id' in record ? String(record.id) : 'unknown';

          try {
            const project = persistedProject(record, id);
            listed.projects.push({
              id: project.id,
              name: project.name,
              updatedAt: project.updatedAt,
              engine: {
                versionId: project.engine.versionId,
                packageVersion: project.engine.packageVersion,
                sourceSha: project.engine.sourceSha,
              },
            });
          } catch (error) {
            const failure = storageError(error);
            listed.issues.push({ id, code: failure.code, message: failure.message });
          }

          cursor.continue();
        });
      });
    },
    async load(id): Promise<PlaygroundProject | null> {
      const database = await open();

      const read = async (): Promise<Awaited<ReturnType<typeof detachAssets>> | null> => {
        const value = await transact<unknown>(database, ['projects'], 'readonly', ({ transaction, success, result }) => {
          success(transaction.objectStore('projects').get(id) as IDBRequest<unknown>, result);
        });

        return value === undefined ? null : detachAssets(persistedProject(value, id));
      };

      let loaded = await read();

      // Another tab may have replaced the record between reading it and reading its assets.
      if (loaded?.lost.length) {
        loaded = await read();
      }

      if (!loaded) {
        return null;
      }

      for (const path of loaded.lost) {
        const blob = await shippedResource(path);

        if (blob) {
          loaded.project.files[path] = { kind: 'asset', blob };
        }
      }

      return loaded.project;
    },
    async save(project, expectedRevision = project.revision): Promise<PlaygroundProject> {
      validateProject(project);
      const snapshot = structuredClone(project);
      const database = await open();
      const saved = await transact<PlaygroundProject>(database, ['projects'], 'readwrite', ({ transaction, success, result }) => {
        const projects = transaction.objectStore('projects');
        success(projects.get(snapshot.id) as IDBRequest<unknown>, current => {
          const existing = current === undefined ? null : persistedProject(current, snapshot.id);

          if (
            !Number.isSafeInteger(expectedRevision) ||
            expectedRevision < 0 ||
            (existing?.revision ?? 0) !== expectedRevision ||
            (!existing && expectedRevision !== 0)
          ) {
            throw new ProjectError(
              'conflict',
              'This project changed in another tab. Keep your edits as a copy or reload the saved project.',
              { projectId: snapshot.id },
            );
          }

          snapshot.revision = expectedRevision + 1;
          snapshot.createdAt = existing?.createdAt ?? snapshot.createdAt;
          snapshot.updatedAt = Math.max(Date.now(), (existing?.updatedAt ?? 0) + 1);
          projects.put(snapshot);
          result(snapshot);
        });
      });
      emit({ type: 'saved', id: saved.id, revision: saved.revision, external: false });

      return saved;
    },
    async remove(id, expectedRevision): Promise<void> {
      const database = await open();
      await transact<void>(database, ['projects'], 'readwrite', ({ transaction, success, result }) => {
        const projects = transaction.objectStore('projects');
        success(projects.get(id) as IDBRequest<unknown>, current => {
          if (current === undefined || persistedProject(current, id).revision !== expectedRevision) {
            throw new ProjectError(
              'conflict',
              'This project changed or was deleted in another tab. Reload the project list before deleting it.',
              { projectId: id },
            );
          }

          projects.delete(id);
          result();
        });
      });
      emit({ type: 'deleted', id, external: false });
    },
    async migrateDrafts(drafts): Promise<ProjectMigrationResult> {
      const snapshot = structuredClone(drafts);
      const migrated: ProjectMigrationResult = { created: [], skipped: 0, issues: [] };

      for (const [key, draft] of snapshot) {
        try {
          const project = recoveryProject(key, draft);
          const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([key, draft])));
          const id = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
          const database = await open();
          const created = await transact<boolean>(database, ['projects', 'migrations'], 'readwrite', ({ transaction, success, result }) => {
            const migrations = transaction.objectStore('migrations');
            success(migrations.get(id) as IDBRequest<unknown>, existing => {
              if (existing !== undefined) {
                result(false);

                return;
              }

              project.revision = 1;
              transaction.objectStore('projects').add(project);
              migrations.add({ id, sourceKey: key, projectId: project.id });
              result(true);
            });
          });

          if (created) {
            migrated.created.push(project.id);
            emit({ type: 'saved', id: project.id, revision: 1, external: false });
          } else {
            migrated.skipped++;
          }
        } catch (error) {
          migrated.issues.push({ key, message: error instanceof Error ? error.message : String(error) });
        }
      }

      return migrated;
    },
    subscribe(listener): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      disposed = true;
      connection?.close();
      connection = null;
      channel?.close();
      channel = null;
      listeners.clear();
    },
  };
};

export const playgroundProjects = createProjectStore();
