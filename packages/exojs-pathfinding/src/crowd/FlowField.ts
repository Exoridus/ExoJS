import type { Vector } from '@codexo/exojs';

import { BinaryHeap } from '../core/BinaryHeap';
import type { GridSpace } from '../spaces/GridSpace';

/** The square-grid operations shared by GridSpace and TileNavigationSpace. */
export type FlowGrid = Pick<
  GridSpace,
  'revision' | 'nodeCapacity' | 'cellSize' | 'nodeX' | 'nodeY' | 'nodeToPoint' | 'pointToNode' | 'neighbors' | 'costAt' | 'clearanceAt'
> & { sync?(): boolean };

/**
 * Reverse Dijkstra tree for one destination node and square footprint.
 * Advance once per planning slice. Only settled cells of the current revision
 * can steer, even when a tile edit interrupts a build.
 */
export class FlowField {
  private readonly queue = new BinaryHeap();
  private readonly distance: Float64Array;
  private readonly successor: Int32Array;
  private readonly stamp: Int32Array;
  private readonly adjacent = new Int32Array(8);
  private readonly costs = new Float64Array(8);
  private generation = 0;
  private builtRevision = -1;

  public constructor(
    public readonly space: FlowGrid,
    public readonly goal: number,
    public readonly agentSize = 1,
  ) {
    const capacity = space.nodeCapacity;

    if (!Number.isInteger(goal) || goal < 0 || goal >= capacity || !Number.isSafeInteger(agentSize) || agentSize < 1) {
      throw new RangeError('FlowField needs a valid goal node and positive integer agentSize.');
    }

    this.distance = new Float64Array(capacity);
    this.successor = new Int32Array(capacity);
    this.stamp = new Int32Array(capacity);
  }

  /** True when all reachable cells have been settled, including an empty field for a blocked goal. */
  public get complete(): boolean {
    return this.space.revision === this.builtRevision && this.queue.size === 0;
  }

  /**
   * Returns heap removals consumed (including superseded entries). Each scans
   * at most eight edges. Tile sync and lazy grid clearance are separate costs.
   */
  public advance(budget = 512): number {
    if (!Number.isSafeInteger(budget) || budget < 1) {
      throw new RangeError('FlowField needs a positive integer work budget.');
    }

    const { space, queue, stamp, distance, successor, adjacent, goal, agentSize } = this;
    const revision = space.revision;

    if (revision !== this.builtRevision) {
      queue.clear();

      // Positive stamps are tentative, negative stamps settled. No grid-wide
      // clear on ordinary invalidation, even for an abandoned partial build.
      if (++this.generation > 0x7fffffff) {
        stamp.fill(0);
        this.generation = 1;
      }

      const x = space.nodeX(goal);
      const y = space.nodeY(goal);

      if (agentSize === 1 ? space.costAt(x, y) > 0 : space.clearanceAt(x, y) >= agentSize) {
        distance[goal] = 0;
        successor[goal] = goal;
        stamp[goal] = this.generation;
        queue.push(goal, 0);
      }

      this.builtRevision = revision;
    }

    const generation = this.generation;
    let work = 0;

    while (work < budget && queue.size > 0) {
      work++;
      const node = queue.pop();

      if (stamp[node] === -generation) {
        continue;
      }

      stamp[node] = -generation;
      const x = space.nodeX(node);
      const y = space.nodeY(node);
      const cost = space.costAt(x, y);
      const count = space.neighbors(node, agentSize, adjacent, this.costs);

      for (let i = 0; i < count; i++) {
        const from = adjacent[i]!;

        if (stamp[from] === -generation) {
          continue;
        }

        // Legal steps are symmetric. The reverse relaxation pays for
        // entering node, not for entering the predecessor returned above.
        const diagonal = space.nodeX(from) !== x && space.nodeY(from) !== y;
        const candidate = distance[node]! + (diagonal ? cost * Math.SQRT2 : cost);

        if (stamp[from] === generation && candidate >= distance[from]!) {
          continue;
        }

        stamp[from] = generation;
        distance[from] = candidate;
        successor[from] = node;
        queue.push(from, candidate);
      }
    }

    return work;
  }

  /** Optimal next node, the goal itself on arrival, or -1 while unavailable. */
  public next(node: number): number {
    return this.space.revision === this.builtRevision && this.stamp[node] === -this.generation ? this.successor[node]! : -1;
  }

  /** Remaining traversal cost, or Infinity for stale, unsettled or unreachable cells. */
  public cost(node: number): number {
    return this.next(node) === -1 ? Infinity : this.distance[node]!;
  }

  /** Writes the next cell centre in navigation coordinates. Leaves out untouched on failure. */
  public targetAt(x: number, y: number, out: Vector): boolean {
    const node = this.next(this.space.pointToNode(x, y));

    if (node === -1) {
      return false;
    }

    this.space.nodeToPoint(node, out);

    return true;
  }
}

/**
 * Scene-owned LRU for a small working set of objectives. Grid identity fixes
 * terrain and diagonal policy. Eviction drops ownership without changing a
 * field held by a caller. Revisions rebuild that same field in place.
 */
export class FlowFieldCache {
  private readonly fields: FlowField[] = [];

  public constructor(
    public readonly space: FlowGrid,
    public readonly capacity = 4,
  ) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError('FlowFieldCache needs a positive integer capacity.');
    }
  }

  /** Resolve once per group. Share the returned field across all of its actors. */
  public get(goal: number, agentSize = 1): FlowField {
    for (let i = 0; i < this.fields.length; i++) {
      const field = this.fields[i]!;

      if (field.goal === goal && field.agentSize === agentSize) {
        for (let j = i; j > 0; j--) {
          this.fields[j] = this.fields[j - 1]!;
        }

        this.fields[0] = field;

        return field;
      }
    }

    const field = new FlowField(this.space, goal, agentSize);

    if (this.fields.length === this.capacity) {
      this.fields.pop();
    }

    this.fields.unshift(field);

    return field;
  }
}
