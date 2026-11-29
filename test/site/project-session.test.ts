// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

import { ProjectError } from '../../site/src/lib/project-errors';
import { createProject } from '../../site/src/lib/project-files';
import {
  acquireProjectSession,
  discardProjectSession,
  flushProjectSessions,
  getRetainedProject,
  getRetainedProjects,
  hasUnsavedProjects,
  type ProjectSession,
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

const acquire = (project = fixture()): ProjectSession => {
  const session = acquireProjectSession(project);
  sessions.push(session);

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
