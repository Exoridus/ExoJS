/** Resolve URI path segments once to local asset names. Never turn escapes into path structure. */
export const localGltfPath = (uri: string, site: string): string => {
  const invalid = (): never => {
    throw new Error(`${site}: expected a relative local glTF URI with valid UTF-8 escapes and literal path separators.`);
  };

  const raw = uri.split('/');
  let segments: string[];

  try {
    segments = raw.map(decodeURIComponent);
  } catch {
    return invalid();
  }

  if (segments.some((value, index) => value !== raw[index] && (value === '.' || value === '..' || value.includes('/')))) {
    return invalid();
  }

  const decoded = segments.join('/');

  if (/^\/|[\\:?#%]|\p{Cc}/u.test(decoded)) {
    return invalid();
  }

  return decoded.normalize('NFC');
};
