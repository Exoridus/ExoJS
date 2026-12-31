import { resolveSpatialAssetSource } from '#rendering/3d/assets/spatialAssetData';

/** URL resolution escapes Blender filenames. Mounted ExoPack keys use the actual filenames. */
export const resolveGltfResource = (uri: string, base: string): string => {
  const resolved = resolveSpatialAssetSource(uri, base);

  if (!resolved.includes('%') || /^(?:[a-z][a-z\d+.-]*:|\/\/)|[?#]/iu.test(resolved)) {
    return resolved;
  }

  try {
    const segments = resolved.split('/').map(decodeURIComponent);

    // Keep opaque escapes and URL syntax intact for ordinary network requests.
    if (segments.some(value => value === '.' || value === '..' || /[\\/:?#%]|\p{Cc}/u.test(value))) {
      return resolved;
    }

    return segments.join('/');
  } catch {
    return resolved;
  }
};
