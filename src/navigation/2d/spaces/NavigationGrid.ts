import type { Vector } from '#math/Vector';
import type { TileNavigationSpace } from '#navigation/2d/tilemap/TileNavigationSpace';
import type { NavigationPolicy } from '#navigation/NavigationPolicy';
import type { NavigationSpace } from '#navigation/types';

import { GridSpace } from './GridSpace';

/** Group-owned square cost view over GridSpace or TileNavigationSpace. Refreshes its finite window on revision. */
export class NavigationGrid<Tile = unknown> implements NavigationSpace {
  private readonly grid: GridSpace;
  private version = -1;

  public constructor(
    private readonly source: GridSpace | TileNavigationSpace<Tile>,
    public readonly policy: NavigationPolicy,
    public readonly agentSize = 1,
  ) {
    if (!Number.isSafeInteger(agentSize) || agentSize < 1) {
      throw new RangeError('Invalid grid footprint');
    }

    this.grid = new GridSpace(source.width, source.height, source);
    this.sync();
  }

  public sync(): boolean {
    const revision = this.source.revision + this.policy.revision;

    if (this.version === revision) {
      return false;
    }

    const g = this.grid;

    for (let node = 0; node < g.nodeCapacity; node++) {
      const x = g.nodeX(node),
        y = g.nodeY(node);
      g.setCost(x, y, this.source.costAt(x, y) * this.policy.weight(node));
    }

    this.version = revision;

    return true;
  }

  public get revision(): number {
    this.sync();

    return this.version;
  }

  public get nodeCapacity(): number {
    this.sync();

    return this.grid.nodeCapacity;
  }

  public get maxDegree(): number {
    return this.grid.maxDegree;
  }

  public get cellSize(): number {
    return this.grid.cellSize;
  }

  public nodeAt(x: number, y: number): number {
    return this.grid.nodeAt(x, y);
  }

  public nodeX(node: number): number {
    return this.grid.nodeX(node);
  }

  public nodeY(node: number): number {
    return this.grid.nodeY(node);
  }

  public nodeToPoint(node: number, out: Vector): void {
    this.source.nodeToPoint(node, out);
  }

  public pointToNode(x: number, y: number): number {
    return this.source.pointToNode(x, y);
  }

  public nearestNode(x: number, y: number): number {
    return this.source.nearestNode(x, y);
  }

  public costAt(x: number, y: number): number {
    return this.agentSize > 1 && this.clearanceAt(x, y) === 0 ? 0 : this.grid.costAt(x, y);
  }

  public clearanceAt(x: number, y: number): number {
    const space = this.grid.clearanceAt(x, y);

    return space < this.agentSize ? 0 : space;
  }

  public validNode(node: number, size: number): boolean {
    return (
      Number.isInteger(node) && node >= 0 && node < this.grid.nodeCapacity && this.clearanceAt(this.nodeX(node), this.nodeY(node)) >= size
    );
  }

  public neighbors(node: number, size: number, nodes: Int32Array, costs: Float64Array): number {
    return this.grid.neighbors(node, Math.max(this.agentSize, size), nodes, costs);
  }

  /** The native grid metric is a consistent lower bound. @internal */
  public get _consistentHeuristic(): boolean {
    return this.heuristic === NavigationGrid.prototype.heuristic && this.neighbors === NavigationGrid.prototype.neighbors;
  }

  public heuristic(a: number, b: number): number {
    return this.grid.heuristic(a, b);
  }
}
