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
  }
}

const area = (a: Branch, b: Branch): number => {
  const x = Math.max(a.max.x, b.max.x) - Math.min(a.min.x, b.min.x);
  const y = Math.max(a.max.y, b.max.y) - Math.min(a.min.y, b.min.y);
  const z = Math.max(a.max.z, b.max.z) - Math.min(a.min.z, b.min.z);

  return x * y + x * z + y * z;
};

/** Height-balanced dynamic BVH. Node slots and traversal storage grow on demand. */
export class Tree {
  private readonly _pool: Branch[] = [];
  private readonly _free: Branch[] = [];
  private readonly _stack: number[] = [];
  private _root = -1;

  public clear(): void {
    this._pool.length = this._free.length = this._stack.length = 0;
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

    if (this._root < 0) {
      this._root = n.id;

      return;
    }

    let s = this._pool[this._root]!;

    while (!s.body) {
      const a = this._pool[s.left]!,
        b = this._pool[s.right]!;
      s = area(a, n) - area(a, a) < area(b, n) - area(b, b) ? a : b;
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

    const stack = this._stack;
    stack[0] = this._root;
    let count = 1;

    while (count) {
      const n = this._pool[stack[--count]!]!;

      if (!overlaps(bounds, n) || (ray && !ray.crosses(n))) {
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
