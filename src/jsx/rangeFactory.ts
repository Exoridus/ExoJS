import { untrack } from '#core/reactivity';
import { requireSynchronousHook } from '#core/syncHooks';
import { RenderNode } from '#rendering/RenderNode';

import { captureJsx } from './jsx';
import { JsxFragment } from './JsxFragment';
import type { JsxChildren } from './types';

/** Resources produced by one branch or keyed row. @internal */
export interface RangeContent {
  readonly nodes: readonly RenderNode[];
  release(): void;
}

/** Stages a factory without attaching its result to the published tree. @internal */
export const createRangeContent = (factory: () => JsxChildren, staged: Set<RenderNode>): RangeContent => {
  const nodes: RenderNode[] = [];
  const capture = captureJsx(() => {
    const result = untrack(factory);

    requireSynchronousHook(result, 'JSX range factory', 'Return native nodes synchronously.');

    return result;
  });
  const created = new Set(capture.constructed);

  const collect = (value: JsxChildren): void => {
    if (value === null || value === undefined || typeof value === 'boolean') {
      return;
    }

    if (Array.isArray(value)) {
      for (const child of value as readonly JsxChildren[]) {
        collect(child);
      }

      return;
    }

    if (!(value instanceof RenderNode) || value.destroyed) {
      throw new TypeError('JSX range factories must return live native nodes, arrays, or empty children.');
    }

    if (value.parent !== null) {
      throw new TypeError('JSX range factories cannot take a node that already has a parent.');
    }

    if (value instanceof JsxFragment) {
      if (!created.has(value)) {
        throw new TypeError('Build a fresh JSX fragment inside a range factory, or pass its detached children explicitly.');
      }

      for (const child of value.children) {
        value.removeChild(child);
        collect(child);
      }

      return;
    }

    if (staged.has(value)) {
      throw new TypeError('A native node cannot belong to more than one JSX row or branch.');
    }

    staged.add(value);
    nodes.push(value);
  };

  try {
    collect(capture.value);
  } catch (error) {
    capture.dispose();

    throw error;
  }

  let released = false;
  const content: RangeContent = {
    nodes,
    release: (): void => {
      if (released) {
        return;
      }

      released = true;

      capture.dispose();
    },
  };

  return content;
};
