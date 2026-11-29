// @vitest-environment jsdom
import { expect, it } from 'vitest';

import { isPreviewEditingTarget } from '../../site/src/lib/preview-keyboard';

it('preserves slash and command keys for a native EditContext transport', () => {
  const transport = document.createElement('div');
  Object.defineProperty(transport, 'editContext', { value: {} });
  expect(isPreviewEditingTarget(transport)).toBe(true);
});

it('preserves ordinary text editing while allowing canvas navigation shortcuts', () => {
  expect(isPreviewEditingTarget(document.createElement('textarea'))).toBe(true);
  expect(isPreviewEditingTarget(document.createElement('input'))).toBe(true);
  expect(isPreviewEditingTarget(document.createElement('canvas'))).toBe(false);
  expect(isPreviewEditingTarget(null)).toBe(false);
});
