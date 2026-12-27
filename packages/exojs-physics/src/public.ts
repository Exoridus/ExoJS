// Side-effect-free public API for @codexo/exojs-physics.
// Importing this entry performs no registration - physics is a peer-dependency
// library, constructed directly (`new PhysicsWorld(...)`), not an Application
// extension. The tree-shakeable debug overlay lives at `@codexo/exojs-physics/debug`.

export { PhysicsBinding, type PhysicsBindingOptions } from './binding/PhysicsBinding';
export { CharacterMovementComponent, type CharacterMovementOptions } from './CharacterMovementComponent';
export { Cloth2D, type ClothOptions2D } from './cloth/Cloth2D';
export type { ColliderOptions } from './Collider';
export { Collider } from './Collider';
export type { MaterialOptions as ContactMaterialOptions, MaterialCombine } from './ContactMaterial';
export type { ContactModifier, ContactModifierContext } from './ContactModifier';
export type { ContactSolvedEvent, SolvedContactPoint } from './ContactSolvedEvent';
export type { CollisionEvent, ContactPoint, SensorEvent } from './events';
export { Fracture2D, type FractureOptions2D, type Fragment2D } from './fracture/Fracture2D';
export type { FractureCut, FractureImpact, FragmentGroup } from './fracture/partition';
export {
  type AxisConstraint,
  GearJoint,
  type GearJointOptions,
  GenericJoint,
  type GenericJointOptions,
  type JointDrive,
  PulleyJoint,
  type PulleyJointOptions,
} from './joints/AxisJoint';
export { DistanceJoint, type DistanceJointOptions } from './joints/DistanceJoint';
export { Joint, type JointBreakEvent, type JointOptions } from './joints/Joint';
export { MouseJoint, type MouseJointOptions } from './joints/MouseJoint';
export { PrismaticJoint, type PrismaticJointOptions } from './joints/PrismaticJoint';
export { RevoluteJoint, type RevoluteJointOptions } from './joints/RevoluteJoint';
export { WeldJoint, type WeldJointOptions } from './joints/WeldJoint';
export { WheelJoint, type WheelJointOptions } from './joints/WheelJoint';
export { KinematicMovementComponent, type KinematicMovementOptions } from './KinematicMovementComponent';
export type { BodyOptions } from './PhysicsBody';
export { PhysicsBody } from './PhysicsBody';
export { PhysicsBodyComponent, type PhysicsBodyComponentOptions } from './PhysicsBodyComponent';
export { type PhysicsBuildInfo, physicsBuildInfo } from './physicsBuildInfo';
export type { AttachOptions, PhysicsWorldOptions } from './PhysicsWorld';
export { PhysicsWorld } from './PhysicsWorld';
export type { QueryFilter, RayHit, ShapeCastHit, ShapeCastOptions } from './query/QueryEngine';
export type { AnyShape } from './shapes/AnyShape';
export { BoxShape } from './shapes/BoxShape';
export { CapsuleShape } from './shapes/CapsuleShape';
export { ChainShape, type ChainShapeOptions } from './shapes/ChainShape';
export { CircleShape } from './shapes/CircleShape';
export { toConvexPolygonShapes } from './shapes/convexParts';
export { PolygonShape } from './shapes/PolygonShape';
export { SegmentShape } from './shapes/SegmentShape';
export type { ShapeMassProperties, ShapeType } from './shapes/Shape';
export { Shape } from './shapes/Shape';
export type { TimeStepperOptions } from './TimeStepper';
export { TimeStepper } from './TimeStepper';
export { BodyType, type CollisionFilter } from './types';
export { defaultFilter, shouldCollide } from './types';
