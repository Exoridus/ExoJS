import type { APIRoute, GetStaticPaths } from 'astro';
import { type CollectionEntry, getCollection } from 'astro:content';

import { API_SUBSYSTEM_ORDER } from '../../lib/api-reference';

interface Item {
  id: string;
  title: string;
}

export const getStaticPaths: GetStaticPaths = async () => {
  const entries: CollectionEntry<'api'>[] = await getCollection('api');

  return API_SUBSYSTEM_ORDER.map(subsystem => ({
    params: { subsystem },
    props: {
      items: entries
        .filter(entry => entry.data.subsystem === subsystem)
        .map(entry => ({ id: entry.id, title: entry.data.title }))
        .sort((a, b) => {
          const byTitle = a.title.localeCompare(b.title);

          return byTitle === 0 ? a.id.localeCompare(b.id) : byTitle;
        }),
    },
  }));
};

/** The same English API index is shared by both locale routes within this build. */
export const GET: APIRoute<{ items: Item[] }> = ({ props }) =>
  new Response(JSON.stringify(props.items), { headers: { 'Content-Type': 'application/json' } });
