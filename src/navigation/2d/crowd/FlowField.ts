import type { Vector } from '#math/Vector';

import { BinaryHeap } from '#navigation/core/BinaryHeap';
import type { NavigationPolicy } from '#navigation/NavigationPolicy';
import type { GridSpace } from '#navigation/2d/spaces/GridSpace';

/** The square-grid operations shared by GridSpace and TileNavigationSpace. */
export type FlowGrid = Pick<
  GridSpace,
  'revision' | 'nodeCapacity' | 'cellSize' | 'nodeX' | 'nodeY' | 'nodeToPoint' | 'pointToNode' | 'neighbors' | 'costAt' | 'clearanceAt'
> & { nodeAt?(x: number, y: number): number; sync?(): boolean };

/** All cells in the footprint must be permitted, including diagonal side anchors. */
const fits = (space: FlowGrid, x: number, y: number, size: number, policy?: NavigationPolicy): boolean => {
  if (size === 1 ? !(space.costAt(x, y) > 0) : space.clearanceAt(x, y) < size) {
    return false;
  }

  if (!policy) {
    return true;
  }

  if (!space.nodeAt) {
    throw new Error('Crowd policies require grid nodeAt.');
  }

  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const weight = policy.weight(space.nodeAt(x + i, y + j));

      if (!(weight > 0) || !Number.isFinite(weight)) {
        return false;
      }
    }
  }

  return true;
};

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
  private policyRevision = -1;
  private destination: number;

  public get goal(): number {
    return this.destination;
  }

  /**
   * Only private crowd-owned trees can be recycled. Cache clients keep stable handles.
   * @internal
   */
  protected redirect(goal: number): void {
    this.destination = goal;
    this.builtRevision = -1;
  }

  public constructor(
    public readonly space: FlowGrid,
    goal: number,
    public readonly agentSize = 1,
    private readonly policy?: NavigationPolicy,
    private readonly guardCorners = false,
  ) {
    if (policy && !space.nodeAt) {
      throw new Error('Crowd policies require grid nodeAt.');
    }

    this.destination = goal;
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
    return this.current() && this.queue.size === 0;
  }

  /** True only for a partial build on the current grid and policy revisions. */
  public get building(): boolean {
    return this.current() && this.queue.size > 0;
  }

  private current(): boolean {
    return this.space.revision === this.builtRevision && (this.policy?.revision ?? 0) === this.policyRevision;
  }

  private permits(x: number, y: number, fx: number, fy: number, diagonal: boolean): boolean {
    const { space, agentSize, policy } = this;

    if (policy && !fits(space, fx, fy, agentSize, policy)) {
      return false;
    }

    return !diagonal || (fits(space, x, fy, agentSize, policy) && fits(space, fx, y, agentSize, policy));
  }

  private refresh(): void {
    const { space, queue, stamp, distance, successor, goal, agentSize } = this;
    const revision = space.revision;

    const version = this.policy?.revision ?? 0;

    if (revision !== this.builtRevision || version !== this.policyRevision) {
      this.policyRevision = version;
      queue.clear();

      // Positive stamps are tentative, negative stamps settled. No grid-wide
      // clear on ordinary invalidation, even for an abandoned partial build.
      if (++this.generation > 0x7fffffff) {
        stamp.fill(0);
        this.generation = 1;
      }

      const x = space.nodeX(goal);
      const y = space.nodeY(goal);

      if (fits(space, x, y, agentSize, this.policy)) {
        distance[goal] = 0;
        successor[goal] = goal;
        stamp[goal] = this.generation;
        queue.push(goal, 0);
      }

      this.builtRevision = revision;
    }
  }

  /**
   * Returns heap removals consumed (including superseded entries). Each scans
   * at most eight edges. Tile sync and lazy grid clearance are separate costs.
   */
  public advance(budget = 512): number {
    if (!Number.isSafeInteger(budget) || budget < 1) {
      throw new RangeError('FlowField needs a positive integer work budget.');
    }

    const { space, queue, stamp, distance, successor, adjacent, agentSize } = this;
    this.refresh();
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
      const cost = space.costAt(x, y) * (this.policy?.weight(node) ?? 1);
      const count = space.neighbors(node, agentSize, adjacent, this.costs);

      for (let i = 0; i < count; i++) {
        const from = adjacent[i]!;

        if (stamp[from] === -generation) {
          continue;
        }

        // Legal steps are symmetric. The reverse relaxation pays for
        // entering node, not for entering the predecessor returned above.
        const fx = space.nodeX(from),
          fy = space.nodeY(from);
        const diagonal = fx !== x && fy !== y;

        if ((this.guardCorners || this.policy) && !this.permits(x, y, fx, fy, diagonal)) {
          continue;
        }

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
    return this.current() && this.stamp[node] === -this.generation ? this.successor[node]! : -1;
  }

  /** Remaining traversal cost, or Infinity for stale, unsettled or unreachable cells. */
  public cost(node: number): number {
    return this.next(node) === -1 ? Infinity : this.distance[node]!;
  }

  /** Converts a body centre to a top-left anchor and writes the next footprint centre. Leaves out untouched on failure. */
  public targetAt(x: number, y: number, out: Vector): boolean {
    const offset = (this.agentSize - 1) * this.space.cellSize * 0.5;
    const node = this.next(this.space.pointToNode(x - offset, y - offset));

    if (node === -1) {
      return false;
    }

    this.space.nodeToPoint(node, out);
    out.x += offset;
    out.y += offset;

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
