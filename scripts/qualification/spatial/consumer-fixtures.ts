/** Shared source used only in an independently installed package consumer. */
export const SPATIAL_INSTALLED_TYPES = `import { Component, type ComponentClass, Scene, SceneNode } from '@codexo/exojs';
import { Camera3D, Geometry3D, InstancedMesh3D, Mesh3D, Node3D, SpatialView, Sprite3D, createBox3D } from '@codexo/exojs/rendering/3d'; import { Matrix4, Quaternion, Vector3 } from '@codexo/exojs/math';
import { gpuSpatialVisibility, type SpatialVisibilityProvider } from '@codexo/exojs/rendering/3d';
import { enableClusteredLights, type ClusteredLightsOptions } from '@codexo/exojs/rendering/3d';
import { SpatialEnvironment, type SpatialLightingMode } from '@codexo/exojs/lighting/3d';
const env = new SpatialEnvironment();
const mode: SpatialLightingMode = env.lightingMode;
env.maxPointLights = 32; env.lightingMode = 'fixed'; env.lightingMode = 'clustered'; env.lightingMode = mode;
env.shareLists = false;
// @ts-expect-error only public strategies are accepted.
env.lightingMode = 'linear';
const clusteredOptions: ClusteredLightsOptions = { maxPointLights: 64 }; enableClusteredLights(new SpatialEnvironment(), clusteredOptions);
// @ts-expect-error the capacity is a number.
enableClusteredLights(new SpatialEnvironment(), { maxPointLights: '64' });
class SpatialTag extends Component<Node3D> {}
class OrdinaryTag extends Component {}
const root = new Node3D(); const ordinary = new SceneNode();
root.addComponent(new SpatialTag()); ordinary.addComponent(new OrdinaryTag());
// @ts-expect-error dimensional host requirement survives installed declarations.
root.addComponent(new OrdinaryTag());
// @ts-expect-error spatial components cannot enter ordinary 2D nodes.
ordinary.addComponent(new SpatialTag());
const scene = new Scene(); scene.attachComponentRoot(root); scene.detachComponentRoot(root);
const legacy: ComponentClass = OrdinaryTag;
const legacyNode: SceneNode | null = ordinary.getComponent(legacy)?.node ?? null;
class Game extends Scene { public override update(): void { this.query(SpatialTag).forEach(node => { node.position.z += 1; }); this.query(OrdinaryTag).forEach(node => { node.x += 1; }); } }
const geometry: Geometry3D = createBox3D(); const mesh = new Mesh3D(geometry); root.addChild(mesh);
const instances = new InstancedMesh3D(geometry, undefined, {initialCapacity: 1});
instances.add({position:{x:1,y:2,z:3}}); instances.setMatrix(0,new Matrix4());
const camera = new Camera3D(); camera.lookAt(new Vector3());
const provider: SpatialVisibilityProvider = gpuSpatialVisibility;
const view = new SpatialView(root,camera,{width:64,height:64,gpuVisibility:provider,gpuVisibilityThreshold:8192});
instances.visibility = 'cpu';
const visited: number = view.preparationMetrics.nodesVisited;
// @ts-expect-error a visibility strategy has a bounded public vocabulary.
instances.visibility = 'fastest';
const sprite = new Sprite3D(); const q = new Quaternion();
export {root,legacyNode,Game,view,sprite,q,visited};
`;
export const SPATIAL_INSTALLED_RUNTIME = `import assert from 'node:assert/strict';
import {Component,Scene,SceneNode} from '@codexo/exojs';
import { Matrix4, Vector3, Quaternion } from '@codexo/exojs/math'; import { Node3D, createBox3D, Mesh3D } from '@codexo/exojs/rendering/3d';
import { gpuSpatialVisibility } from '@codexo/exojs/rendering/3d';
import { enableClusteredLights } from '@codexo/exojs/rendering/3d';
import { SpatialEnvironment, PointLight3D } from '@codexo/exojs/lighting/3d';
const lit=new SpatialEnvironment(); for(let i=0;i<9;i++) lit.pointLights.push(new PointLight3D());
lit.validate(); assert.equal(lit.lightingMode,'auto'); assert.equal(lit.maxPointLights,256);
lit.lightingMode='fixed'; assert.throws(()=>{lit.maxPointLights=8},RangeError); enableClusteredLights(lit,{maxPointLights:32}); lit.validate();
assert.throws(()=>enableClusteredLights(lit,{maxPointLights:4}),RangeError);
assert.equal(typeof gpuSpatialVisibility.create,'function'); assert.equal(typeof gpuSpatialVisibility.supports,'function');
class Tag extends Component {}
const root=new Node3D().setPosition(3,5,7); const child=new Node3D().setPosition(11,13,17); root.addChild(child);
const world=child.transform.toWorld(new Vector3(),new Vector3()); assert.deepEqual([world.x,world.y,world.z],[14,18,24]);
const tag=child.addComponent(new Tag()); assert.equal(tag.node,child);
const scene=new Scene(); assert.equal(scene.attachComponentRoot(root),root);
assert.throws(()=>root.addChild(new SceneNode()),TypeError);
const geometry=createBox3D(); const mesh=new Mesh3D(geometry); child.addChild(mesh);
const m=new Matrix4().compose({x:1,y:2,z:3},new Quaternion(),{x:2,y:3,z:4});
const p=new Vector3(7,11,13); const recovered=m.clone().invert().transformPoint(m.transformPoint(p,new Vector3()),new Vector3()); assert.ok(recovered.distanceTo(p)<1e-10);
root.destroy(); assert.equal(tag.destroyed,true); geometry.destroy();
console.log('installed-spatial-runtime: passed');
`;
