import {
  ConeTwistJoint3D,
  PhysicsBody3D,
  type PhysicsWorld3D,
  RevoluteJoint3D,
  type Shape3D,
  type SphericalJoint3D,
} from '@codexo/exojs/physics/3d';

const v = (x: number, y: number, z = 0) => ({ x, y, z });
const up = v(0, 1);
const down = v(0, -1);
const bend = v(1, 0);
const capsule = (radius: number, halfHeight: number) => ({ type: 'capsule', radius, halfHeight }) as const;
const box = (x: number, y: number, z: number) => ({ type: 'box', halfExtents: v(x, y, z) }) as const;

/** Build a free-standing mannequin in meters. Destroy its bodies to release the entire assembly. */
export const createRagdoll = (
  world: PhysicsWorld3D,
  originX: number,
  physics = { PhysicsBody3D, ConeTwistJoint3D, RevoluteJoint3D },
  Socket: typeof ConeTwistJoint3D | typeof SphericalJoint3D = physics.ConeTwistJoint3D,
) => {
  const bodies: PhysicsBody3D[] = [];
  const elbows: RevoluteJoint3D[] = [];
  const knees: RevoluteJoint3D[] = [];

  const part = (x: number, y: number, shape: Shape3D, mass: number) => {
    const body = world.add(
      new physics.PhysicsBody3D({ shape, position: v(originX + x, y), mass, angularDamping: 1.6, linearDamping: 0.16, friction: 0.78 }),
    );
    bodies.push(body);

    return body;
  };

  const socket = (a: PhysicsBody3D, b: PhysicsBody3D, x: number, y: number, swing: number, twist: number) => {
    world.addJoint(
      new Socket({
        a,
        b,
        axis: b.position.y > a.position.y ? up : down,
        anchorA: v(originX + x - a.position.x, y - a.position.y),
        anchorB: v(originX + x - b.position.x, y - b.position.y),
        swing,
        min: -twist,
        max: twist,
      }),
    );
  };

  const hinge = (a: PhysicsBody3D, b: PhysicsBody3D, y: number, min: number, max: number) =>
    world.addJoint(
      new physics.RevoluteJoint3D({ a, b, axis: bend, anchorA: v(0, y - a.position.y), anchorB: v(0, y - b.position.y), min, max }),
    );

  const pelvis = part(0, 0.94, box(0.165, 0.095, 0.105), 12);
  const torso = part(0, 1.255, box(0.195, 0.205, 0.115), 23);
  const neck = part(0, 1.515, capsule(0.057, 0.015), 1);
  const head = part(0, 1.69, { type: 'sphere', radius: 0.125 }, 5);
  socket(pelvis, torso, 0, 1.04, 0.48, 0.5);
  socket(torso, neck, 0, 1.46, 0.3, 0.42);
  socket(neck, head, 0, 1.565, 0.4, 0.62);

  for (const side of [-1, 1]) {
    const shoulder = side * 0.28;
    const arm = part(shoulder, 1.25, capsule(0.068, 0.117), 2.6);
    const forearm = part(shoulder, 0.915, capsule(0.06, 0.12), 1.9);
    socket(torso, arm, side * 0.22, 1.395, 1.62, 1.08);
    elbows.push(hinge(arm, forearm, 1.09, -2.36, 0));
    const hip = side * 0.098;
    const thigh = part(hip, 0.663, capsule(0.09, 0.135), 8);
    const shin = part(hip, 0.222, capsule(0.073, 0.147), 4.5);
    socket(pelvis, thigh, hip, 0.875, 0.94, 0.54);
    knees.push(hinge(thigh, shin, 0.44, 0, 2.24));
  }

  const setFlex = (enabled: boolean) => {
    for (const elbow of elbows) {
      elbow.setDrive({ position: -1.45, stiffness: 150, damping: 8, maxForce: enabled ? 24 : 0 });
    }

    for (const knee of knees) {
      knee.setDrive({ position: 0.9, stiffness: 280, damping: 18, maxForce: enabled ? 58 : 0 });
    }
  };

  return { bodies, torso, head, elbows, knees, setFlex };
};
