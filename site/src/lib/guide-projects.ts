export interface GuideTask {
  id: string;
  title: string;
  change: string;
  check: string;
  chapters: readonly string[];
  example?: string;
  snippet?: { source: string; region: string };
}

export interface GuideProject {
  id: string;
  title: string;
  intro: string;
  finish?: string;
  tasks: readonly GuideTask[];
}

export const GUIDE_PROJECTS: readonly GuideProject[] = [
  {
    id: 'foundations',
    title: 'Foundations',
    intro:
      'Start with basic TypeScript. Run the minimal starter, then use the small experiments below to check how a scene behaves. Keep your starter for the games.',
    tasks: [
      {
        id: 'setup',
        title: 'Start the application',
        change:
          'Run npm create exo-app@latest my-game -- --template minimal. In my-game, run npm install and npm run dev. Open the local URL. For unreleased APIs use the project download for this Guide version.',
        check: 'One white square turns on a blue canvas. Find the awaited start call in src/main.ts.',
        chapters: ['getting-started/setup', 'runtime/application'],
        snippet: { source: 'packages/create-exo-app/templates/minimal/src/main.ts', region: 'minimal-main' },
      },
      {
        id: 'time',
        title: 'Time a turn',
        change:
          'In src/scenes/MainScene.ts, change the speed from 90 to 45. Keep the multiplication by delta. It measures elapsed seconds.',
        check: 'Track one corner. A full turn takes eight seconds instead of four.',
        chapters: ['getting-started/your-first-scene'],
        snippet: { source: 'packages/create-exo-app/templates/minimal/src/scenes/MainScene.ts', region: 'minimal-scene' },
      },
      {
        id: 'lifetime',
        title: 'Change scenes',
        change:
          'Start the example. Tap the canvas to leave the menu, then tap again to return. Watch the event history during each transition.',
        check: 'The new scene loads and initializes before its first update. Look for the outgoing scene being destroyed.',
        chapters: ['runtime/scenes-and-lifecycle'],
        example: 'application-scenes/multiple-scenes',
      },
      {
        id: 'space',
        title: 'Read local and world positions',
        change: 'Watch the moon, then tap to pause. Its parent moves the orbit. A view chooses which part of the world you see.',
        check: 'The local offset stays fixed while the world position changes. Tap again to resume.',
        chapters: ['runtime/scene-graph', 'runtime/coordinates-and-views'],
        example: 'scene-graph/nested-transforms',
      },
      {
        id: 'resize',
        title: 'Resize the canvas',
        change:
          'Resize the window and compare the logical size to the backing pixels. The backing dimensions reflect the pixel ratio (DPR policy).',
        check: 'The ship stays centered. At a ratio of one the two measurements agree.',
        chapters: ['getting-started/resize-dpr-and-canvas'],
        example: 'getting-started/resize-and-dpr',
        snippet: { source: 'examples/getting-started/resize-and-dpr.ts', region: 'layout' },
      },
      {
        id: 'assets',
        title: 'Keep an asset across scenes',
        change:
          'Wait for the ship, focus the canvas and press Space. The application owns this catalog, so the next scene can use it again. Download the project to keep the media with the code.',
        check: 'The ship returns after the second loading screen. A warm load can be too fast to see the progress bar.',
        chapters: ['assets/loading-and-resources'],
        example: 'guide-fixtures/application-loading',
      },
    ],
  },
];

export const projectPath = (project: GuideProject): string => `projects/${project.id}`;
