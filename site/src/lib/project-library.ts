import { getExampleByPath, hasExamplesFor, loadExamples } from './example-store';
import { projectDigest } from './project-files';
import { EXAMPLE_COPY_PREFIX, shippedExampleDigest } from './project-source';
import { playgroundProjects, type ProjectListResult } from './project-store';
import type { PlaygroundProject, ProjectSummary } from './project-types';

/** Verdicts for stored revisions, so that a longer visit reads and compares each of them once. */
const verdicts = new Map<string, boolean>();

const isUnchanged = async (project: PlaygroundProject): Promise<boolean> => {
  const digest = await projectDigest(project);

  if (project.origin?.digest) {
    return digest === project.origin.digest;
  }

  // Earlier builds saved every example they opened and did not note its original.
  if (!hasExamplesFor('current')) {
    await loadExamples('current');

    if (!hasExamplesFor('current')) {
      throw new Error('The examples to compare with are unavailable.');
    }
  }

  const example = project.origin && getExampleByPath('current', project.origin.examplePath);

  return example ? digest === (await shippedExampleDigest(example)) : false;
};

const isOwnWork = async ({ id, updatedAt }: ProjectSummary): Promise<boolean> => {
  if (!id.startsWith(EXAMPLE_COPY_PREFIX)) {
    return true;
  }

  const key = `${id}:${updatedAt}`;
  const known = verdicts.get(key);

  if (known !== undefined) {
    return known;
  }

  try {
    const project = await playgroundProjects.load(id);
    const own = project !== null && !(await isUnchanged(project));
    verdicts.set(key, own);

    return own;
  } catch {
    // Without proof that it is untouched, a stored project stays within reach.
    return true;
  }
};

/** The saved projects that hold somebody's own work: created or imported ones, and examples whose content was changed. */
export const listSavedWork = async (): Promise<ProjectListResult> => {
  const { projects, issues } = await playgroundProjects.list();
  const own = await Promise.all(projects.map(isOwnWork));

  return { projects: projects.filter((_, index) => own[index]), issues };
};
