import type { LoaderScope } from '#assets/LoaderScope';
import { synchronizeNode } from '#core/nodeDemand';
import {
  afterRangeIndex,
  claimRangeNode,
  hasStructuralAncestor,
  moveRangeNode,
  type NativeRangeMount,
  nodeRangeChildren,
  rangeOwner,
  registerNodeRange,
  releaseRangeNode,
  unregisterNodeRange,
} from '#core/nodeRanges';
import type { Rectangle } from '#math/Rectangle';

import type { Container } from './Container';
import { type AssetScopeValidation, RenderNode } from './RenderNode';

/**
 * A structural insertion anchor. Its rows are real siblings in the surrounding
 * native parent, so layout, input and transforms use that parent directly.
 * Move or remove the range as a unit; individual owned rows cannot be stolen.
 * Detaching preserves rows. The creator of each row controls its lifetime.
 */
export class NodeRange extends RenderNode implements NativeRangeMount {
  private _rangeNodes: readonly RenderNode[] = [];
  private _moving = false;

  public constructor() {
    super();
    this.visible = false;
    registerNodeRange(this, this);
  }

  public get anchor(): RenderNode {
    return this;
  }

  public get nodes(): readonly RenderNode[] {
    return this._rangeNodes;
  }

  public get rangeChildren(): readonly RenderNode[] {
    synchronizeNode(this);

    return this._rangeNodes;
  }

  /** Validate all ownership before publishing a replacement range. @internal */
  public _setRangeChildren(nodes: readonly RenderNode[]): void {
    const unique = new Set<RenderNode>();
    const parent = this.parent;

    for (const node of nodes) {
      if (!(node instanceof RenderNode) || node.destroyed || node === this || unique.has(node)) {
        throw new TypeError('A structural range requires distinct live native nodes.');
      }

      unique.add(node);
      const owner = rangeOwner(node);

      if ((owner !== undefined && owner !== this) || (node.parent !== null && (owner !== this || node.parent !== parent))) {
        throw new TypeError('A structural range cannot claim a node already owned by another parent or range.');
      }

      if (hasStructuralAncestor(this, node)) {
        throw new TypeError('A structural range cannot contain its native or logical ancestor.');
      }

      // Reject incompatible resources before detaching an existing focused row.
      if (parent !== null) {
        node._validateAssetScope(parent._getAssetScope());
      }
    }

    const previous = this._rangeNodes;
    const prospective = Object.freeze([...nodes]);
    const failures: unknown[] = [];

    try {
      for (const node of previous) {
        if (!unique.has(node)) {
          moveRangeNode(node, () => node.parent?.removeChild(node));
          releaseRangeNode(node, this);
        }
      }

      this._rangeNodes = prospective;

      for (const node of prospective) {
        claimRangeNode(node, this);
      }

      this.reposition();
    } catch (error) {
      failures.push(error);

      for (const node of prospective) {
        if (!previous.includes(node)) {
          try {
            moveRangeNode(node, () => node.parent?.removeChild(node));
          } catch (error_) {
            failures.push(error_);
          }

          releaseRangeNode(node, this);
        }
      }

      this._rangeNodes = previous;

      for (const node of previous) {
        if (!node.destroyed) {
          claimRangeNode(node, this);
        }
      }

      try {
        this.reposition();
      } catch (error_) {
        failures.push(error_);
      }

      if (failures.length > 1) {
        throw new AggregateError(failures, 'Native range publication and rollback failed.', { cause: error });
      }

      throw error;
    }

    this._markStructureDirty();
  }

  public override _setParent(parent: Container | null): void {
    super._setParent(parent);
    this.reposition();
  }

  /** Validate all rows before an outer Container detaches or publishes this range. @internal */
  public override _validateAssetScope(scope: LoaderScope | null, validation?: AssetScopeValidation): void {
    super._validateAssetScope(scope, validation);

    for (const node of this._rangeNodes) {
      node._validateAssetScope(scope, validation);
    }
  }

  /** @internal */
  public reposition(): void {
    if (this._moving) {
      return;
    }

    this._moving = true;

    try {
      const parent = this.parent;

      if (parent === null) {
        for (const node of this._rangeNodes) {
          moveRangeNode(node, () => node.parent?.removeChild(node));
        }

        return;
      }

      let index = parent._getChildIndex(this) + 1;

      for (const node of this._rangeNodes) {
        if (node.destroyed) {
          continue;
        }

        if (node.parent !== parent || parent._getChildIndex(node) !== index) {
          moveRangeNode(node, () => parent.addChildAt(node, index));
        }

        if (node.parent !== parent || node.destroyed) {
          throw new TypeError('A structural range row changed ownership while it was being attached.');
        }

        index = afterRangeIndex(node, parent);
      }
    } finally {
      this._moving = false;
    }
  }

  /** @internal */
  public releaseDestroyed(node: RenderNode): void {
    releaseRangeNode(node, this);
    this._rangeNodes = Object.freeze(this._rangeNodes.filter(row => row !== node));
  }

  public override getBounds(out?: Rectangle): Rectangle {
    synchronizeNode(this);
    this._bounds.reset();

    for (const node of this._rangeNodes) {
      if (!node.destroyed && (node.visible || nodeRangeChildren(node) !== null)) {
        this._bounds.addRect(node.getBounds());
      }
    }

    const bounds = this._bounds.getRect();

    return out === undefined ? bounds : out.copy(bounds);
  }

  public override contains(x: number, y: number): boolean {
    synchronizeNode(this);

    return this._rangeNodes.some(node => !node.destroyed && (node.visible || nodeRangeChildren(node) !== null) && node.contains(x, y));
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._setRangeChildren([]);
    unregisterNodeRange(this);
    super.destroy();
  }
}
