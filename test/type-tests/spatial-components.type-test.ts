import { BehaviorComponent, Component, type ComponentClass, type ComponentNode, Scene, type SceneNode, type Seconds } from '@codexo/exojs';
import { type Mesh3D, type Node3D } from '@codexo/exojs/rendering/3d';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

class Ordinary extends Component {}
class Spatial extends Component<Node3D> {}
class Neutral extends Component<ComponentNode> {}
class MeshOnly extends Component<Mesh3D> {}
class Orbit extends BehaviorComponent<Node3D> {
  public override update(delta: Seconds): void {
    this.node.position.x += delta;
  }
}

declare const ordinary: SceneNode;
declare const spatial: Node3D;
declare const mesh: Mesh3D;
declare const ordinaryToken: ComponentClass;
const ordinaryFromToken = ordinary.getComponent(ordinaryToken);
type _DefaultToken = Expect<Equal<NonNullable<typeof ordinaryFromToken>['node'], SceneNode>>;

ordinary.addComponent(new Ordinary());
ordinary.addComponent(new Neutral());
spatial.addComponent(new Spatial());
spatial.addComponent(new Neutral());
spatial.addComponent(new Orbit());
mesh.addComponent(new MeshOnly());
// @ts-expect-error - default components keep their ordinary 2D host requirement.
spatial.addComponent(new Ordinary());
// @ts-expect-error - spatial components cannot enter the 2D transform hierarchy.
ordinary.addComponent(new Spatial());
// @ts-expect-error - geometry-specific components require a mesh.
spatial.addComponent(new MeshOnly());
// @ts-expect-error - spatial nodes cannot parent ordinary 2D nodes.
spatial.addChild(ordinary);

const scene = new Scene();
const attached = scene.attachComponentRoot(spatial);
type _Attached = Expect<Equal<typeof attached, Node3D>>;
scene.detachComponentRoot(spatial);
scene.query(Ordinary).forEach(owner => {
  const node: SceneNode = owner;
  void node;
});
scene.query(Spatial).forEach(owner => {
  type _SpatialOwner = Expect<Equal<typeof owner, Node3D>>;
  owner.position.z++;
});
scene.query(MeshOnly).where(owner => owner.geometry.vertexCount > 0);
scene.query(Spatial, Neutral).forEach(owner => {
  const node: Node3D = owner;
  void node;
});
scene.query(Neutral).forEach(owner => {
  const node: ComponentNode = owner;
  void node;
});
scene.query(Spatial, MeshOnly).forEach(owner => {
  const node: Mesh3D = owner;
  void node;
});

export { Orbit, scene };
