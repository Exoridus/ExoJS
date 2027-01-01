import type { APIRoute, GetStaticPaths } from 'astro';
import { type CollectionEntry, getCollection } from 'astro:content';

import { apiMemberAnchor, type ApiNavigationItem } from '../../lib/api-navigation';
import { API_SUBSYSTEM_ORDER } from '../../lib/api-reference';
import type { ApiSection } from '../../lib/api-schema';

export const getStaticPaths: GetStaticPaths = async () => {
  const entries: CollectionEntry<'api'>[] = await getCollection('api');

  return [...API_SUBSYSTEM_ORDER, 'all'].map(subsystem => ({
    params: { subsystem },
    props: {
      items: entries
        .filter(entry => subsystem === 'all' || entry.data.subsystem === subsystem)
        .map((entry): ApiNavigationItem => {
          const item: ApiNavigationItem = { id: entry.id, title: entry.data.title };
          const sections: readonly ApiSection[] = entry.data.sections;

          if (subsystem === 'all' && sections[0]?.id === 'overview') {
            item.exports = sections.flatMap(section => {
              const names = section.members.map(member => member.name);

              return names.map((name, index) => ({ name, anchor: apiMemberAnchor(section.id, names, index) }));
            });
          }

          return item;
        })
        .sort((a, b) => {
          const byTitle = a.title.localeCompare(b.title);

          return byTitle === 0 ? a.id.localeCompare(b.id) : byTitle;
        }),
    },
  }));
};

export const GET: APIRoute<{ items: ApiNavigationItem[] }> = ({ props }) =>
  new Response(JSON.stringify(props.items), { headers: { 'Content-Type': 'application/json' } });
