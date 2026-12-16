/** Derive a bounded human-readable recovery query, without assuming the URL was valid content. */
export const missingPageQuery = (pathname: string): string => {
  const parts = pathname.split('/').filter(Boolean);
  let slug = parts.at(-1) ?? '';

  if (slug === 'index.html') {
    slug = parts.at(-2) ?? '';
  }

  if (
    /^(ExoJS|en|de|next|latest|pr|api|guide|playground|benchmarks|404(?:\.html)?|v\d+\.\d+\.\d+(?:-.*)?|next-[a-f0-9]{40}|\d+)$/i.test(slug)
  ) {
    return '';
  }

  try {
    slug = decodeURIComponent(slug);
  } catch {
    return '';
  }

  return slug
    .replace(/\.html$/i, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 100);
};
