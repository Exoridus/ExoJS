import type { APIRoute, GetStaticPaths } from 'astro';
import { type CollectionEntry, getCollection } from 'astro:content';

import { API_SUBSYSTEM_ORDER } from '../../lib/api-reference';

interface Item {
  id: string;
  title: string;
}

export const getStaticPaths: GetStaticPaths = async () => {
  const entries: CollectionEntry<'api'>[] = await getCollection('api');

  return [...API_SUBSYSTEM_ORDER, 'all'].map(subsystem => ({
    params: { subsystem },
    props: {
      items: entries
        .filter(entry => subsystem === 'all' || entry.data.subsystem === subsystem)
        .map(entry => ({ id: entry.id, title: entry.data.title }))
        .sort((a, b) => {
          const byTitle = a.title.localeCompare(b.title);

          return byTitle === 0 ? a.id.localeCompare(b.id) : byTitle;
        }),
    },
  }));
};

export const GET: APIRoute<{ items: Item[] }> = ({ props }) =>
  new Response(JSON.stringify(props.items), { headers: { 'Content-Type': 'application/json' } });
