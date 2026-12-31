import type { APIRoute, GetStaticPaths } from 'astro';
import { type CollectionEntry, getCollection } from 'astro:content';
import { strToU8, zipSync } from 'fflate';

import { chapterSources, collectChapterSources } from '../../../../lib/guide-sources';

export const getStaticPaths: GetStaticPaths = async () =>
  (await getCollection('guide')).flatMap((entry: CollectionEntry<'guide'>) => {
    const sources = chapterSources(entry.body ?? '');
    const [part, chapter] = entry.id.replace(/\.mdx?$/u, '').split('/');

    return sources.length ? [{ params: { part, chapter }, props: { sources } }] : [];
  });

export const GET: APIRoute<{ sources: string[] }> = ({ props }) => {
  const files = collectChapterSources(props.sources);
  const bytes = zipSync(Object.fromEntries([...files].map(([path, source]) => [path, strToU8(source)])), { mtime: new Date(2000, 0, 1) });

  return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'application/zip' } });
};
