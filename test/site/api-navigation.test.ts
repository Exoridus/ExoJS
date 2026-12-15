import { describe, expect, it } from 'vitest';

import { appendApiNavigation, parseApiNavigation } from '../../site/src/lib/api-navigation';

describe('shared subsystem API navigation', () => {
  it('keeps the active symbol and links inside the selected version and locale', () => {
    const list = document.createElement('ul');
    const entries = [
      { id: 'application', title: 'Application' },
      { id: 'sprite', title: 'Sprite' },
    ];
    appendApiNavigation(list, parseApiNavigation(entries)!, '/ExoJS/next/de/api/', 'sprite');
    const links = [...list.querySelectorAll('a')];
    expect(links.map(link => link.getAttribute('href'))).toEqual(['/ExoJS/next/de/api/application/', '/ExoJS/next/de/api/sprite/']);
    expect(links[1]?.getAttribute('aria-current')).toBe('page');
    expect(links[0]?.dataset.active).toBe('false');
  });

  it('rejects malformed, duplicate and traversal identifiers and never injects fetched titles', () => {
    expect(parseApiNavigation([{ id: '../other', title: 'bad' }])).toBeNull();
    expect(
      parseApiNavigation([
        { id: 'sprite', title: 'a' },
        { id: 'sprite', title: 'b' },
      ]),
    ).toBeNull();
    const list = document.createElement('ul');
    appendApiNavigation(list, [{ id: 'sprite', title: '<img src=x onerror=alert(1)>' }], '/ExoJS/en/api/', 'sprite');
    expect(list.querySelector('img')).toBeNull();
    expect(list.textContent).toContain('<img src=x');
  });
});
