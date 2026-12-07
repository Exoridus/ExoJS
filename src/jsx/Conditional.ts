import { bindWith, prepareBindingSource } from '#core/bindProperty';
import { addNodeTeardown } from '#core/nodeTeardown';
import { isObservable, type ReadonlyObservable } from '#core/Observable';
import { NodeRange } from '#rendering/NodeRange';

import { createRangeContent, type RangeContent } from './rangeFactory';
import type { JsxChildren } from './types';

/** Options for a native conditional range. */
export interface ConditionalOptions {
  /** A snapshot, reader, or observable. Readers track synchronous observable reads. */
  readonly when: boolean | (() => boolean) | ReadonlyObservable<boolean>;
  /** Builds the active branch once; a later false/true transition builds a new branch. */
  readonly render: () => JsxChildren;
}

/**
 * A transparent native range whose JSX-owned content exists while `when` is
 * true. Its rows participate directly in the surrounding container's layout.
 * Removing the branch destroys JSX-created resources and detaches borrowed
 * caller-owned nodes. Move or remove the range itself instead of its rows.
 */
export class Conditional extends NodeRange {
  private readonly _factory: () => JsxChildren;
  private _content: RangeContent | null = null;

  public constructor(options: ConditionalOptions) {
    super();

    this._factory = options.render;
    addNodeTeardown(this, () => {
      this._content?.release();
      this._content = null;
    });

    try {
      if (isObservable(options.when) || typeof options.when === 'function') {
        bindWith(this, prepareBindingSource(options.when), value => this._setActive(value), undefined, 'when');
      } else {
        this._setActive(options.when);
      }
    } catch (error) {
      this.destroy();

      throw error;
    }
  }

  private _setActive(value: unknown): void {
    if (typeof value !== 'boolean') {
      throw new TypeError('Conditional.when must produce a boolean.');
    }

    if (this.destroyed || value === (this._content !== null)) {
      return;
    }

    if (!value) {
      this._setRangeChildren([]);
      this._content?.release();
      this._content = null;

      return;
    }

    const candidate = createRangeContent(this._factory, new Set());

    try {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A user factory may destroy its range after the earlier read.
      if (this.destroyed) {
        candidate.release();

        return;
      }

      this._setRangeChildren(candidate.nodes);
      this._content = candidate;
    } catch (error) {
      candidate.release();

      throw error;
    }
  }
}
