// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

import { ProjectError } from '../../site/src/lib/project-errors';
import { createProject } from '../../site/src/lib/project-files';
import {
  acquireProjectSession,
  acquireStoredProjectSession,
  discardProjectSession,
  flushProjectSessions,
  getRetainedProject,
  getRetainedProjects,
  hasUnsavedProjects,
  type ProjectSession,
  type ProjectSessionOptions,
  releaseProjectSession,
} from '../../site/src/lib/project-session';
import { playgroundProjects, type ProjectChange } from '../../site/src/lib/project-store';
import type { PlaygroundProject } from '../../site/src/lib/project-types';

const sessions: ProjectSession[] = [];
const finishPending: Array<() => void> = [];
const fixture = (revision = 1) => ({
  ...createProject({
    name: 'Keep my work',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'sha' },
    entryPath: 'main.ts',
    files: { 'main.ts': { kind: 'text', content: 'const precious = 7;' } },
  }),
  revision,
});

const acquire = (project = fixture(), options?: ProjectSessionOptions): ProjectSession => {
  const session = acquireProjectSession(project, options);
  sessions.push(session);

  return session;
};

const acquireStored = async (id: string, signal?: AbortSignal): Promise<ProjectSession | null> => {
  const session = await acquireStoredProjectSession(id, signal);

  if (session) {
    sessions.push(session);
  }

  return session;
};

const deferred = () => {
  let resolve!: (value: PlaygroundProject) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<PlaygroundProject>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  finishPending.push(() => reject(new Error('Test cleanup.')));

  return { promise, resolve, reject };
};

afterEach(async () => {
  for (const finish of finishPending.splice(0)) {
    finish();
  }

  for (const session of sessions.splice(0)) {
    await discardProjectSession(session.getSnapshot().project.id);
  }

  vi.restoreAllMocks();
});

it('retains unsaved buffers and reload warnings after a failed save during unmount', async () => {
  vi.spyOn(playgroundProjects, 'save').mockRejectedValue(new ProjectError('quota', 'Storage is full.'));
  const project = fixture(0);
  const session = acquire(project);
  releaseProjectSession(session);
  await session.flush();
  expect(session.getSnapshot().status).toBe('unsaved');
  expect(hasUnsavedProjects()).toBe(true);
  expect(getRetainedProjects().map(item => item.id)).toContain(project.id);
  expect(await flushProjectSessions()).toBe(false);
  const retained = getRetainedProject(project.id)!;
  retained.name = 'Caller mutation';
  expect(getRetainedProject(project.id)?.name).toBe('Keep my work');
  expect(acquire({ ...project, name: 'Older durable state' })).toBe(session);
  expect(session.getSnapshot().project.name).toBe('Keep my work');
});

it('saves edits arriving during a write using the committed revision and retains the newest buffer', async () => {
  const first = deferred();
  vi.spyOn(playgroundProjects, 'save')
    .mockReturnValueOnce(first.promise)
    .mockImplementation(async (project, expectedRevision = project.revision) => ({
      ...structuredClone(project),
      revision: expectedRevision + 1,
    }));
  const session = acquire();
  session.update({ ...session.getSnapshot().project, name: 'First edit' });
  const flushing = session.flush();
  session.update({ ...session.getSnapshot().project, name: 'Newer edit' });
  first.resolve({ ...session.getSnapshot().project, name: 'First edit', revision: 2 });
  expect(await flushing).toBe(true);
  expect(session.getSnapshot()).toMatchObject({ project: { name: 'Newer edit', revision: 3 }, status: 'saved' });
  expect(hasUnsavedProjects()).toBe(false);
});

it('preserves unchanged editor graph references during metadata edits and durable acknowledgments', async () => {
  vi.spyOn(playgroundProjects, 'save').mockImplementation(async (project, expectedRevision = project.revision) => ({
    ...structuredClone(project),
    revision: expectedRevision + 1,
    updatedAt: project.updatedAt + 100,
  }));
  const session = acquire();
  const before = session.getSnapshot().project;
  session.update({ ...before, name: 'Renamed project' });
  const pending = session.getSnapshot().project;
  expect(pending.files).toBe(before.files);
  expect(pending.viewStates).toBe(before.viewStates);
  expect(await session.flush()).toBe(true);
  const saved = session.getSnapshot().project;
  expect(saved.files).toBe(before.files);
  expect(saved.folders).toBe(before.folders);
  expect(saved.openFiles).toBe(before.openFiles);
  expect(saved.viewStates).toBe(before.viewStates);
  expect(saved.revision).toBe(2);
  expect(saved.updatedAt).toBe(before.updatedAt + 100);
});

it('flushes an edit queued between a completed write and its promise continuation', async () => {
  vi.spyOn(playgroundProjects, 'save').mockImplementation(async (project, expectedRevision = project.revision) => ({
    ...structuredClone(project),
    revision: expectedRevision + 1,
  }));
  const session = acquire();
  let queued = false;
  session.subscribe(() => {
    if (!queued && session.getSnapshot().status === 'saved' && session.getSnapshot().project.name === 'First edit') {
      queued = true;
      queueMicrotask(() => {
        session.update({ ...session.getSnapshot().project, name: 'Edit at completion' });
        void session.flush();
      });
    }
  });
  session.update({ ...session.getSnapshot().project, name: 'First edit' });
  expect(await session.flush()).toBe(true);
  expect(session.getSnapshot()).toMatchObject({ project: { name: 'Edit at completion', revision: 3 }, status: 'saved' });
});

it('preserves an external conflict that arrives while a local write is in flight', async () => {
  const write = deferred();
  let external!: (change: ProjectChange) => void;
  vi.spyOn(playgroundProjects, 'subscribe').mockImplementation(listener => {
    external = listener;

    return () => undefined;
  });
  vi.spyOn(playgroundProjects, 'save').mockReturnValue(write.promise);
  const session = acquire();
  session.update({ ...session.getSnapshot().project, name: 'Local edits' });
  const flushing = session.flush();
  external({ type: 'saved', id: session.getSnapshot().project.id, revision: 3, external: true });
  write.resolve({ ...session.getSnapshot().project, revision: 2 });
  expect(await flushing).toBe(false);
  expect(session.getSnapshot()).toMatchObject({ project: { name: 'Local edits' }, status: 'conflict' });
  releaseProjectSession(session);
  expect(hasUnsavedProjects()).toBe(true);
  expect(await session.flush()).toBe(false);
});

it('retains an unsaved project after a later write fails, then retries from the last committed revision', async () => {
  const first = deferred();
  vi.spyOn(playgroundProjects, 'save')
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new ProjectError('quota', 'Storage full.'))
    .mockImplementation(async (project, expectedRevision = project.revision) => ({
      ...structuredClone(project),
      revision: expectedRevision + 1,
    }));
  const session = acquire();
  session.update({ ...session.getSnapshot().project, name: 'First edit' });
  const flushing = session.flush();
  session.update({ ...session.getSnapshot().project, name: 'Latest edit' });
  first.resolve({ ...session.getSnapshot().project, name: 'First edit', revision: 2 });
  expect(await flushing).toBe(false);
  expect(session.getSnapshot()).toMatchObject({ project: { name: 'Latest edit', revision: 2 }, status: 'unsaved' });
  expect(await session.flush()).toBe(true);
  expect(session.getSnapshot()).toMatchObject({ project: { name: 'Latest edit', revision: 3 }, status: 'saved' });
});

it('does not retire a session reopened while its unmount save is still pending', async () => {
  const write = deferred();
  vi.spyOn(playgroundProjects, 'save').mockReturnValue(write.promise);
  const project = fixture();
  const session = acquire(project);
  session.update({ ...project, name: 'Pending edit' });
  releaseProjectSession(session);
  expect(acquire(project)).toBe(session);
  write.resolve({ ...session.getSnapshot().project, revision: 2 });
  expect(await session.flush()).toBe(true);
  expect(getRetainedProject(project.id)?.name).toBe('Pending edit');
  releaseProjectSession(session);
  await session.flush();
  expect(getRetainedProject(project.id)).toBeNull();
});

it('retains an acquired session through the unmount-save handoff until every owner releases it', async () => {
  const write = deferred();
  let durable = fixture();
  let firstWrite = true;
  const load = vi.spyOn(playgroundProjects, 'load').mockResolvedValue(durable);
  vi.spyOn(playgroundProjects, 'save').mockImplementation(async (project, expectedRevision = project.revision) => {
    if (expectedRevision !== durable.revision) {
      throw new ProjectError('conflict', 'The expected revision is stale.');
    }

    if (firstWrite) {
      firstWrite = false;
      durable = await write.promise;
    } else {
      durable = { ...structuredClone(project), revision: expectedRevision + 1 };
    }

    return structuredClone(durable);
  });
  const original = acquire(durable);
  original.update({ ...original.getSnapshot().project, name: 'Pending local edit' });
  releaseProjectSession(original);
  const acquisition = acquireStored(durable.id);
  write.resolve({ ...original.getSnapshot().project, revision: 2 });
  expect(await original.flush()).toBe(true);
  expect(getRetainedProject(durable.id)).toMatchObject({ name: 'Pending local edit', revision: 2 });
  const acquired = (await acquisition)!;
  expect(acquired).toBe(original);
  expect(load).not.toHaveBeenCalled();
  acquired.update({ ...acquired.getSnapshot().project, preferences: { layout: 'stacked' } });
  expect(await acquired.flush()).toBe(true);
  expect(acquired.getSnapshot()).toMatchObject({
    status: 'saved',
    project: { name: 'Pending local edit', revision: 3, preferences: { layout: 'stacked' } },
  });
  expect(durable).toMatchObject({ name: 'Pending local edit', revision: 3, preferences: { layout: 'stacked' } });
  const anotherOwner = (await acquireStored(durable.id))!;
  expect(anotherOwner).toBe(acquired);
  releaseProjectSession(acquired);
  await acquired.flush();
  expect(getRetainedProject(durable.id)?.revision).toBe(3);
  releaseProjectSession(anotherOwner);
  await anotherOwner.flush();
  expect(getRetainedProject(durable.id)).toBeNull();
  expect(hasUnsavedProjects()).toBe(false);
});

it('does not create a session when a durable load is cancelled before it completes', async () => {
  const read = deferred();
  const project = fixture(0);
  const controller = new AbortController();
  vi.spyOn(playgroundProjects, 'load').mockReturnValue(read.promise);
  const save = vi.spyOn(playgroundProjects, 'save').mockResolvedValue({ ...project, revision: 1 });
  const acquisition = acquireStored(project.id, controller.signal);
  controller.abort();
  read.resolve(project);
  await expect(acquisition).rejects.toMatchObject({ name: 'AbortError' });
  expect(getRetainedProject(project.id)).toBeNull();
  expect(hasUnsavedProjects()).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it('does not retain an extra owner for an already-aborted acquisition', async () => {
  const project = fixture();
  const session = acquire(project);
  const controller = new AbortController();
  const load = vi.spyOn(playgroundProjects, 'load').mockResolvedValue(project);
  controller.abort();
  await expect(acquireStored(project.id, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  releaseProjectSession(session);
  await session.flush();
  expect(getRetainedProject(project.id)).toBeNull();
  expect(load).not.toHaveBeenCalled();
});

it('returns no session when the durable project is missing', async () => {
  const project = fixture();
  vi.spyOn(playgroundProjects, 'load').mockResolvedValue(null);
  expect(await acquireStored(project.id)).toBeNull();
  expect(getRetainedProject(project.id)).toBeNull();
  expect(hasUnsavedProjects()).toBe(false);
});

it('releases a retained failed snapshot only after an explicit discard', async () => {
  vi.spyOn(playgroundProjects, 'save').mockRejectedValue(new ProjectError('unavailable', 'Denied.'));
  const session = acquire();
  const original = session.getSnapshot().project;
  session.update({ ...original, name: 'Unsaved edit' });
  await session.flush();
  releaseProjectSession(session);
  await discardProjectSession(original.id);
  expect(getRetainedProject(original.id)).toBeNull();
  expect(hasUnsavedProjects()).toBe(false);
  const reloaded = acquire(original);
  expect(reloaded).not.toBe(session);
  expect(reloaded.getSnapshot()).toMatchObject({ project: { name: 'Keep my work' }, status: 'saved' });
});

it('keeps an opened example out of storage until its content changes', async () => {
  const save = vi.spyOn(playgroundProjects, 'save').mockImplementation(async (project, expectedRevision = project.revision) => ({
    ...structuredClone(project),
    revision: expectedRevision + 1,
  }));
  const project = fixture(0);
  const session = acquire(project, { pristine: true });
  session.update({ ...session.getSnapshot().project, viewStates: { 'main.ts': { cursor: 4 } }, preferences: { layout: 'stacked' } });
  // An edit that is typed and taken back leaves the same text behind.
  session.update({ ...session.getSnapshot().project, files: structuredClone(session.getSnapshot().project.files) });
  expect(session.getSnapshot()).toMatchObject({ status: 'pristine', project: { revision: 0, preferences: { layout: 'stacked' } } });
  expect(await session.flush()).toBe(true);
  expect(hasUnsavedProjects()).toBe(false);
  expect(getRetainedProjects()).toEqual([]);
  expect(save).not.toHaveBeenCalled();

  session.update({ ...session.getSnapshot().project, files: { 'main.ts': { kind: 'text', content: 'const mine = 1;' } } });
  expect(session.getSnapshot().status).toBe('saving');
  expect(hasUnsavedProjects()).toBe(true);
  expect(await session.flush()).toBe(true);
  expect(session.getSnapshot()).toMatchObject({ status: 'saved', project: { revision: 1, viewStates: { 'main.ts': { cursor: 4 } } } });
  expect(save).toHaveBeenCalledTimes(1);
});

it('forgets a pristine example once nobody shows it', async () => {
  const save = vi.spyOn(playgroundProjects, 'save');
  const project = fixture(0);
  const session = acquire(project, { pristine: true });
  releaseProjectSession(session);
  await session.flush();
  expect(getRetainedProject(project.id)).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it('has no conflict to report while an example is pristine and finds it with the first edit', async () => {
  let external!: (change: ProjectChange) => void;
  vi.spyOn(playgroundProjects, 'subscribe').mockImplementation(listener => {
    external = listener;

    return () => undefined;
  });
  vi.spyOn(playgroundProjects, 'save').mockRejectedValue(new ProjectError('conflict', 'Changed in another tab.'));
  const session = acquire(fixture(0), { pristine: true });
  external({ type: 'saved', id: session.getSnapshot().project.id, revision: 1, external: true });
  expect(session.getSnapshot().status).toBe('pristine');
  session.update({ ...session.getSnapshot().project, name: 'Mine' });
  expect(await session.flush()).toBe(false);
  expect(session.getSnapshot()).toMatchObject({ status: 'conflict', project: { name: 'Mine' } });
});

it('has nothing to warn about once an edit that could not be saved is taken back', async () => {
  vi.spyOn(playgroundProjects, 'save').mockRejectedValue(new ProjectError('unavailable', 'Denied.'));
  const picture = new Blob(['ship']);
  const project = fixture(0);
  const session = acquire({ ...project, files: { ...project.files, 'ship.png': { kind: 'asset', blob: picture } } }, { pristine: true });
  const { files } = session.getSnapshot().project;

  const write = (content: string): void =>
    session.update({
      ...session.getSnapshot().project,
      files: { ...session.getSnapshot().project.files, 'main.ts': { kind: 'text', content } },
    });

  write('const mine = 1;');
  expect(await session.flush()).toBe(false);
  expect(session.getSnapshot().status).toBe('unsaved');
  expect(hasUnsavedProjects()).toBe(true);
  write(files['main.ts']!.kind === 'text' ? files['main.ts']!.content : '');
  expect(session.getSnapshot()).toMatchObject({ status: 'pristine', error: null });
  expect(hasUnsavedProjects()).toBe(false);
  expect(getRetainedProjects()).toEqual([]);
  // The same size, but not the same picture.
  session.update({
    ...session.getSnapshot().project,
    files: { ...session.getSnapshot().project.files, 'ship.png': { kind: 'asset', blob: new Blob(['phis']) } },
  });
  expect(session.getSnapshot().status).toBe('saving');
});
