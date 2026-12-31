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
  {
    id: 'first-2d-game',
    title: 'First 2D Game',
    finish: 'showcase/collect-survive',
    intro:
      'Build Collect & Survive. Start with a moving circle. Keep the movement and contact rules as you add a score, hazards and a restart.',
    tasks: [
      {
        id: 'steer',
        title: 'Steer the player',
        change:
          'Bind WASD to a vector. Multiply speed by elapsed seconds and clamp the center one radius inside the arena. Hold D, then add W.',
        check: 'The blue circle travels diagonally and stops fully inside the top right corner.',
        example: 'guide-fixtures/first-movement',
        chapters: ['input/keyboard-and-actions', 'rendering/graphics'],
      },
      {
        id: 'pickup',
        title: 'Collect and count',
        change:
          'Add one green circle. Compare the distance between centers with the sum of the radii. Increment once, then move the pickup across the arena. Later, try sprites for the two circles.',
        snippet: { source: 'examples/guide-fixtures/pickup-count.ts', region: 'pickup' },
        check: 'Hold D from the start. Green moves left exactly once. Hold A to send it back.',
        example: 'guide-fixtures/pickup-count',
        chapters: ['recipes/gameplay-collision', 'rendering/sprites'],
      },
      {
        id: 'hud',
        title: 'Show a score',
        change:
          'Keep the counter on the UI layer. Set its text inside the pickup branch. Try one sound or particle burst there for feedback.',
        snippet: { source: 'examples/guide-fixtures/pickup-hud.ts', region: 'hud' },
        check: 'Collect right, then left. Score goes from 0 to 1 to 2 and stays in the corner.',
        example: 'guide-fixtures/pickup-hud',
        chapters: ['rendering/text', 'runtime/ui-and-widgets', 'audio/audio-basics', 'effects/particles'],
      },
      {
        id: 'round',
        title: 'Survive and restart',
        change:
          'Replace the single target with moving orbs on a larger field. Remove green hits. Pass the final score and elapsed time to GameOverScene on red. This version draws the score after the world in draw(). Follow the full round in the linked walkthrough.',
        check: 'Catch green, touch red and compare the final score. Press R or Space. A fresh round starts at zero.',
        example: 'showcase/collect-survive',
        chapters: ['recipes/build-orb-dodge', 'runtime/scenes-and-lifecycle', 'recipes/game-feel'],
      },
      {
        id: 'ship',
        title: 'Build and replay',
        change:
          'Download the project from the round above. Install its dependencies, run npm run build and serve dist over HTTP. Reload the page. For a level with authored spawn points, explore Tiled or LDtk.',
        check: 'Play a new round from the built files. Restart twice and check for a single player and a fresh timer each time.',
        chapters: ['shipping/deployment', 'assets/tiled-maps', 'assets/ldtk'],
      },
    ],
  },
];

export const projectPath = (project: GuideProject): string => `projects/${project.id}`;
