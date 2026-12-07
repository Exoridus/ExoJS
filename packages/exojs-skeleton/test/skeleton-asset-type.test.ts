import { describe, expect, it } from 'vitest';

import { SkeletonData, skeletonType } from '../src/SkeletonData';
import { skeletonExtension } from '../src/skeletonExtension';

describe('SkeletonData.assetType', () => {
  it('names the type that dispatches on the class, so a descriptor needs no extension', () => {
    expect(SkeletonData.assetType).toBe(skeletonType);
    expect(skeletonType._token).toBe(SkeletonData);
  });

  it('the extension still installs the same type for id-addressed loads', () => {
    expect(skeletonExtension.assets).toEqual([skeletonType]);
  });
});
