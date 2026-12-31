import { SceneNode } from '@codexo/exojs';
import { Matrix4 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { Transform3D } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { Node3D } from '#rendering/3d/Node3D';

const origin = new Vector3();

describe('spatial hierarchy and transform ownership', () => {
  test('nested transforms include every ancestor after local matrix queries', () => {
    const root = new Node3D().setPosition(10, 0, 0).setRotationEuler(Math.PI / 2);
    const child = new Node3D().setPosition(0, 0, 4).setScale(2);
    const grandchild = new Node3D().setPosition(0, 0, 3);
    root.addChild(child);
    child.addChild(grandchild);
    // Reading a local matrix must not consume the world invalidation.
    root.transform.getLocalMatrix();
    child.transform.getLocalMatrix();
    grandchild.transform.getLocalMatrix();
    let position = grandchild.getWorldMatrix().transformPoint(origin, new Vector3());
    expect(position.x).toBeCloseTo(20, 12);
    expect(position.z).toBeCloseTo(0, 12);
    child.position.z = 5;
    child.transform.getLocalMatrix();
    position = grandchild.getWorldMatrix().transformPoint(origin, position);
    expect(position.x).toBeCloseTo(21, 12);
  });

  test('direct vector/quaternion component mutations invalidate exactly the changed world path', () => {
    const root = new Node3D();
    const a = new Node3D();
    const b = new Node3D();
    root.addChild(a, b).updateWorldTransforms();
    const rootVersion = root.getWorldVersion();
    const aVersion = a.getWorldVersion();
    const bVersion = b.getWorldVersion();
    const content = root.contentVersion;
    a.position.x = 2;
    expect(root.contentVersion).toBeGreaterThan(content);
    root.updateWorldTransforms();
    expect(root.getWorldVersion()).toBe(rootVersion);
    expect(a.getWorldVersion()).toBeGreaterThan(aVersion);
    expect(b.getWorldVersion()).toBe(bVersion);
    const unchanged = a.getWorldVersion();
    a.position.x = 2;
    expect(a.getWorldVersion()).toBe(unchanged);
    a.rotation.y = Math.sin(Math.PI / 4);
    a.rotation.w = Math.cos(Math.PI / 4);
    expect(a.getWorldVersion()).toBeGreaterThan(unchanged);
  });

  test('reparenting preserves local state and changes world state even for equally positioned parents', () => {
    const root = new Node3D();
    const a = new Node3D().setPosition(3, 0, 0);
    const b = new Node3D().setPosition(7, 0, 0);
    const child = new Node3D().setPosition(2, 0, 0);
    root.addChild(a, b);
    a.addChild(child);
    expect(child.getWorldMatrix().elements[12]).toBe(5);
    const previous = child.getWorldVersion();
    b.addChild(child);
    expect(child.getWorldMatrix().elements[12]).toBe(9);
    expect(child.getWorldVersion()).toBeGreaterThan(previous);
    expect(child.position.x).toBe(2);
    child.removeFromParent();
    expect(child.getWorldMatrix().elements[12]).toBe(2);
    expect(a.children).toEqual([]);
    expect(b.children).toEqual([]);
  });

  test('dimensional and cycle admission is atomic across multiple children', () => {
    const root = new Node3D();
    const a = new Node3D();
    const b = new Node3D();
    const ordinary = new SceneNode();
    root.addChild(a);
    expect(() => a.addChild(b, root)).toThrow('cycle');
    expect(b.parent).toBeNull();
    expect(() => a.addChild(b, ordinary as unknown as Node3D)).toThrow(TypeError);
    expect(b.parent).toBeNull();
    expect(() => root.addChild(root)).toThrow('cycle');
    expect(root.children).toEqual([a]);
  });

  test('children are stable read-only snapshots and ordinary nodes can parent renderable subclasses', () => {
    class Renderable extends Node3D {}
    const parent = new Renderable();
    const child = new Renderable();
    const before = parent.children;
    parent.addChild(child, child);
    const after = parent.children;
    expect(before).toEqual([]);
    expect(after).toEqual([child]);
    expect(parent.children).toBe(after);
    expect(Object.isFrozen(after)).toBe(true);
    parent.removeChild(child);
    expect(after).toEqual([child]);
  });

  test('a leaf is checked again after departure observers make it an ancestor of the destination', () => {
    const source = new Node3D();
    const destination = new Node3D();
    const child = new Node3D();
    source.addChild(child);
    const release = source._observeStructure(node => {
      if (node === child && child.parent === null) {
        child.addChild(destination);
      }
    });

    try {
      expect(() => destination.addChild(child)).toThrow('cycle');
      expect(child.parent).toBeNull();
      expect(destination.parent).toBe(child);
      expect(child.children).toEqual([destination]);
      expect(source.children).toEqual([]);
    } finally {
      release();
      source.destroy();
      child.destroy();
    }
  });

  test('visibility propagates without changing world transform versions', () => {
    const root = new Node3D();
    const child = new Node3D();
    root.addChild(child);
    const version = child.getWorldVersion();
    root.visible = false;
    expect(child.worldVisible).toBe(false);
    expect(child.getWorldVersion()).toBe(version);
    root.visible = true;
    expect(child.worldVisible).toBe(true);
  });

  test('a singular world inverse fails atomically and extreme finite scales are supported', () => {
    const node = new Node3D().setPosition(5, 6, 7).setScale(0, 1, 1);
    const out = new Vector3(8, 9, 10);
    const matrix = new Matrix4();
    expect(() => node.transform.toLocal(origin, out)).toThrow(RangeError);
    expect([out.x, out.y, out.z]).toEqual([8, 9, 10]);
    expect(() => node.transform.getInverseWorldMatrix(matrix)).toThrow(RangeError);
    expect([...matrix.elements]).toEqual([...new Matrix4().elements]);
    node.position.set(0, 0, 0);
    node.scale.set(1e-250, 1e250, -2);
    node.transform.toLocal(new Vector3(1e-250, 1e250, -2), out);
    expect([out.x, out.y, out.z]).toEqual([1, 1, 1]);
  });

  test('a standalone transform remains independent of scene allocation and accepts origin pivots', () => {
    const transform = new Transform3D().setPosition(3, 4, 5).setScale(2);
    transform.origin.set(1, 1, 1);
    const out = transform.toWorld(new Vector3(2, 2, 2), new Vector3());
    expect([out.x, out.y, out.z]).toEqual([5, 6, 7]);
    expect(transform.getWorldMatrix()).toBe(transform.getLocalMatrix());
  });

  test('deep traversal, synchronization and destruction do not recurse on the JavaScript stack', () => {
    const root = new Node3D();
    let leaf = root;

    for (let index = 0; index < 12000; index++) {
      const child = new Node3D().setPosition(1, 0, 0);
      leaf.addChild(child);
      leaf = child;
    }

    expect(leaf.getWorldMatrix().elements[12]).toBe(12000);
    let count = 0;
    root.traverse(() => count++);
    expect(count).toBe(12001);
    root.destroy();
    expect(root.destroyed).toBe(true);
    expect(leaf.destroyed).toBe(true);
    expect(root.children).toEqual([]);
    expect(() => root.addChild(new Node3D())).toThrow('destroyed');
    expect(() => leaf.getWorldMatrix()).toThrow('destroyed');
    root.destroy();
  });

  test('sibling removal remains correct in arbitrary order', () => {
    const root = new Node3D();
    const nodes = Array.from({ length: 4000 }, () => new Node3D());
    root.addChild(...nodes);

    for (let index = 0; index < nodes.length; index += 2) {
      root.removeChild(nodes[index]!);
    }

    expect(root.children).toEqual(nodes.filter((_node, index) => index % 2 === 1));
    root.destroy();
    expect(nodes[1]!.destroyed).toBe(true);
    expect(nodes[0]!.destroyed).toBe(false);
  });

  test('teardown completes after a throwing child and traverse rejects structural mutation', () => {
    class Throwing extends Node3D {
      public override destroy(): void {
        super.destroy();

        throw new Error('child failure');
      }
    }

    const root = new Node3D();
    const a = new Throwing();
    const b = new Node3D();
    root.addChild(a, b);
    expect(() =>
      root.traverse(node => {
        if (node === root) {
          root.removeChild(b);
        }
      }),
    ).toThrow('structure');
    root.addChild(b);
    expect(() => root.destroy()).toThrow('child failure');
    expect(root.destroyed).toBe(true);
    expect(a.destroyed).toBe(true);
    expect(b.destroyed).toBe(true);
  });

  test('destroy observers all run once after descendants, even when a listener throws', () => {
    const root = new Node3D();
    const child = new Node3D();
    const events: string[] = [];
    root.addChild(child);
    child.onDestroy.add(() => events.push('child'));
    root.onDestroy.add(() => {
      events.push('first');

      throw new Error('observer failure');
    });
    root.onDestroy.add(() => events.push('second'));
    expect(() => root.destroy()).toThrow('observer failure');
    root.destroy();
    expect(events).toEqual(['child', 'first', 'second']);
    expect(() => root.onDestroy).toThrow('destroyed');
  });

  test('deep subtree destruction batches structural propagation and releases the whole branch', () => {
    const root = new Node3D();
    const leaf = new Node3D();
    let branch = leaf;

    for (let depth = 0; depth < 20000; depth++) {
      const parent = new Node3D();
      parent.addChild(branch);
      branch = parent;
    }

    root.addChild(branch);
    let structuralNotifications = 0;
    const release = root._observeStructure(() => structuralNotifications++);
    branch.destroy();
    expect(leaf.destroyed).toBe(true);
    expect(branch.destroyed).toBe(true);
    expect(root.children).toEqual([]);
    expect(structuralNotifications).toBeLessThanOrEqual(2);
    release();
    root.destroy();
  });
});
