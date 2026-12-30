import { describe, expect, it } from 'vitest';

import { missingPageQuery } from '../../site/src/lib/not-found';

describe('missing page recovery', () => {
  it('derives safe, bounded recovery queries from missing routes, not guessed versions', () => {
    expect(missingPageQuery('/ExoJS/next/api/SpatialSprite/')).toBe('Spatial Sprite');
    expect(missingPageQuery('/ExoJS/v0.20.0/guide/getting-started/setup/')).toBe('setup');
    expect(missingPageQuery('/ExoJS/v99.99.99/')).toBe('');
    expect(missingPageQuery('/ExoJS/api/%E0%A4%A/')).toBe('');
    expect(missingPageQuery(`/ExoJS/${'a'.repeat(200)}`)).toHaveLength(100);
  });
});
