// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { activateModalFocus } from '../../site/src/lib/modal-focus';

let frames: FrameRequestCallback[] = [];

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
    // Chromium retains layout rectangles inside closed details.
    return (this.closest('[hidden]') ? [] : [{}]) as unknown as DOMRectList;
  });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('skips an initial selection inside a collapsed category and restores the opener on close', () => {
  const opener = document.createElement('button');
  const sheet = document.createElement('section');
  sheet.tabIndex = -1;
  sheet.innerHTML = `
    <button>Close</button>
    <details>
      <summary>Selected category</summary>
      <a href="#selected" data-modal-initial-focus>Selected example</a>
    </details>
  `;
  document.body.append(opener, sheet);
  opener.focus();
  const dispose = activateModalFocus(sheet, vi.fn(), () => opener);

  try {
    frames.shift()?.(0);
    expect(document.activeElement).toBe(sheet.querySelector('button'));
    expect(opener.inert).toBe(true);
  } finally {
    dispose();
  }

  expect(document.activeElement).toBe(opener);
  expect(opener.inert).not.toBe(true);
});

it('includes collapsed category summaries in both directions of the modal Tab cycle', () => {
  const sheet = document.createElement('section');
  sheet.tabIndex = -1;
  sheet.innerHTML = `
    <button>Close</button>
    <details><summary>First category</summary><a href="#first">First example</a></details>
    <details><summary>Last category</summary><a href="#last">Last example</a></details>
  `;
  document.body.append(sheet);
  const dispose = activateModalFocus(sheet, vi.fn(), () => null);

  try {
    frames.shift()?.(0);
    const first = sheet.querySelector('button')!;
    const last = sheet.querySelectorAll('summary')[1];
    const backwards = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
    first.dispatchEvent(backwards);
    expect(backwards.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
    const forwards = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    last.dispatchEvent(forwards);
    expect(forwards.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
  } finally {
    dispose();
  }
});
