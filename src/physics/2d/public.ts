// Side-effect-free public API for @codexo/exojs/physics/2d.
// Importing this entry performs no registration - physics is a peer-dependency
// library, constructed directly (`new PhysicsWorld(...)`), not an Application
// extension. The tree-shakeable debug overlay lives at `@codexo/exojs/debug/physics`.

export { CharacterMovementComponent, type CharacterMovementOptions } from './CharacterMovementComponent';
export type { ColliderOptions } from './Collider';
export { Collider } from './Collider';
export type { ContactModifier, ContactModifierContext } from './ContactModifier';
export type { ContactSolvedEvent, SolvedContactPoint } from './ContactSolvedEvent';
export type { CollisionEvent, ContactPoint, SensorEvent } from './events';
export { KinematicMovementComponent, type KinematicMovementOptions } from './KinematicMovementComponent';
export type { BodyOptions } from './PhysicsBody';
export { PhysicsBody } from './PhysicsBody';
export { PhysicsBodyComponent, type PhysicsBodyComponentOptions } from './PhysicsBodyComponent';
export type { AttachOptions, PhysicsWorldOptions } from './PhysicsWorld';
export { PhysicsWorld } from './PhysicsWorld';
export { PhysicsBinding, type PhysicsBindingOptions } from '#physics/2d/binding/PhysicsBinding';
export { Cloth2D, type ClothOptions2D } from '#physics/2d/cloth/Cloth2D';
export { Fracture2D, type FractureOptions2D, type Fragment2D } from '#physics/2d/fracture/Fracture2D';
export {
  type AxisConstraint,
  GearJoint,
  type GearJointOptions,
  GenericJoint,
  type GenericJointOptions,
  type JointDrive,
  PulleyJoint,
  type PulleyJointOptions,
} from '#physics/2d/joints/axisJoint';
export { DistanceJoint, type DistanceJointOptions } from '#physics/2d/joints/DistanceJoint';
export { Joint, type JointBreakEvent, type JointOptions } from '#physics/2d/joints/Joint';
export { MouseJoint, type MouseJointOptions } from '#physics/2d/joints/MouseJoint';
export { PrismaticJoint, type PrismaticJointOptions } from '#physics/2d/joints/PrismaticJoint';
export { RevoluteJoint, type RevoluteJointOptions } from '#physics/2d/joints/RevoluteJoint';
export { WeldJoint, type WeldJointOptions } from '#physics/2d/joints/WeldJoint';
export { WheelJoint, type WheelJointOptions } from '#physics/2d/joints/WheelJoint';
export type { QueryFilter, RayHit, ShapeCastHit, ShapeCastOptions } from '#physics/2d/query/QueryEngine';
export type { AnyShape } from '#physics/2d/shapes/AnyShape';
export { BoxShape } from '#physics/2d/shapes/BoxShape';
export { CapsuleShape } from '#physics/2d/shapes/CapsuleShape';
export { ChainShape, type ChainShapeOptions } from '#physics/2d/shapes/ChainShape';
export { CircleShape } from '#physics/2d/shapes/CircleShape';
export { toConvexPolygonShapes } from '#physics/2d/shapes/convexParts';
export { PolygonShape } from '#physics/2d/shapes/PolygonShape';
export { SegmentShape } from '#physics/2d/shapes/SegmentShape';
export type { ShapeMassProperties, ShapeType } from '#physics/2d/shapes/Shape';
export { Shape } from '#physics/2d/shapes/Shape';
export type { MaterialOptions as ContactMaterialOptions } from '#physics/ContactMaterial';
export type { TimeStepperOptions } from '#physics/TimeStepper';
export { TimeStepper } from '#physics/TimeStepper';
export type { CollisionFilter } from '#physics/types';
export { defaultFilter, shouldCollide } from '#physics/types';
