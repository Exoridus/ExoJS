import { SceneNode } from '#core/SceneNode';
import { Transform2D } from '#core/Transform2D';
import { Matrix } from '#math/Matrix';
import { Vector } from '#math/Vector';

const node = new SceneNode();
const transform: Transform2D = node.transform;
const dimension: '2d' = node.transformDimension;
transform.position.set(1, 2);
transform.scale.set(2, 3);
transform.origin.set(4, 5);
transform.rotation = 90;
transform.setShear(10, -5);
transform.getLocalMatrix(new Matrix());
transform.getWorldMatrix(new Matrix());
transform.toWorld(1, 2, new Vector());

// @ts-expect-error - access objects are obtained from the owner, never constructed independently
new Transform2D();
// @ts-expect-error - even a valid node cannot be used to construct a second public access object
new Transform2D(node);
// @ts-expect-error - a node owns its stable transform; callers cannot replace it
node.transform = transform;
// @ts-expect-error - deterministic 2D coordinates cannot acquire a Z member
transform.position.z = 3;
// @ts-expect-error - rotation remains a scalar angle, not a quaternion-like object
transform.rotation = { x: 0, y: 0, z: 0, w: 1 };
// @ts-expect-error - matrix queries require caller-owned output storage
transform.getWorldMatrix();
// @ts-expect-error - the transform family cannot be switched
node.transformDimension = '3d';

export { dimension, transform };
