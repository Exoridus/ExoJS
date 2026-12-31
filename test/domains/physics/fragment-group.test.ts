import { type FragmentGroup } from '@codexo/exojs/physics';
import { BoxShape, Fracture2D, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { BoxShape3D, Fracture3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { v } from './3d/fixtures';

const cut = { point: v(), normal: v(1) };

type Fragment = PhysicsBody | PhysicsBody3D;

const ownership = <B extends Fragment>(
  domain: string,
  prepare: () => {
    group: FragmentGroup<B>;
    world: { bodies: readonly B[]; remove(b: B): void; add(b: B): B; destroy(): void };
    other: { bodies: readonly B[]; add(b: B): B; destroy(): void };
  },
): void => {
  describe(domain, () => {
    it.each([true, false])('forgets a fragment transferred during cull even when the predicate returns %s', remove => {
      const { group, world, other } = prepare();
      const [moved, kept] = group.bodies;
      const existing = other.bodies[0];
      group.cull(b => {
        if (b !== moved) {
          return false;
        }

        world.remove(b);
        other.add(b);

        return remove;
      });
      expect(group.bodies).toEqual([kept]);
      group.destroy();
      expect(world.bodies).toHaveLength(0);
      expect(other.bodies).toEqual([existing, moved]);
      expect(moved.attached).toBe(true);
      expect(moved.destroyed).toBe(false);
      other.destroy();
      world.destroy();
    });

    it('forgets a fragment transferred by a later predicate without a second visit', () => {
      const { group, world, other } = prepare();
      const existing = other.bodies[0];
      const visited: B[] = [];
      group.cull(b => {
        visited.push(b);

        if (visited.length === 1) {
          return false;
        }

        world.remove(visited[0]);
        other.add(visited[0]);

        return true;
      });
      expect(visited).toHaveLength(2);
      expect(group.bodies).toHaveLength(0);
      expect(world.bodies).toHaveLength(0);
      group.destroy();
      expect(other.bodies).toEqual([existing, visited[0]]);
      expect(visited[0].destroyed).toBe(false);
      other.destroy();
      world.destroy();
    });

    it('keeps the surviving registration when a predicate transfers a body and throws', () => {
      const { group, world, other } = prepare();
      const [moved, kept] = group.bodies;
      const failure = new Error('interrupted cull');
      expect(() =>
        group.cull(b => {
          if (b === moved) {
            world.remove(b);
            other.add(b);

            throw failure;
          }

          return false;
        }),
      ).toThrow(failure);
      expect(group.bodies).toEqual([kept]);
      group.destroy();
      expect(world.bodies).toHaveLength(0);
      expect(moved.attached).toBe(true);
      expect(moved.destroyed).toBe(false);
      other.destroy();
      world.destroy();
    });

    it('does not release a new registration of the same fragment', () => {
      const { group, world, other } = prepare();
      const [reused] = group.bodies;
      const previous = reused.id;
      group.cull(b => {
        if (b === reused) {
          world.remove(b);
          world.add(b);
        }

        return true;
      });
      expect(group.bodies).toHaveLength(0);
      expect(world.bodies).toEqual([reused]);
      expect(reused.id).not.toBe(previous);
      expect(reused.destroyed).toBe(false);
      other.destroy();
      world.destroy();
    });

    it('visits each surviving fragment once when a nested cull shifts the array', () => {
      const { group, world, other } = prepare();
      const all = [...group.bodies];
      const visited: B[] = [];
      group.cull(b => {
        visited.push(b);
        group.cull(candidate => candidate !== b);

        return false;
      });
      expect(visited).toHaveLength(1);
      const kept = visited[0];
      expect(group.bodies).toEqual([kept]);
      expect(all.find(b => b !== kept)?.destroyed).toBe(true);
      expect(world.bodies).toEqual([kept]);
      other.destroy();
      world.destroy();
    });

    it('tolerates destroying the group from inside its own predicate', () => {
      const { group, world, other } = prepare();
      const all = [...group.bodies];
      group.cull(() => {
        group.destroy();

        return true;
      });
      expect(group.bodies).toHaveLength(0);
      expect(world.bodies).toHaveLength(0);
      expect(all.every(b => b.destroyed)).toBe(true);
      other.destroy();
      world.destroy();
    });
  });
};

ownership<PhysicsBody>('2D fragment ownership', () => {
  const shape = new BoxShape(2, 2);
  const world = new PhysicsWorld();
  const group = new Fracture2D(shape, [cut]).activate(world, world.add(new PhysicsBody({ colliders: [{ shape }] })));

  const other = new PhysicsWorld();
  other.add(new PhysicsBody({ colliders: [{ shape }] }));

  return { group, world, other };
});

ownership<PhysicsBody3D>('3D fragment ownership', () => {
  const shape = new BoxShape3D(v(1, 1, 1));
  const world = new PhysicsWorld3D();
  const group = new Fracture3D(shape, [cut]).activate(world, world.add(new PhysicsBody3D({ shape })));

  const other = new PhysicsWorld3D();
  other.add(new PhysicsBody3D({ shape }));

  return { group, world, other };
});
