import { type CollectionEntry, getCollection } from 'astro:content';

import { siteBuild } from './site-build-info';

export const blogRoot = `${siteBuild.basePath}blog/`;

export const posts = async () => {
  const entries: CollectionEntry<'blog'>[] = await getCollection('blog');
  entries.sort((a, b) => (b.data.date === a.data.date ? a.id.localeCompare(b.id) : b.data.date.localeCompare(a.data.date)));
  const lead = entries.findIndex(entry => entry.data.kind === 'Release');

  if (lead > 0) {
    entries.unshift(...entries.splice(lead, 1));
  }

  return entries;
};
