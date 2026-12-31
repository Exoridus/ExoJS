import { readFileSync } from 'node:fs';

import { apiMemberAnchor } from '../src/lib/api-navigation';
import { GUIDE_CHAPTER_BY_PATH } from '../src/lib/guide-structure';

interface Page {
  symbol: string;
  kind: string;
  sections: Array<{ id: string; members: Array<{ name: string }> }>;
}
interface ElementNode {
  tagName: string;
  properties: Record<string, unknown>;
  children: Array<{ value?: string }>;
}
interface Visitor {
  parent(node: ElementNode): ElementNode | undefined;
  wrapNode(node: ElementNode, wrapper: unknown): void;
  setProperty(node: ElementNode, key: string, value: string): void;
}

export const guideMarkup = (cache: string, base: string) => {
  const pages = JSON.parse(readFileSync(cache, 'utf8')) as Record<string, Page>;
  const symbols = new Map<string, string[]>();

  for (const [id, page] of Object.entries(pages)) {
    symbols.set(page.symbol, [...(symbols.get(page.symbol) ?? []), id]);
  }

  const member = (id: string, name: string) => {
    for (const section of pages[id].sections) {
      const names = section.members.map(item => item.name);
      const index = names.indexOf(name);

      if (index >= 0) {
        return `${id}/#${apiMemberAnchor(section.id, names, index)}`;
      }
    }

    return;
  };

  return ({ fileURL }: { fileURL?: URL }) => {
    const path = fileURL?.pathname.split('/content/guide/')[1]?.replace(/\.mdx$/u, '');
    const chapter = path && GUIDE_CHAPTER_BY_PATH.get(path);

    if (!chapter) {
      return null;
    }

    const seen = new Set<string>();

    const resolve = (label: string, inTable: boolean) => {
      const match = /^(?:async )?([A-Za-z]\w*)(?:\.(\w+))?(?:\([^()]*\))?$/u.exec(label);

      if (!match) {
        return;
      }

      const [, name, field] = match;
      const owners = symbols.get(name) ?? [];
      const owner = owners.length === 1 ? owners[0] : owners.find(id => chapter.apiLinks.includes(id));

      if (owner && (/^[A-Z]/u.test(name) || label.includes('('))) {
        const target = field ? member(owner, field) : `${owner}/`;

        if (target) {
          return { target, kind: field ? 'member' : pages[owner].kind };
        }
      }

      // The lifecycle table documents Scene hooks. A related API list alone
      // cannot tell us which type a bare method name belongs to.
      if (
        inTable &&
        path === 'runtime/scenes-and-lifecycle' &&
        !field &&
        /^(?:load|init|fixedUpdate|update|draw|unload|destroy)$/u.test(name)
      ) {
        const target = member('scene', name);

        if (target) {
          return { target, kind: 'member' };
        }
      }

      return;
    };

    return {
      name: 'guide-markup',
      element: {
        filter: ['h2', 'table', 'code'],
        visit(node: ElementNode, ctx: Visitor) {
          if (node.tagName === 'h2') {
            seen.clear();
          }

          if (node.tagName === 'table') {
            ctx.wrapNode(node, {
              type: 'element',
              tagName: 'div',
              properties: { className: ['table-wrap'], tabIndex: 0, role: 'region', 'aria-label': 'Scrollable table' },
              children: [],
            });
          }

          if (node.tagName !== 'code') {
            return;
          }

          const parent = ctx.parent(node);

          if (parent?.tagName === 'pre') {
            return;
          }

          const hit = resolve(node.children[0]?.value ?? '', parent?.tagName === 'td');

          if (!hit) {
            return;
          }

          ctx.setProperty(node, 'data-api-kind', hit.kind);

          for (let ancestor = parent; ancestor; ancestor = ctx.parent(ancestor)) {
            if (ancestor.tagName === 'a') {
              seen.add(hit.target);

              return;
            }
          }

          if (seen.has(hit.target) || !['p', 'li', 'td', 'th', 'strong', 'em'].includes(parent?.tagName ?? '')) {
            return;
          }

          seen.add(hit.target);
          ctx.wrapNode(node, {
            type: 'element',
            tagName: 'a',
            properties: { href: `${base}api/${hit.target}`, className: ['api-link'] },
            children: [],
          });
        },
      },
    };
  };
};
