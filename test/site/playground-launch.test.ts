import { expect, it } from 'vitest';

import * as navigation from '../../site/src/lib/playground-nav';

it('launches examples directly, preserving aliases and the standalone Asset Browser', () => {
  expect(navigation).toHaveProperty('buildPlaygroundLaunchHref');
  const launch = navigation.buildPlaygroundLaunchHref;
  expect(launch('tilemap/hexagonal-grid.js', '/ExoJS/')).toBe('/ExoJS/playground/?version=current&example=tilemap/hexagonal-grid');
  expect(launch('getting-started/hello-world.js', '/ExoJS/')).toBe(
    '/ExoJS/playground/?version=current&example=getting-started/hello-world',
  );
  expect(launch('getting-started/game-loop.js', '/ExoJS/')).toBe('/ExoJS/playground/?version=current&example=getting-started/hello-world');
  expect(launch('debug-layer/asset-browser.js', '/ExoJS/')).toBe('/ExoJS/tools/asset-browser/');
});
