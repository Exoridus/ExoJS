import type { Seconds } from '#core/units';
import type { PointLike } from '#math/PointLike';
import { Vector } from '#math/Vector';
import type { NavigationMovement } from '#navigation/2d/agents/NavigationMovement';
import type { NavigationPolicy } from '#navigation/NavigationPolicy';

import { type CrowdGroup, type CrowdGroupOptions, CrowdPlanner, Group, type Participant } from './crowdGroups';
import type { FlowGrid } from './FlowField';

/** Shared fixed-step work limits. */
export interface CrowdOptions {
  /** Total heap removals for automated routes per step. Defaults to 4096. */
  readonly planningBudget?: number;
  /** Number of reciprocal contact passes (1-16). Defaults to 4. */
  readonly iterations?: number;
  /** Limits simultaneously registered groups. Defaults to 16. */
  readonly maxGroups?: number;
}

/** World units and seconds. NavigationMovement.maxSpeed supplies the speed limit. */
export interface CrowdAgentOptions {
  /** Positive body radius in navigation coordinates. */
  readonly radius: number;
  /** Desired extra gap around the body. Defaults to 10% of radius. */
  readonly separation?: number;
  /** Anticipation time in seconds. Zero disables prediction but retains contact separation. */
  readonly avoidance?: number;
}

/** Persistent local steering request owned by a NavigationCrowd. */
export interface CrowdAgent {
  /** Aim at a waypoint or a sampled field target. No global query is made. */
  seek(x: number, y: number): void;
  /** Cancel steering. The stationary body remains in neighbour queries until removed. */
  stop(): void;
}

class Member implements Participant {
  public group: Group | undefined;
  public route: Participant['route'];
  public automatic = false;
  public slotX = 0;
  public slotY = 0;
  public readonly footprint: number;
  public readonly constraints: Float64Array;
  public slow = 0;
  public freeLeft = Infinity;
  public freeRight = -Infinity;
  public freeTop = Infinity;
  public freeBottom = -Infinity;
  public readonly policy: NavigationPolicy | undefined;
  public readonly radius: number;
  public readonly gap: number;
  public readonly horizon: number;
  public readonly contacts: Int32Array;
  public contactCount = 0;
  public active = false;
  public moving = false;
  public targetX = 0;
  public targetY = 0;
  public x = 0;
  public y = 0;
  public vx = 0;
  public vy = 0;
  public column = 0;
  public row = 0;
  public next = -1;
  public readonly direction = { x: 0, y: 0 };

  public constructor(
    public readonly position: Readonly<PointLike>,
    public readonly movement: NavigationMovement,
    options: CrowdAgentOptions,
    maxNeighbors: number,
    grid: FlowGrid | undefined,
    policy?: NavigationPolicy,
  ) {
    this.contacts = new Int32Array(maxNeighbors);
    this.constraints = new Float64Array(maxNeighbors * 3);
    this.policy = policy;
    this.footprint = grid ? Math.max(1, Math.ceil((options.radius * 2) / grid.cellSize)) : 1;

    if (this.footprint > 16) {
      throw new RangeError('Grid steering supports footprints up to 16 cells wide.');
    }

    this.radius = options.radius;
    this.gap = options.separation ?? this.radius * 0.1;
    this.horizon = options.avoidance ?? 0.35;

    if (!Number.isFinite(this.radius + this.gap + this.horizon) || this.radius <= 0 || this.gap < 0 || this.horizon < 0) {
      throw new RangeError('NavigationCrowd needs a positive radius and non-negative separation and avoidance.');
    }
  }

  public seek(x: number, y: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError('Crowd target must be finite.');
    }

    this.automatic = false;
    this.active = true;
    this.targetX = x;
    this.targetY = y;
  }

  public stop(): void {
    this.automatic = false;
    this.active = false;
    this.halt();
  }

  public halt(): void {
    if (this.moving) {
      this.moving = false;
      this.movement.stop();
    }
  }
}

// Keep a small margin between the soft steering envelope and the final
// contact projection so nearly touching neighbours can still slide.
const CONTACT_MARGIN = 0.85;

const hash = (x: number, y: number): number => Math.imul(x, 73856093) ^ Math.imul(y, 19349663);

/**
 * Fixed-step disc steering. Snapshot first, then request motion through the
 * supplied adapters. Automatic groups plan first. No position writes or physics registration.
 * Register after planning and before physics, or call fixedUpdate directly.
 */
export class NavigationCrowd {
  private readonly members: Member[] = [];
  private heads = new Int32Array(64);
  private readonly nearest: Int32Array;
  private readonly distances: Float64Array;
  private readonly cell = new Vector();
  private stepping = false;
  private readonly planner: CrowdPlanner | undefined;
  private readonly iterations: number;
  private readonly maxGroups: number;
  private readonly target = new Vector();

  /** Actual heap removals during the last fixed step. */
  public get planningWork(): number {
    return this.planner?.work ?? 0;
  }

  /** Number of distinct automatic routes during the last fixed step. */
  public get fieldCount(): number {
    return this.planner?.active ?? 0;
  }

  /** Register a grid-routed group. Compatible destinations and footprints share one field. */
  public createGroup(options: CrowdGroupOptions = {}): CrowdGroup {
    if (options.policy && !this.grid?.nodeAt) {
      throw new Error('Crowd policies require grid nodeAt.');
    }

    if (!this.planner || this.stepping || this.planner.groups.length >= this.maxGroups) {
      throw new Error('Crowd groups require an idle grid crowd with free group capacity.');
    }

    const group = new Group(
      options,
      (p, m, o, g) => this.register(p, m, o, g.policy),
      g => {
        if (this.stepping) {
          throw new Error('Cannot destroy during a crowd step.');
        }

        while (g.size > 0) {
          this.remove(g.members[g.size - 1]!);
        }

        this.planner!.groups.splice(this.planner!.groups.indexOf(g), 1);
        g.dispose();
      },
    );
    this.planner.groups.push(group);

    return group;
  }

  /**
   * Optional grid guard for square footprints up to 16 cells wide. Bounds travel to half a cell
   * per step and rejects swept boxes crossing blocked cells.
   * maxNeighbors limits each query's selection. Other agents can also apply reciprocal braking.
   */
  public constructor(
    private readonly grid?: FlowGrid,
    public readonly maxNeighbors = 8,
    options: CrowdOptions = {},
  ) {
    if (!Number.isSafeInteger(maxNeighbors) || maxNeighbors < 1) {
      throw new RangeError('NavigationCrowd needs a positive integer neighbour limit.');
    }

    const budget = options.planningBudget ?? 4096;
    this.iterations = options.iterations ?? 4;
    this.maxGroups = options.maxGroups ?? 16;

    if (
      !Number.isSafeInteger(budget) ||
      budget < 1 ||
      !Number.isSafeInteger(this.iterations) ||
      this.iterations < 1 ||
      this.iterations > 16 ||
      !Number.isSafeInteger(this.maxGroups) ||
      this.maxGroups < 1
    ) {
      throw new RangeError('Invalid crowd work limits.');
    }

    if (grid) {
      if (!(grid.cellSize > 0) || !Number.isFinite(grid.cellSize)) {
        throw new RangeError('Invalid crowd cell size.');
      }

      this.planner = new CrowdPlanner(grid, budget);
    }

    this.nearest = new Int32Array(maxNeighbors);
    this.distances = new Float64Array(maxNeighbors);
  }

  /** Register once, with a live position and a movement adapter dedicated to this actor. */
  public add(position: Readonly<PointLike>, movement: NavigationMovement, options: CrowdAgentOptions): CrowdAgent {
    return this.register(position, movement, options);
  }

  private register(
    position: Readonly<PointLike>,
    movement: NavigationMovement,
    options: CrowdAgentOptions,
    policy?: NavigationPolicy,
  ): Member {
    if (this.stepping) {
      throw new Error('Cannot add during a crowd step.');
    }

    const member = new Member(position, movement, options, this.maxNeighbors, this.grid, policy);
    this.members.push(member);

    if (this.members.length * 4 > this.heads.length) {
      this.heads = new Int32Array(this.heads.length * 2);
    }

    return member;
  }

  /** Stop and forget an actor without destroying its movement or body. */
  public remove(agent: CrowdAgent): boolean {
    if (this.stepping) {
      throw new Error('Cannot remove during a crowd step.');
    }

    const index = this.members.indexOf(agent as Member);

    if (index === -1) {
      return false;
    }

    const member = this.members[index]!;
    member.group?.detach(member);
    this.members.splice(index, 1);
    agent.stop();

    return true;
  }

  /** Stop outstanding motion on system disable, retaining targets for resume. */
  public onDisable(): void {
    for (const member of this.members) {
      member.halt();
    }
  }

  /** Release movement requests and references on scene teardown. */
  public destroy(): void {
    if (this.stepping) {
      throw new Error('Cannot destroy during a crowd step.');
    }

    this.onDisable();
    this.planner?.clear();

    for (const member of this.members) {
      member.group = undefined;
      member.route = undefined;
    }

    this.members.length = 0;
  }

  /** Read live positions and desired velocities before issuing any movement. */
  public fixedUpdate(step: Seconds): void {
    if (this.stepping || !(step > 0) || !Number.isFinite(step)) {
      return;
    }

    this.stepping = true;

    try {
      // Synchronise tile sources once, before reading any cell costs.
      this.grid?.sync?.();
      this.planner?.plan();

      // A lone actor still needs a fresh target and the same swept wall guard.
      // Skip indexing and pair projection even after a large crowd shrinks.
      if (this.members.length === 1) {
        const member = this.members[0]!;
        this.prepare(member, step);

        this.apply(member, step);

        return;
      }

      const speed = this.index(step);

      for (let i = 0; i < this.members.length; i++) {
        const member = this.members[i]!;

        if (!member.active || member.movement.maxSpeed <= 0) {
          member.halt();
        } else {
          this.steer(member, i, step, speed);
        }
      }

      // Project imminent contacts against both proposed motions, including
      // wall slides. Bounded passes propagate braking along short queues.
      for (let pass = 0; pass < this.iterations; pass++) {
        for (let i = 0; i < this.members.length; i++) {
          const m = this.members[pass % 2 === 0 ? i : this.members.length - 1 - i]!;

          if (m.contactCount && m.active && m.movement.maxSpeed > 0) {
            this.brake(m, step);
          }
        }
      }

      for (const m of this.members) {
        if (m.active && m.movement.maxSpeed > 0) {
          this.apply(m, step);
        }
      }
    } finally {
      this.stepping = false;
    }
  }

  private navigate(m: Member): void {
    const field = m.route!.field;
    m.active = false;

    if (field?.targetAt(m.x, m.y, this.target) !== true) {
      return;
    }

    const group = m.group!;
    const grid = this.grid!;
    const dx = group.x + m.slotX - m.x,
      dy = group.y + m.slotY - m.y;
    // A final local segment may spread arrivals, but must never tunnel
    // through a wall or a forbidden cell to reach a slot.
    const reach = Math.min(16 * grid.cellSize, group.radius * 2 + grid.cellSize * 1.5);

    if (dx * dx + dy * dy <= reach * reach && this.clear(grid, m, dx, dy)) {
      m.targetX = group.x + m.slotX;
      m.targetY = group.y + m.slotY;
    } else {
      m.targetX = this.target.x;
      m.targetY = this.target.y;
    }

    m.active = true;
  }

  private prepare(m: Member, step: Seconds): number {
    const movedX = m.position.x - m.x,
      movedY = m.position.y - m.y;
    m.x = m.position.x;
    m.y = m.position.y;

    if (!Number.isFinite(m.x) || !Number.isFinite(m.y) || !Number.isFinite(m.movement.maxSpeed) || m.movement.maxSpeed < 0) {
      throw new RangeError('Crowd position and speed must be finite and speed non-negative.');
    }

    m.freeLeft = Infinity;

    if (m.automatic) {
      this.navigate(m);
    }

    m.contactCount = 0;
    let dx = m.targetX - m.x;
    let dy = m.targetY - m.y;
    // Measure actual adapter progress. Re-centre at a jammed jamb,
    // then try a short lateral yield for opposing queues.
    const threshold = m.movement.maxSpeed * step * 0.14;

    if (m.active && movedX * movedX + movedY * movedY < threshold * threshold && dx * dx + dy * dy > m.radius * m.radius) {
      m.slow = (m.slow + step) % 1.2;

      if (m.slow > 0.35 && m.slow < 0.7 && this.grid) {
        const offset = (m.footprint - 1) * this.grid.cellSize * 0.5;
        const node = this.grid.pointToNode(m.x - offset, m.y - offset);

        if (node >= 0) {
          this.grid.nodeToPoint(node, this.cell);
          const cx = this.cell.x + offset - m.x,
            cy = this.cell.y + offset - m.y;

          if (cx * cx + cy * cy > threshold * threshold) {
            dx = cx;
            dy = cy;
          }
        }
      } else if (m.slow >= 0.7) {
        const old = dx;
        dx -= dy;
        dy += old;
      }
    } else {
      m.slow = 0;
    }

    const length = Math.sqrt(dx * dx + dy * dy);
    const limit = m.movement.maxSpeed;
    const scale = m.active && length > 0 && limit > 0 ? Math.min(limit / length, 1 / step) : 0;
    // Predict the wall slide too. A follower must not count on the
    // walker ahead continuing through a door jamb at full speed.
    this.constrain(m, dx * scale, dy * scale, step);

    return limit;
  }

  private index(step: Seconds): number {
    let radius = 0;
    let speed = 0;
    let horizon: number = step;

    for (const m of this.members) {
      const limit = this.prepare(m, step);
      m.vx = m.direction.x;
      m.vy = m.direction.y;
      radius = Math.max(radius, m.radius + m.gap);
      speed = Math.max(speed, limit);
      horizon = Math.max(horizon, m.horizon);
    }

    // One bucket spans the maximum closing distance plus both envelopes.
    const size = 2 * (radius + speed * horizon);
    this.heads.fill(-1);

    for (let i = this.members.length - 1; i >= 0; i--) {
      const m = this.members[i]!;
      m.column = Math.floor(m.x / size);
      m.row = Math.floor(m.y / size);
      const key = hash(m.column, m.row) & (this.heads.length - 1);
      m.next = this.heads[key]!;
      this.heads[key] = i;
    }

    return speed;
  }

  private query(m: Member, step: Seconds, maxSpeed: number): number {
    const { nearest, distances, heads, maxNeighbors } = this;
    let count = 0;
    const range = m.radius + m.gap + (m.movement.maxSpeed + maxSpeed) * Math.max(step, m.horizon);
    let remaining = 12 * maxNeighbors + 9;

    // Visit home first. Charge hash collisions and rejected candidates too.
    for (let cell = 0; cell < 9; cell++) {
      const offset = (cell + 4) % 9;
      const x = m.column + (offset % 3) - 1;
      const y = m.row + Math.floor(offset / 3) - 1;
      let index = heads[hash(x, y) & (heads.length - 1)]!;

      while (index !== -1) {
        if (remaining-- === 0) {
          return count;
        }

        const id = index;
        const other = this.members[id]!;
        index = other.next;

        if (other === m || other.column !== x || other.row !== y) {
          continue;
        }

        const dx = m.x - other.x;
        const dy = m.y - other.y;
        const d = dx * dx + dy * dy;

        const reach = range + other.radius + other.gap;

        if (d > reach * reach || (count === maxNeighbors && d >= distances[count - 1]!)) {
          continue;
        }

        let slot = Math.min(count, maxNeighbors - 1);

        while (slot > 0 && distances[slot - 1]! > d) {
          distances[slot] = distances[slot - 1]!;
          nearest[slot] = nearest[slot - 1]!;
          slot--;
        }

        distances[slot] = d;
        nearest[slot] = id;

        if (count < maxNeighbors) {
          count++;
        }
      }
    }

    return count;
  }

  private steer(m: Member, index: number, step: Seconds, maxSpeed: number): void {
    m.contactCount = 0;
    const count = this.query(m, step, maxSpeed);
    let vx = m.vx;
    let vy = m.vy;
    const speed = m.movement.maxSpeed;

    // Project relative approaches onto a conservative closing-speed limit.
    // Nearest constraints go last. Share corrections with moving peers only.
    for (let i = count - 1; i >= 0; i--) {
      const id = this.nearest[i]!;
      const other = this.members[id]!;
      const d = Math.sqrt(this.distances[i]!);

      const fallback = index < id ? 1 : -1;
      const nx = d > 0 ? (other.x - m.x) / d : fallback;
      const ny = d > 0 ? (other.y - m.y) / d : 0;
      const contact = d - m.radius - other.radius - (m.gap + other.gap) * CONTACT_MARGIN;

      if (contact < (speed + maxSpeed) * step) {
        const k = m.contactCount * 3;
        m.constraints[k] = nx;
        m.constraints[k + 1] = ny;
        m.constraints[k + 2] = contact / step;
        m.contacts[m.contactCount++] = id;
      }

      const gap = d - m.radius - other.radius - m.gap - other.gap;
      const horizon = Math.max(step, m.horizon);
      const dx = vx - other.vx;
      const dy = vy - other.vy;
      const approach = dx * nx + dy * ny;
      const limit = gap < 0 ? gap / Math.max(step, 0.12) : gap / horizon;

      if (approach <= limit) {
        continue;
      }

      const share = other.active && other.movement.maxSpeed > 0 ? 0.5 : 1;
      const correction = (approach - limit) * share;
      vx -= nx * correction;
      vy -= ny * correction;

      // A consistent passing side breaks symmetric head-on stalls. Keep
      // an existing lateral preference once a pair is passing each other.
      const lateral = dy * nx - dx * ny;

      if (m.horizon > 0 && approach > 0 && Math.abs(lateral) < approach * 0.5) {
        const side = Math.min(speed * 0.5, correction) * (lateral < -0.05 * speed ? -1 : 1);
        vx -= ny * side;
        vy += nx * side;
      }
    }

    if (vx !== m.vx || vy !== m.vy) {
      this.constrain(m, vx, vy, step);
    }
  }

  private brake(m: Member, step: Seconds): void {
    for (let i = 0; i < m.contactCount; i++) {
      const other = this.members[m.contacts[i]!]!;
      const k = i * 3;
      const nx = m.constraints[k]!,
        ny = m.constraints[k + 1]!;
      const closing = (m.direction.x - other.direction.x) * nx + (m.direction.y - other.direction.y) * ny;
      const limit = m.constraints[k + 2]!;

      if (closing <= limit) {
        continue;
      }

      const share = other.active && other.movement.maxSpeed > 0 ? 0.5 : 1;
      // A small overcorrection propagates pressure down a queue faster.
      const amount = (closing - limit) * share * 1.18;
      this.constrain(m, m.direction.x - nx * amount, m.direction.y - ny * amount, step);

      if (share < 1) {
        this.constrain(other, other.direction.x + nx * amount, other.direction.y + ny * amount, step);
      }
    }
  }

  private apply(m: Member, step: Seconds): void {
    const { x, y } = m.direction;
    const length = Math.sqrt(x * x + y * y);

    if (!(length > 1e-8)) {
      m.halt();

      return;
    }

    m.direction.x = x / length;
    m.direction.y = y / length;
    m.moving = true;
    m.movement.move(m.direction, length * step, step);
  }

  private constrain(m: Member, vx: number, vy: number, step: Seconds): void {
    const grid = this.grid;
    const limit = Math.min(m.movement.maxSpeed, ((grid?.cellSize ?? Infinity) * 0.5) / step);
    const squared = vx * vx + vy * vy;
    const scale = squared > limit * limit ? limit / Math.sqrt(squared) : 1;
    let x = vx * scale;
    let y = vy * scale;

    if (
      grid &&
      (x !== 0 || y !== 0) &&
      !(x >= m.freeLeft && x <= m.freeRight && y >= m.freeTop && y <= m.freeBottom) &&
      !this.clear(grid, m, x * step, y * step, step)
    ) {
      if (x !== 0 && this.clear(grid, m, x * step, 0)) {
        y = 0;
      } else if (y !== 0 && this.clear(grid, m, 0, y * step)) {
        x = 0;
      } else {
        x = y = 0;
      }
    }

    m.direction.x = x;
    m.direction.y = y;
  }

  private clear(grid: FlowGrid, m: Member, dx: number, dy: number, step?: Seconds): boolean {
    const r = m.radius * (1 - 1e-10);
    const start = grid.pointToNode(m.x + Math.min(0, dx) - r, m.y + Math.min(0, dy) - r);
    const end = grid.pointToNode(m.x + Math.max(0, dx) + r, m.y + Math.max(0, dy) + r);

    if (start < 0 || end < 0) {
      return false;
    }

    const left = grid.nodeX(start);
    const top = grid.nodeY(start);
    const right = grid.nodeX(end);
    const bottom = grid.nodeY(end);

    let empty = true;

    for (let row = 0; row <= bottom - top; row++) {
      const y = top + row;

      for (let col = 0; col <= right - left; col++) {
        const x = left + col;
        let blocked = grid.costAt(x, y) <= 0;

        if (!blocked && m.policy) {
          const weight = m.policy.weight(grid.nodeAt!(x, y));
          blocked = !(weight > 0) || !Number.isFinite(weight);
        }

        if (blocked) {
          empty = false;

          // The bounds already test the X and Y axes. For a diagonal sweep
          // the segment normal is the remaining separating axis against a
          // cell expanded by the body radius. Its far corners can be clear.
          if (dx !== 0 && dy !== 0) {
            grid.nodeToPoint(start, this.cell);
            const cx = this.cell.x + (x - left) * grid.cellSize - m.x;
            const cy = this.cell.y + (y - top) * grid.cellSize - m.y;
            const extent = (grid.cellSize * 0.5 + r) * (Math.abs(dx) + Math.abs(dy));

            if (Math.abs(cx * dy - cy * dx) >= extent) {
              continue;
            }
          }

          return false;
        }
      }
    }

    // A wholly free rectangle certifies all subsequent projected velocities
    // inside it for this snapshot. Never cache a diagonal corner exception.
    if (empty && step && m.freeLeft === Infinity && this.members.length > 1) {
      grid.nodeToPoint(start, this.cell);
      const leftEdge = this.cell.x - grid.cellSize * 0.5 - m.x;
      const topEdge = this.cell.y - grid.cellSize * 0.5 - m.y;
      m.freeLeft = (leftEdge + r) / step;
      m.freeTop = (topEdge + r) / step;
      m.freeRight = (leftEdge + (right - left + 1) * grid.cellSize - r) / step;
      m.freeBottom = (topEdge + (bottom - top + 1) * grid.cellSize - r) / step;
    }

    return true;
  }
}
