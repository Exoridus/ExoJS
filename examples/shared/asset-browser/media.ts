/** Resolve catalog companions against a real package asset, even when the editable project copies its manifest into a blob. */
export const catalogMediaUrl = (descriptorSource: string, entryPath: string, mediaPath: string): string => {
  const parent = '../'.repeat(entryPath.split('/').length - 1) || './';

  return new URL(mediaPath, new URL(parent, descriptorSource)).href;
};
