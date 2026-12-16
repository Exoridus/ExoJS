import { JSDOM } from 'jsdom';

import { ARCHIVE_GUIDE_TAGS, type ArchiveGuideNode } from '../../../site/src/lib/version-content.ts';

const OMIT = new Set(['script', 'style', 'template', 'svg', 'iframe', 'object', 'embed', 'button', 'input', 'select', 'textarea']);

/** Project trusted, verified rendered guide HTML to inert structured content. No historical JS, CSS, or HTML runs. */
export const projectRenderedGuide = (
  html: string,
  selector = 'article.chapter-prose',
  storeSnippet?: (code: string) => string,
): ArchiveGuideNode[] => {
  // Fragment parsing is inert and shares jsdom's parser document, avoiding a Window and CSS/layout state per guide.
  const article = JSDOM.fragment(html).querySelector(selector);

  if (!article) {
    throw new Error('Unsupported rendered guide article');
  }

  const visit = (node: Node): ArchiveGuideNode[] => {
    if (node.nodeType === 3) {
      return [node.textContent ?? ''];
    }

    if (node.nodeType !== 1) {
      return [];
    }

    const element = node as Element;
    const tag = element.localName;

    if (OMIT.has(tag) || element.classList.contains('crumbs') || element.getAttribute('aria-hidden') === 'true') {
      return [];
    }

    if (['img', 'video', 'audio', 'canvas'].includes(tag)) {
      return [{ tag: 'p', children: [element.getAttribute('alt') || 'Archived media (not included in the reader)'] }];
    }

    // Shiki token spans are decorative; retain the exact visible code, including newline characters.
    if (tag === 'pre') {
      if (storeSnippet && element.closest('figure.source-snippet')) {
        return [{ tag: 'pre', attrs: { snippet: storeSnippet((node.textContent ?? '').trimEnd()) }, children: [] }];
      }

      return [{ tag: 'pre', children: [{ tag: 'code', children: [node.textContent ?? ''] }] }];
    }

    const children = [...node.childNodes].flatMap(visit);

    if (!ARCHIVE_GUIDE_TAGS.has(tag)) {
      return children;
    }

    const result: ArchiveGuideNode = { tag, children };

    for (const key of ['id', 'href', 'colspan', 'rowspan', 'aria-label'] as const) {
      const value = element.getAttribute(key);

      if (value) {
        (result.attrs ??= {})[key] =
          key === 'href' && element.closest('figure.source-snippet')
            ? value.replace(/^https:\/\/github\.com\/Exoridus\/ExoJS\/blob\/[a-f0-9]{40}\//, 'exo-source:')
            : value;
      }
    }

    return [result];
  };

  return [...article.childNodes].flatMap(visit);
};
