import type { Body } from './Body';
import { type Aabb3D, overlaps } from './geometry';
import { Vec } from './math';
import type { RayQuery } from './RayQuery';

class Branch {
  public readonly min = new Vec();
  public readonly max = new Vec();
  public left = -1;
  public right = -1;
  public parent = -1;
  public height = 0;
  public area = -0;
  public separated = false;
  public body: Body | null = null;

  public constructor(public readonly id: number) {}

  public merge(a: Branch, b: Branch): void {
    this.left = a.id;
    this.right = b.id;
    a.parent = this.id;
    b.parent = this.id;
    this.min.set(Math.min(a.min.x, b.min.x), Math.min(a.min.y, b.min.y), Math.min(a.min.z, b.min.z));
    this.max.set(Math.max(a.max.x, b.max.x), Math.max(a.max.y, b.max.y), Math.max(a.max.z, b.max.z));
    this.height = 1 + Math.max(a.height, b.height);
    this.separated = !overlaps(a, b);
    this.updateArea();
  }

  public updateArea(): void {
    const x = this.max.x - this.min.x;
    const y = this.max.y - this.min.y;
    const z = this.max.z - this.min.z;
    this.area = x * y + x * z + y * z;
  }
}

/** Height-balanced dynamic BVH. Node slots and traversal storage grow on demand. */
export class Tree {
  private readonly _pool: Branch[] = [];
  private readonly _free: Branch[] = [];
  private readonly _stack: number[] = [];
  private readonly _before: number[] = [];
  private readonly _after: number[] = [];
  private _root = -1;

  public clear(): void {
    this._pool.length = this._free.length = this._stack.length = 0;
    this._before.length = this._after.length = 0;
    this._root = -1;
  }

  public move(body: Body): void {
    const leaf = this._pool[body.proxy];
    const { min, max } = body.bounds;

    if (
      leaf &&
      leaf.min.x <= min.x &&
      leaf.min.y <= min.y &&
      leaf.min.z <= min.z &&
      leaf.max.x >= max.x &&
      leaf.max.y >= max.y &&
      leaf.max.z >= max.z
    ) {
      return;
    }

    if (leaf) {
      this.remove(body);
    }

    const n = this._take();
    n.body = body;
    body.proxy = n.id;
    const pad = body.type === 'static' ? 0 : Math.min(0.1, body.reach * 0.1);
    n.min.set(min.x - pad, min.y - pad, min.z - pad);
    n.max.set(max.x + pad, max.y + pad, max.z + pad);
    n.updateArea();

    if (this._root < 0) {
      this._root = n.id;

      return;
    }

    let s = this._pool[this._root]!;

    while (!s.body) {
      const a = this._pool[s.left]!,
        b = this._pool[s.right]!;
      // Scoring inline avoids boxing each temporary surface area at the call boundary.
      const ax = Math.max(a.max.x, n.max.x) - Math.min(a.min.x, n.min.x);
      const ay = Math.max(a.max.y, n.max.y) - Math.min(a.min.y, n.min.y);
      const az = Math.max(a.max.z, n.max.z) - Math.min(a.min.z, n.min.z);
      const bx = Math.max(b.max.x, n.max.x) - Math.min(b.min.x, n.min.x);
      const by = Math.max(b.max.y, n.max.y) - Math.min(b.min.y, n.min.y);
      const bz = Math.max(b.max.z, n.max.z) - Math.min(b.min.z, n.min.z);
      s = ax * ay + ax * az + ay * az - a.area < bx * by + bx * bz + by * bz - b.area ? a : b;
    }

    const parent = this._take();
    this._replace(s, parent);
    parent.merge(s, n);
    this._balance(parent.parent);
  }

  public remove(body: Body): void {
    const leaf = this._pool[body.proxy]!;
    leaf.body = null;
    body.proxy = -1;
    this._free.push(leaf);

    if (leaf.parent < 0) {
      this._root = -1;

      return;
    }

    const p = this._pool[leaf.parent]!;
    this._replace(p, this._pool[p.left === leaf.id ? p.right : p.left]!);
    this._free.push(p);
    this._balance(p.parent);
  }

  public query(bounds: Aabb3D, out: number[], size = 0, ray?: RayQuery): number {
    if (this._root < 0) {
      return size;
    }

    this._stack[0] = this._root;

    return this._query(bounds, out, size, 1, ray);
  }

  public queryNeighbors(body: Body, out: number[]): number {
    const pool = this._pool;
    const before = this._before;
    const after = this._after;
    let earlier = 0;
    let later = 0;
    let node = pool[body.proxy]!;

    // The tight bounds are inside every ancestor. Disjoint sibling bounds
    // cannot contain contacts. Visit the others in the original right-first order.
    while (node.parent >= 0) {
      const parent = pool[node.parent]!;

      if (!parent.separated) {
        if (parent.left === node.id) {
          before[earlier++] = parent.right;
        } else {
          after[later++] = parent.left;
        }
      }

      node = parent;
    }

    if (earlier + later === 0) {
      return 0;
    }

    for (let i = 0; i < later; i++) {
      this._stack[i] = after[later - i - 1]!;
    }

    for (let i = 0; i < earlier; i++) {
      this._stack[later + i] = before[i]!;
    }

    return this._query(body.bounds, out, 0, earlier + later);
  }

  private _query(bounds: Aabb3D, out: number[], size: number, count: number, ray?: RayQuery): number {
    const stack = this._stack;
    const pool = this._pool;
    const { min, max } = bounds;
    const x0 = min.x,
      y0 = min.y,
      z0 = min.z;
    const x1 = max.x,
      y1 = max.y,
      z1 = max.z;

    while (count) {
      const n = pool[stack[--count]!]!;

      if (
        !(x1 >= n.min.x && x0 <= n.max.x && y1 >= n.min.y && y0 <= n.max.y && z1 >= n.min.z && z0 <= n.max.z) ||
        (ray && !ray.crosses(n))
      ) {
        continue;
      }

      if (n.body) {
        if (overlaps(bounds, n.body.bounds)) {
          out[size++] = n.body.index;
        }
      } else {
        stack[count++] = n.left;
        stack[count++] = n.right;
      }
    }

    return size;
  }

  private _take(): Branch {
    const n = this._free.pop() ?? new Branch(this._pool.length);
    this._pool[n.id] = n;
    n.parent = -1;
    n.height = 0;

    return n;
  }

  private _replace(old: Branch, n: Branch): void {
    n.parent = old.parent;

    if (old.parent < 0) {
      this._root = n.id;

      return;
    }

    const p = this._pool[old.parent]!;

    if (p.left === old.id) {
      p.left = n.id;
    } else {
      p.right = n.id;
    }
  }

  private _balance(id: number): void {
    while (id >= 0) {
      const n = this._pool[id]!,
        a = this._pool[n.left]!,
        b = this._pool[n.right]!;
      id = n.parent;

      if (Math.abs(a.height - b.height) <= 1) {
        n.merge(a, b);
        continue;
      }

      const high = a.height > b.height ? a : b,
        low = high === a ? b : a;
      const c = this._pool[high.left]!,
        d = this._pool[high.right]!;
      this._replace(n, high);
      n.merge(low, c.height < d.height ? c : d);
      high.merge(n, c.height < d.height ? d : c);
    }
  }
}
