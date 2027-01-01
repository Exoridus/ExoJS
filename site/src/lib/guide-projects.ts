export interface GuideTask {
  id: string;
  title: string;
  change: string;
  check: string;
  chapters: readonly string[];
  example?: string;
  reuse?: string;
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
        check: 'A white square turns on a blue canvas. Find the awaited start call in src/main.ts.',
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
          'Bind WASD to a vector. Multiply speed by elapsed seconds and clamp the center one radius inside the arena. Tap a destination or hold D, then add W.',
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
        id: 'orbs',
        title: 'Send pickups across the field',
        change:
          'Spawn one green circle every 1.2 seconds. Keep each circle in a list until you collect it or it passes the left edge. Walk the list backwards so removing a circle leaves the next index intact.',
        check:
          'Stand still to catch the middle row. Tap the lower lane or hold S to intercept the next circle. Each catch adds exactly one.',
        example: 'guide-fixtures/moving-orbs',
        snippet: { source: 'examples/guide-fixtures/moving-orbs.ts', region: 'orbs' },
        chapters: ['runtime/components', 'recipes/gameplay-collision'],
      },
      {
        id: 'round',
        title: 'Survive and restart',
        change:
          'Keep the timer and contact test. On a larger field, choose a random edge and aim each orb toward the center. Red stars now end the round. Remove green hits. Pass the final score and elapsed time to GameOverScene on red. This version draws the score after the world in draw(). Follow the full round in the linked walkthrough.',
        check: 'Catch green, touch red and compare the final score. Tap or press R or Space. A fresh round starts at zero.',
        example: 'showcase/collect-survive',
        chapters: ['recipes/build-orb-dodge', 'runtime/scenes-and-lifecycle'],
      },
      {
        id: 'ship',
        reuse: 'round',
        title: 'Build and replay',
        change:
          'Download the project from the round above. Install its dependencies, run npm run build and serve dist over HTTP. Reload the page. For a level with authored spawn points, explore Tiled or LDtk.',
        check: 'Play a new round from the built files. Restart twice and check for a single player and a fresh timer each time.',
        chapters: ['shipping/deployment', 'assets/tiled-maps', 'assets/ldtk'],
      },
    ],
  },
  {
    id: 'first-3d-game',
    title: 'First 3D Game',
    finish: 'guide-fixtures/ferry-crossing',
    intro:
      'Deliver a parcel across a channel. Turn the first box into a player, build two piers and ride a moving deck. This small game uses the controller and ferry technique from Tide Runner.',
    tasks: [
      {
        id: 'box',
        title: 'Place one box',
        change:
          'Track geometry and material in the scene. Put the mesh in the spatial world and its view under the 2D label. In the source, double the first dimension from 2 to 4.',
        snippet: { source: 'examples/guide-fixtures/spatial-box.ts', region: 'box' },
        check: 'The green box widens. The label keeps its size and position.',
        example: 'guide-fixtures/spatial-box',
        chapters: ['rendering/native-spatial'],
      },
      {
        id: 'depth',
        title: 'Reveal the second box',
        change:
          'Return to width 2. Share the geometry with an orange box farther along negative Z. Tap the left half or press Space to orbit around both.',
        snippet: { source: 'examples/guide-fixtures/spatial-depth.ts', region: 'orbit' },
        check: 'The green box hides part of the orange one. The second angle reveals both. Space restores the first view.',
        example: 'guide-fixtures/spatial-depth',
        chapters: ['runtime/coordinates-and-views'],
      },
      {
        id: 'light',
        reuse: 'depth',
        title: 'Light the materials',
        change:
          'In the two-box scene, choose the side view with Space and tap the right half or press L twice. Both meshes use LitMaterial3D. A single sun lights them together. Try a glTF model later if you want an animated courier.',
        snippet: { source: 'examples/guide-fixtures/spatial-depth.ts', region: 'sun' },
        check: 'Side faces change brightness, then recover. Neither silhouette moves.',
        chapters: ['rendering/native-spatial', 'rendering/gltf-character'],
      },
      {
        id: 'controller',
        title: 'Walk on the pier',
        change:
          'Stretch the box into a pier and match its collider to its dimensions. Move a CharacterController3D capsule in fixedUpdate and copy its position to the parcel. Hold either side or use W or S to step off the blue pier.',
        snippet: { source: 'examples/guide-fixtures/pier-walk.ts', region: 'walk' },
        check: 'The parcel falls and returns to the start. Walk a short distance with D and release. It stays on the pier.',
        example: 'guide-fixtures/pier-walk',
        chapters: ['input/keyboard-and-actions', 'physics/physics-basics'],
      },
      {
        id: 'ferry',
        example: 'guide-fixtures/ferry-crossing',
        title: 'Ride to the goal',
        change:
          'Add the second pier and a kinematic deck. Hold the right half or D until the prompt changes, then release. The kinematic deck moves before the controller step. Once docked, walk right onto green. Explore render targets to add a hybrid map inset.',
        snippet: { source: 'examples/guide-fixtures/ferry-crossing.ts', region: 'cross' },
        check: 'The deck carries the parcel without input. Delivered appears only after landing on the green pier.',
        chapters: ['rendering/render-targets', 'runtime/ui-and-widgets'],
      },
      {
        id: 'replay',
        reuse: 'ferry',
        title: 'Test a fresh crossing',
        change:
          'Tap or press R after delivery. Download the crossing, run npm install and npm run dev. Reload mid-trip. Compare the small crossing with the larger Tide Runner showcase in Playground.',
        check: 'The parcel returns to blue and the ferry docks on the left. Cross again to verify movement still works.',
        chapters: ['debugging/debugging-and-inspection'],
      },
    ],
  },
];

export const projectPath = (project: GuideProject): string => `projects/${project.id}`;
