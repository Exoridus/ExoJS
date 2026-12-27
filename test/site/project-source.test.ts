// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import * as exampleStore from '../../site/src/lib/example-store';
import { playgroundDraftKey, playgroundDrafts } from '../../site/src/lib/playground-drafts';
import { ProjectError } from '../../site/src/lib/project-errors';
import { projectDigest } from '../../site/src/lib/project-files';
import { discardProjectSession, type ProjectSession } from '../../site/src/lib/project-session';
import { loadExampleProjectSession } from '../../site/src/lib/project-source';
import { playgroundProjects } from '../../site/src/lib/project-store';
import type { Example } from '../../site/src/lib/types';

const example: Example = {
  slug: 'tide',
  path: 'spatial/tide.js',
  title: 'Tide',
  description: '',
  section: 'spatial',
  backend: 'core',
  language: 'typescript',
};
const SOURCE = 'export const tide = 1;\n';
const sessions: ProjectSession[] = [];

const open = async (): Promise<ProjectSession> => {
  const session = await loadExampleProjectSession(example, 'current');
  sessions.push(session);

  return session;
};

beforeEach(() => {
  vi.spyOn(exampleStore, 'loadExampleSource').mockResolvedValue(SOURCE);
  vi.spyOn(playgroundProjects, 'load').mockResolvedValue(null);
  vi.spyOn(playgroundProjects, 'save').mockImplementation(async project => ({ ...project, revision: project.revision + 1 }));
});

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    await discardProjectSession(session.getSnapshot().project.id);
  }

  vi.restoreAllMocks();
});

it('opens an example without storing it and notes what it was shipped with', async () => {
  const { project, status, error } = (await open()).getSnapshot();
  expect({ status, error, revision: project.revision }).toEqual({ status: 'pristine', error: null, revision: 0 });
  expect(project.origin?.digest).toBe(await projectDigest(project));
  expect(playgroundProjects.save).not.toHaveBeenCalled();
});

it('says when stored edits could not be read instead of passing the original off as them', async () => {
  vi.mocked(playgroundProjects.load).mockRejectedValue(new ProjectError('unavailable', 'The connection was lost.'));
  const { status, error } = (await open()).getSnapshot();
  expect(status).toBe('pristine');
  expect(error).toMatch(/could not be read.*This is the original.*The connection was lost/);
});

it('stores a session draft at once, with the digest of the original and not of the draft', async () => {
  const original = (await open()).getSnapshot().project;
  await discardProjectSession(original.id);
  vi.spyOn(playgroundDrafts, 'load').mockImplementation(key =>
    key === playgroundDraftKey('current', 'spatial/tide.ts') ? { entry: 'export const mine = 2;\n', helpers: {} } : null,
  );
  const session = await open();
  expect(await session.flush()).toBe(true);
  const { project, status } = session.getSnapshot();
  expect(status).toBe('saved');
  expect(project.origin?.digest).toBe(original.origin?.digest);
  expect(await projectDigest(project)).not.toBe(original.origin?.digest);
});
