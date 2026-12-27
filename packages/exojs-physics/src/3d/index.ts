export type { MaterialCombine } from '../ContactMaterial';
export type { FractureCut, FractureImpact, FragmentGroup } from '../fracture/partition';
export { BodyType } from '../types';
export { CharacterController3D, type CharacterOptions3D } from './CharacterController3D';
export * from './CharacterTraversal3D';
export { Cloth3D, type ClothOptions3D } from './Cloth3D';
export { Collider3D, type ColliderOptions3D } from './Collider3D';
export { type ConvexHull3D, createConvexHull3D, type HullFace3D } from './ConvexHull3D';
export { cookConvexGeometry3D, cookGeometry3D, type GeometryCookOptions3D } from './CookGeometry3D';
export { GearJoint3D, type GearJointOptions3D, PulleyJoint3D, type PulleyJointOptions3D } from './CouplingJoint3D';
export { Fracture3D, type FractureOptions3D } from './Fracture3D';
export {
  type AxisConstraint3D,
  CylindricalJoint3D,
  GenericJoint3D,
  type GenericJointOptions3D,
  type JointAxis3D,
  type JointFrames3D,
  PlanarJoint3D,
  UniversalJoint3D,
} from './FrameJoint3D';
export { type Aabb3D, BoxShape3D, CapsuleShape3D, type Shape3D, type SolidShape3D, SphereShape3D } from './geometry';
export {
  ConeTwistJoint3D,
  DistanceJoint3D,
  type JointAnchors3D,
  type JointBreakEvent3D,
  type JointDrive3D,
  type PhysicsJoint3D,
  PrismaticJoint3D,
  RevoluteJoint3D,
  SphericalJoint3D,
  SpringJoint3D,
  WeldJoint3D,
} from './Joint3D';
export type { ContactModifier3D, ContactModifierContext3D, MaterialOptions3D } from './Material3D';
export { PhysicsBinding3D } from './PhysicsBinding3D';
export { type BodyOptions3D, PhysicsBody3D } from './PhysicsBody3D';
export * from './PhysicsWorld3D';
export type { RayHit3D } from './RayQuery';
export type { ShapeHit3D } from './ShapeCast';
export {
  createHeightfield3D,
  createTriangleMesh3D,
  type HeightfieldOptions3D,
  type SurfaceShape3D,
  type TriangleMeshOptions3D,
} from './Surface3D';
export type { SwingEllipse3D } from './SwingEllipse';
export type * from './WorldOptions3D';
