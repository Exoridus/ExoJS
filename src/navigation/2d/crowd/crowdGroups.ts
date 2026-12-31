import type { PointLike } from '#math/PointLike';
import type { NavigationMovement } from '#navigation/2d/agents/NavigationMovement';
import type { NavigationPolicy } from '#navigation/NavigationPolicy';

import { FlowField, type FlowGrid } from './FlowField';
import type { CrowdAgent, CrowdAgentOptions } from './NavigationCrowd';

/** Grid routing options. Share a policy instance to share its fields. */
export interface CrowdGroupOptions {
  /** Radius of a disc of arrival slots around the destination, in world units. */
  readonly goalRadius?: number;
  /** A revisioned cell policy, e.g. NavigationPolicy. */
  readonly policy?: NavigationPolicy;
}

/** One command for many bodies. Individual commands override it until the next group command. */
export interface CrowdGroup {
  readonly size: number;
  add(position: Readonly<PointLike>, movement: NavigationMovement, options: CrowdAgentOptions): CrowdAgent;
  /** Replace the destination immediately. */
  seek(x: number, y: number): void;
  /** Read a live target once per step. Cell changes coalesce during a build. */
  follow(target: Readonly<PointLike>): void;
  /** Stop all members while keeping them registered as stationary neighbours. */
  stop(): void;
  /** Remove all members and release the target. Bodies remain application-owned. */
  destroy(): void;
}

export class RouteField extends FlowField {
  public users = 0;

  public constructor(
    grid: FlowGrid,
    goal: number,
    size: number,
    public readonly profile?: NavigationPolicy,
  ) {
    super(grid, goal, size, profile, true);
  }

  public reuse(goal: number): void {
    this.redirect(goal);
  }
}

class Route {
  public field: RouteField | undefined;
  public count = 0;
  public goal = -1;

  public constructor(public readonly size: number) {}
}

export interface Participant extends CrowdAgent {
  group: Group | undefined;
  route: Route | undefined;
  automatic: boolean;
  slotX: number;
  slotY: number;
  readonly footprint: number;
  readonly radius: number;
}

export class Group implements CrowdGroup {
  public readonly members: Participant[] = [];
  public readonly routes: Route[] = [];
  public readonly policy: NavigationPolicy | undefined;
  public readonly radius: number;
  public x = 0;
  public y = 0;
  private target: Readonly<PointLike> | undefined;
  private enabled = false;
  private changed = false;
  private disposed = false;
  private allocate = false;
  private firstSlot = 0;
  private slotCount = 0;

  public constructor(
    options: CrowdGroupOptions,
    private readonly register: (p: Readonly<PointLike>, m: NavigationMovement, o: CrowdAgentOptions, g: Group) => Participant,
    private readonly release: (group: Group) => void,
  ) {
    this.radius = options.goalRadius ?? 0;
    this.policy = options.policy;

    if (!Number.isFinite(this.radius) || this.radius < 0) {
      throw new RangeError('Invalid crowd goal radius.');
    }
  }

  public get size(): number {
    return this.members.length;
  }

  public add(position: Readonly<PointLike>, movement: NavigationMovement, options: CrowdAgentOptions): CrowdAgent {
    this.check();
    const member = this.register(position, movement, options, this);
    let route = this.routes.find(r => r.size === member.footprint);

    if (!route) {
      route = new Route(member.footprint);
      this.routes.push(route);
    }

    route.count++;
    member.route = route;
    member.group = this;
    member.automatic = true;
    this.members.push(member);
    this.allocate = true;

    return member;
  }

  public detach(m: Participant): void {
    this.members.splice(this.members.indexOf(m), 1);
    const route = m.route!;

    if (--route.count === 0) {
      this.routes.splice(this.routes.indexOf(route), 1);
    }

    m.group = undefined;
    m.route = undefined;
    this.allocate = true;
  }

  public follow(target: Readonly<PointLike>): void {
    this.seek(target.x, target.y);
    this.target = target;
  }

  public seek(x: number, y: number): void {
    this.check();

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError('Invalid group destination.');
    }

    this.target = undefined;
    this.x = x;
    this.y = y;
    this.changed = true;
    this.enabled = true;

    for (const member of this.members) {
      member.automatic = true;
    }
  }

  public stop(): void {
    this.check();
    this.target = undefined;
    this.enabled = false;

    for (const member of this.members) {
      member.stop();
    }
  }

  public destroy(): void {
    if (!this.disposed) {
      this.release(this);
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.target = undefined;
    this.routes.length = 0;
    this.members.length = 0;
  }

  private check(): void {
    if (this.disposed) {
      throw new Error('Crowd group was destroyed.');
    }
  }

  public assignSlots(groups: readonly Group[]): void {
    if (!this.enabled || this.radius === 0 || !Number.isFinite(this.x) || !Number.isFinite(this.y)) {
      return;
    }

    // Groups that rally on the same disc divide its slots by registration order.
    let first = 0,
      count = 0;

    for (const g of groups) {
      if (g === this) {
        first = count;
      }

      if (g.enabled && g.x === this.x && g.y === this.y && g.radius === this.radius) {
        count += g.size;
      }
    }

    if (this.allocate || this.firstSlot !== first || this.slotCount !== count) {
      // Stable until membership changes. Uniform area per slot in an open disc.
      for (let i = 0; i < this.size; i++) {
        const m = this.members[i]!;
        const r = Math.max(0, this.radius - m.radius) * Math.sqrt((first + i) / count);
        const angle = (first + i) * 2.399963229728653;
        m.slotX = r * Math.cos(angle);
        m.slotY = r * Math.sin(angle);
      }

      this.firstSlot = first;
      this.slotCount = count;
      this.allocate = false;
    }
  }

  public prepare(grid: FlowGrid): void {
    if (this.target) {
      this.x = this.target.x;
      this.y = this.target.y;
    }

    for (const route of this.routes) {
      const offset = (route.size - 1) * grid.cellSize * 0.5;
      const goal =
        this.enabled && Number.isFinite(this.x) && Number.isFinite(this.y) ? grid.pointToNode(this.x - offset, this.y - offset) : -1;

      // Do not starve distant followers if a beacon crosses cells faster than
      // the budget can settle a tree. Explicit commands always supersede it.
      if (goal < 0 || this.changed || route.field?.building !== true) {
        route.goal = goal;
      }

      if (route.goal !== route.field?.goal) {
        route.field = undefined;
      }

      if (route.field) {
        route.field.users++;
      }
    }

    this.changed = false;
  }
}

/** Private pool. Pin live trees before redirecting unused storage. */
export class CrowdPlanner {
  public readonly groups: Group[] = [];
  private readonly fields: RouteField[] = [];
  private cursor = 0;
  public work = 0;
  public active = 0;

  public constructor(
    private readonly grid: FlowGrid,
    private readonly budget: number,
  ) {}

  public clear(): void {
    for (const g of this.groups) {
      g.dispose();
    }

    this.groups.length = this.fields.length = 0;
    this.active = this.work = 0;
  }

  public plan(): void {
    const fields = this.fields;

    if (this.groups.length === 0) {
      fields.length = this.active = this.work = 0;

      return;
    }

    for (const field of fields) {
      field.users = 0;
    }

    for (const group of this.groups) {
      group.prepare(this.grid);
    }

    for (const group of this.groups) {
      group.assignSlots(this.groups);

      for (const route of group.routes) {
        if (route.goal < 0 || route.field) {
          continue;
        }

        let spare: RouteField | undefined;

        for (const field of fields) {
          if (field.agentSize !== route.size || field.profile !== group.policy) {
            continue;
          }

          if (field.goal === route.goal) {
            route.field = field;
            break;
          }

          if (!field.users) {
            spare = field;
          }
        }

        if (!route.field) {
          if (spare) {
            spare.reuse(route.goal);
            route.field = spare;
          } else {
            route.field = new RouteField(this.grid, route.goal, route.size, group.policy);
            fields.push(route.field);
          }
        }

        route.field.users++;
      }
    }

    let count = 0;

    for (const f of fields) {
      if (f.users) {
        fields[count++] = f;
      }
    }

    fields.length = this.active = count;
    this.work = 0;

    for (let i = 0; i < count && this.work < this.budget; i++) {
      this.cursor %= count;
      const field = fields[this.cursor++]!;

      if (!field.complete) {
        this.work += field.advance(Math.ceil((this.budget - this.work) / (count - i)));
      }
    }
  }
}
