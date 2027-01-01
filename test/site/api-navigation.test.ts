import { describe, expect, it } from 'vitest';

import { appendApiNavigation, findApiTarget, parseApiNavigation } from '../../site/src/lib/api-navigation';

describe('shared subsystem API navigation', () => {
  it('keeps the active symbol and links inside the selected version and locale', () => {
    const list = document.createElement('ul');
    const entries = [
      { id: 'application', title: 'Application' },
      { id: 'sprite', title: 'Sprite' },
    ];
    appendApiNavigation(list, parseApiNavigation(entries)!, '/ExoJS/next/api/', 'sprite');
    const links = [...list.querySelectorAll('a')];
    expect(links.map(link => link.getAttribute('href'))).toEqual(['/ExoJS/next/api/application/', '/ExoJS/next/api/sprite/']);
    expect(links[1]?.getAttribute('aria-current')).toBe('page');
    expect(links[0]?.dataset.active).toBe('false');
  });

  it('puts grouped exports ahead of partial page matches and uses the first overload', () => {
    const entries = [
      { id: 'exo-canvas-props', title: 'ExoCanvasProps' },
      {
        id: 'react-functions',
        title: 'React Functions',
        exports: [
          { name: 'ExoCanvas', anchor: 'functions-exocanvas' },
          { name: 'ExoCanvas', anchor: 'functions-exocanvas-2' },
        ],
      },
    ];
    const items = parseApiNavigation(entries)!;

    expect(findApiTarget(items, 'exocanvas')).toEqual({ path: 'react-functions/#functions-exocanvas', title: 'ExoCanvas' });
    expect(findApiTarget(items, 'ExoCanvasProps')?.path).toBe('exo-canvas-props/');
    expect(findApiTarget(items, 'Exo')).toBeNull();
    expect(parseApiNavigation([{ id: 'bad', title: 'Bad', exports: [{ name: 'x', anchor: '../other' }] }])).toBeNull();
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
    appendApiNavigation(list, [{ id: 'sprite', title: '<img src=x onerror=alert(1)>' }], '/ExoJS/api/', 'sprite');
    expect(list.querySelector('img')).toBeNull();
    expect(list.textContent).toContain('<img src=x');
  });
});
