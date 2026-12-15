/** Resolve an existing DE route inside its own application base, never another channel. */
export const englishCompatibilityHref = (base: string, pathname: string): string => {
  const normalized = base.endsWith('/') ? base : `${base}/`;
  const german = `${normalized}de/`;

  if (!pathname.startsWith(german) && pathname !== german.slice(0, -1)) {
    throw new Error('Expected a German compatibility route inside the current application');
  }

  const suffix = pathname.slice(german.length);

  return `${normalized}en/${suffix}${suffix && !suffix.endsWith('/') ? '/' : ''}`;
};
