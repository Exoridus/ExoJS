import { bindProperty } from '#core/bindProperty';
import { Observable } from '#core/Observable';
import { SceneNode } from '#core/SceneNode';
import { Matrix } from '#math/Matrix';
import { Vector } from '#math/Vector';
import { Container } from '#rendering/Container';
import { Drawable } from '#rendering/Drawable';
import { RetainedContainer } from '#rendering/RetainedContainer';

interface Pose {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  originX: number;
  originY: number;
  shearX: number;
  shearY: number;
}

/** Scalar point operations, independent of Matrix multiplication and node caches. */
const applyPose = (pose: Pose, x: number, y: number): readonly [number, number] => {
  const localX = x - pose.originX;
  const localY = y - pose.originY;
  const basisX = localX * pose.scaleX + localY * Math.tan((pose.shearY * Math.PI) / 180);
  const basisY = localX * Math.tan((pose.shearX * Math.PI) / 180) + localY * pose.scaleY;
  const angle = (-pose.rotation * Math.PI) / 180;

  return [basisX * Math.cos(angle) - basisY * Math.sin(angle) + pose.x, basisX * Math.sin(angle) + basisY * Math.cos(angle) + pose.y];
};

const setPose = (node: SceneNode, pose: Pose): void => {
  node.setPosition(pose.x, pose.y);
  node.setRotation(pose.rotation);
  node.setScale(pose.scaleX, pose.scaleY);
  node.setOrigin(pose.originX, pose.originY);
  node.setShear(pose.shearX, pose.shearY);
};

const parentPose: Pose = { x: 117, y: -38, rotation: 23, scaleX: -2, scaleY: 3, originX: 7, originY: -9, shearX: 14, shearY: -8 };
const childPose: Pose = { x: -18, y: 42, rotation: -47, scaleX: 0.3, scaleY: -1.5, originX: -4, originY: 11, shearX: -19, shearY: 6 };

describe('owned Transform2D', () => {
  test('has deterministic 2D identity without an instance dimension field', () => {
    const node = new SceneNode();

    expect(node.transformDimension).toBe('2d');
    expect(Object.hasOwn(node, 'transformDimension')).toBe(false);
    node.destroy();
  });

  test('is stable and shares every vector with the direct node API', () => {
    const node = new SceneNode();
    const transform = node.transform;

    expect(node.transform).toBe(transform);
    expect(transform.position).toBe(node.position);
    expect(transform.scale).toBe(node.scale);
    expect(transform.origin).toBe(node.origin);
    transform.position.set(13, 27);
    transform.scale.set(2, 3);
    transform.origin.set(4, 5);
    transform.rotation = 37;
    transform.setShear(12, -9);
    expect([node.x, node.y, node.scale.x, node.scale.y, node.origin.x, node.origin.y, node.rotation, node.shearX, node.shearY]).toEqual([
      13, 27, 2, 3, 4, 5, 37, 12, -9,
    ]);
    node.setPosition(-1, -2).setRotation(90).setShear(-14, 23);
    expect([transform.position.x, transform.position.y, transform.rotation, transform.shearX, transform.shearY]).toEqual([
      -1, -2, 90, -14, 23,
    ]);
    node.destroy();
  });

  test('copies local matrices into caller storage without publishing the cache', () => {
    const node = new SceneNode().setPosition(3, 4);
    const result = new Matrix();

    expect(node.transform.getLocalMatrix(result)).toBe(result);
    expect(result).not.toBe(node.getTransform());
    result.x = 100;
    expect(node.getTransform().x).toBe(3);
    node.destroy();
  });

  test('synchronizes pending native bindings when reading a local matrix', () => {
    const node = new SceneNode();
    const position = new Observable(2);
    const shear = new Observable(0);
    const transform = node.transform;
    bindProperty(node, 'x', position);
    bindProperty(node, 'shearX', shear);
    position.value = 19;
    shear.value = 45;

    const matrix = transform.getLocalMatrix(new Matrix());

    expect(matrix.x).toBe(19);
    expect(matrix.c).toBeCloseTo(1, 12);
    node.destroy();
    expect(position.subscriberCount).toBe(0);
    expect(shear.subscriberCount).toBe(0);
  });

  test.each([false, true])('matches independent nested point mapping across retained boundary=%s', retained => {
    const parent = retained ? new RetainedContainer() : new Container();
    const child = new Drawable();
    parent.addChild(child);
    setPose(parent, parentPose);
    setPose(child, childPose);
    const mapped = new Vector();
    const restored = new Vector();
    const inverse = new Matrix();

    for (const [x, y] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [-7.3, 41.2],
      [125, -317],
    ]) {
      const local = applyPose(childPose, x!, y!);
      const world = applyPose(parentPose, local[0], local[1]);

      child.transform.toWorld(x!, y!, mapped);
      expect(mapped.x).toBeCloseTo(world[0], 10);
      expect(mapped.y).toBeCloseTo(world[1], 10);
      child.transform.toLocal(world[0], world[1], restored);
      expect(restored.x).toBeCloseTo(x!, 10);
      expect(restored.y).toBeCloseTo(y!, 10);
      child.transform.getInverseWorldMatrix(inverse);
      restored.set(world[0], world[1]).transform(inverse);
      expect(restored.x).toBeCloseTo(x!, 10);
      expect(restored.y).toBeCloseTo(y!, 10);
    }

    parent.setPosition(-31, 65);
    const local = applyPose(childPose, 7, 9);
    const world = applyPose({ ...parentPose, x: -31, y: 65 }, local[0], local[1]);
    child.transform.toWorld(7, 9, mapped);
    expect(mapped.x).toBeCloseTo(world[0], 10);
    expect(mapped.y).toBeCloseTo(world[1], 10);
    const copied = child.transform.getWorldMatrix(new Matrix());
    expect(copied.equals(child.getWorldTransform())).toBe(true);
    parent.destroy();
  });

  test('rejects singular inverse queries without changing output storage', () => {
    const node = new SceneNode().setScale(0, 2);
    const point = new Vector(11, 12);
    const inverse = new Matrix().translate(21, 22);

    expect(() => node.transform.toLocal(3, 4, point)).toThrow(RangeError);
    expect(point.equals({ x: 11, y: 12 })).toBe(true);
    expect(() => node.transform.getInverseWorldMatrix(inverse)).toThrow(RangeError);
    expect(inverse.equals(new Matrix().translate(21, 22))).toBe(true);
    node.destroy();
  });

  test('does not silently replace near-singular finite transforms with identity', () => {
    const node = new SceneNode().setScale(1e-10, -2);
    const point = new Vector();

    node.transform.toWorld(3, 4, point);
    node.transform.toLocal(point.x, point.y, point);
    expect(point.x).toBeCloseTo(3, 12);
    expect(point.y).toBeCloseTo(4, 12);
    node.destroy();
  });

  test.each([
    [1e-200, 1e100],
    [1e200, 1e-100],
    [2e-162, 1],
    [1e-161, 1],
  ])('inverts finite scale %s when raw determinant arithmetic exceeds its range', (scale, unit) => {
    const worldUnit = scale * unit;
    const node = new SceneNode().setScale(scale).setPosition(5 * worldUnit, -7 * worldUnit);
    const point = new Vector(11, 12);
    const inverse = new Matrix();

    // Independent diagonal map: world = scale * local + translation.
    // Relative assertions cannot mistake a zero coefficient for 1e-200.
    node.transform.toLocal(8 * worldUnit, -3 * worldUnit, point);
    expect(point.x / (3 * unit)).toBeCloseTo(1, 12);
    expect(point.y / (4 * unit)).toBeCloseTo(1, 12);
    node.transform.getInverseWorldMatrix(inverse);
    expect(inverse.a / (1 / scale)).toBeCloseTo(1, 12);
    expect(inverse.d / (1 / scale)).toBeCloseTo(1, 12);
    expect(inverse.x / (-5 * unit)).toBeCloseTo(1, 12);
    expect(inverse.y / (7 * unit)).toBeCloseTo(1, 12);
    expect([Math.abs(inverse.b), Math.abs(inverse.c), inverse.e, inverse.f, inverse.z]).toEqual([0, 0, 0, 0, 1]);
    node.destroy();
  });

  test('rejects unresolved output underflow before changing caller storage', () => {
    const node = new SceneNode().setScale(1e200);
    const point = new Vector(11, 12);

    expect(() => node.transform.toLocal(1e-200, 2e-200, point)).toThrow(/numerical range/);
    expect(point.equals({ x: 11, y: 12 })).toBe(true);
    node.destroy();
  });

  test('rejects unrepresentable inverse coefficients before changing outputs', () => {
    const node = new SceneNode().setScale(Number.MIN_VALUE);
    const point = new Vector(11, 12);
    const inverse = new Matrix().translate(21, 22);

    expect(() => node.transform.toLocal(3, 4, point)).toThrow(RangeError);
    expect(point.equals({ x: 11, y: 12 })).toBe(true);
    expect(() => node.transform.getInverseWorldMatrix(inverse)).toThrow(RangeError);
    expect(inverse.equals(new Matrix().translate(21, 22))).toBe(true);
    node.destroy();
  });

  test.each([
    ['ordinary', Container],
    ['retained', RetainedContainer],
  ] as const)('rejects authored singularity after rotated composition through %s parents', (_name, Parent) => {
    const parent = new Parent().setScale(2.15, 1.7).setRotation(23);
    const child = new Drawable().setScale(0, 1).setShear(29, 0).setRotation(18);
    const point = new Vector(11, 12);
    const inverse = new Matrix().translate(21, 22);
    parent.addChild(child);

    // Both basis vectors are on the Y axis before rotation. Subsequent
    // rotations/scales cannot restore rank, even if a rounded world matrix's
    // determinant is tiny rather than exactly zero.
    expect(() => child.transform.toLocal(3, 4, point)).toThrow(RangeError);
    expect(point.equals({ x: 11, y: 12 })).toBe(true);
    expect(() => child.transform.getInverseWorldMatrix(inverse)).toThrow(RangeError);
    expect(inverse.equals(new Matrix().translate(21, 22))).toBe(true);

    // The same constraint applies when only an ancestor is singular.
    child.setScale(1, 1).setShear(0);
    parent.setScale(0, 1).setShear(29, 0);
    expect(() => child.transform.toLocal(3, 4, point)).toThrow(RangeError);
    expect(() => child.transform.getInverseWorldMatrix(inverse)).toThrow(RangeError);
    parent.destroy();
  });

  test('rejects access after owner destruction', () => {
    const node = new SceneNode();
    const transform = node.transform;
    node.destroy();
    node.destroy();

    expect(() => transform.position).toThrow('destroyed');
    expect(() => (transform.rotation = 12)).toThrow('destroyed');
    expect(() => transform.getWorldMatrix(new Matrix())).toThrow('destroyed');
  });
});

describe('shear terminology and compatibility', () => {
  test('legacy and canonical names mutate one authoritative state with exact matrices', () => {
    const canonical = new SceneNode();
    const legacy = new SceneNode();
    setPose(canonical, childPose);
    legacy.setPosition(childPose.x, childPose.y).setRotation(childPose.rotation).setScale(childPose.scaleX, childPose.scaleY);
    legacy.setOrigin(childPose.originX, childPose.originY).setSkew(childPose.shearX, childPose.shearY);

    expect(canonical.getTransform().equals(legacy.getTransform())).toBe(true);
    canonical.skewX = 25;
    canonical.shearY = -17;
    expect(canonical.shearX).toBe(25);
    expect(canonical.skewY).toBe(-17);
    canonical.destroy();
    legacy.destroy();
  });

  test('documents the actual basis-axis convention, not CSS skew axis naming', () => {
    const node = new SceneNode();
    const point = new Vector();

    node.setShear(45, 0).transform.toWorld(2, 3, point);
    expect(point.x).toBe(2);
    expect(point.y).toBeCloseTo(5, 12);
    node.setShear(0, 45).transform.toWorld(2, 3, point);
    expect(point.x).toBeCloseTo(5, 12);
    expect(point.y).toBe(3);
    node.destroy();
  });

  test('batches two-axis shear mutations and skips no-op invalidation', () => {
    const node = new SceneNode();
    node.getTransform();
    const invalidate = vi.spyOn(node, '_invalidateSubtreeTransform');
    const recompute = vi.spyOn(node, 'updateTransform');

    expect(node.setShear(13, -7)).toBe(node);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(recompute).not.toHaveBeenCalled();
    node.getTransform();
    expect(recompute).toHaveBeenCalledTimes(1);
    node.setShear(13, -7);
    node.transform.setShear(13, -7);
    node.getTransform();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(recompute).toHaveBeenCalledTimes(1);
    node.destroy();
  });
});
