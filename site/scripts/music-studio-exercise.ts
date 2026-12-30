import type { connectStudio } from './music-studio-agent.ts';

// Quarter-note positions on a new Studio project's Upright track.
export const exercise = [
  [0, 46, 1.4, 0.63],
  [0.5, 65, 0.35, 0.68],
  [1, 68, 0.6, 0.74],
  [1.75, 74, 0.2, 0.59],
  [2, 53, 1.1, 0.6],
  [2.5, 70, 0.8, 0.71],
  [3.5, 65, 0.4, 0.55],
  [4, 49, 1.6, 0.62],
  [4.5, 63, 0.35, 0.64],
  [5, 67, 0.45, 0.68],
  [5.75, 77, 0.35, 1],
  [6, 44, 1.4, 0.65],
  [6.5, 72, 0.5, 0.7],
  [7.25, 68, 0.25, 0.64],
  [8, 46, 1.6, 0.6],
  [8, 65, 1.4, 0.66],
];

export const writeExercise = async ({ call }: Awaited<ReturnType<typeof connectStudio>>) => {
  const summary = await call({ name: 'get_project_summary' });

  if (
    summary.tracks.length !== 1 ||
    summary.tracks[0].instrument !== 'Upright' ||
    summary.bpm !== 120 ||
    (await call({ name: 'inspect_pattern', track: 0, clip: 0, offset: 0 })).count
  ) {
    throw Error('Start with a new project');
  }

  return call({
    name: 'edit_score',
    revision: summary.revision,
    changes: exercise.map(([beat, note, duration, velocity]) => ({ name: 'add_note', track: 0, clip: 0, beat, note, duration, velocity })),
  });
};
