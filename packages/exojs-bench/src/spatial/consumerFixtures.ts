import type { Engine } from './workload';

export const profiles = ['renderer', 'scene', 'instancing', 'hierarchy', 'composition'] as const;
export type ConsumerProfile = (typeof profiles)[number];

const canvas = `const canvas = document.body.appendChild(document.createElement('canvas'));
canvas.width = canvas.height = 64;`;

export const consumerFixture = (engine: Engine, profile: ConsumerProfile): string => {
  const mesh = profile !== 'renderer';
  const instances = profile === 'instancing';
  const hierarchy = profile === 'hierarchy';
  const composition = profile === 'composition';

  switch (engine) {
    case 'exojs':
      return `import { Application, Scene, Color } from '@codexo/exojs';
${composition ? "import { Sprite } from '@codexo/exojs/rendering';" : ''}
${mesh ? "import { Node3D, Camera3D, Material3D, createBox3D, Mesh3D, InstancedMesh3D, SpatialView } from '@codexo/exojs/rendering/3d';" : ''}
${canvas}
class Sample extends Scene {
  ${
    mesh
      ? `init() {
    this.root = this.track(new Node3D());
    const geometry = this.track(createBox3D(1, 1, 1));
    const material = this.track(new Material3D({ color: new Color(0xffffff), unlit: true }));
    const camera = this.track(new Camera3D({ projection: 'orthographic', orthoHeight: 4, near: 0.1, far: 20 }));
    camera.setPosition(0, 0, 5);
    ${instances ? 'const batch = new InstancedMesh3D(geometry, material, { initialCapacity: 2 }); this.root.addChild(batch); batch.add({}); batch.add({position:{x:1,y:0,z:0}});' : ''}
    ${hierarchy ? 'const parent = new Node3D(); this.root.addChild(parent); parent.addChild(new Mesh3D(geometry, material), new Mesh3D(geometry, material).setPosition(1,0,0));' : ''}
    ${!instances && !hierarchy ? 'this.root.addChild(new Mesh3D(geometry, material));' : ''}
    this.view = this.track(new SpatialView(this.root, camera, { width: 64, height: 64 }));
    ${composition ? 'this.overlay = this.track(new Sprite(this.view.texture)); this.overlay.width = this.overlay.height = 64;' : ''}
  }
  draw(context) { ${composition ? 'this.view.render(context); context.render(this.overlay, { view: context.screenView });' : 'this.view.execute(context);'} }`
      : ''
  }
}
const app = new Application({ canvas: { element: canvas, width:64, height:64, pixelRatio:1 }, backend: {type:'webgl2'}, hello: false });
await app.start(Sample);`;
    case 'three':
      return `import { WebGLRenderer, Scene, OrthographicCamera, BoxGeometry, MeshBasicMaterial, Mesh, Group, InstancedMesh, Matrix4, WebGLRenderTarget, PlaneGeometry } from 'three';
${canvas}
const renderer = new WebGLRenderer({canvas, antialias:false}); renderer.setSize(64,64,false);
${
  mesh
    ? `const scene = new Scene();
const camera = new OrthographicCamera(-2,2,2,-2,0.1,20); camera.position.z = 5;
const geometry = new BoxGeometry(1,1,1); const material = new MeshBasicMaterial({color:0xffffff});
${instances ? 'const batch = new InstancedMesh(geometry,material,2); batch.setMatrixAt(1,new Matrix4().makeTranslation(1,0,0)); scene.add(batch);' : ''}
${hierarchy ? 'const parent = new Group(); scene.add(parent); const object = new Mesh(geometry,material); object.position.x = 1; parent.add(new Mesh(geometry,material),object);' : ''}
${!instances && !hierarchy ? 'scene.add(new Mesh(geometry,material));' : ''}
${composition ? 'const target = new WebGLRenderTarget(64,64); renderer.setRenderTarget(target); renderer.render(scene,camera); renderer.setRenderTarget(null); const output = new Scene(); output.add(new Mesh(new PlaneGeometry(4,4), new MeshBasicMaterial({map:target.texture,depthTest:false}))); renderer.render(output,camera);' : 'renderer.render(scene,camera);'}`
    : 'renderer.clear();'
}`;
    case 'babylon':
      return `import { Engine } from '@babylonjs/core/Engines/engine';
import { Scene } from '@babylonjs/core/scene';
${
  mesh
    ? `import { Camera } from '@babylonjs/core/Cameras/camera';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
${hierarchy ? "import { TransformNode } from '@babylonjs/core/Meshes/transformNode';" : ''}
${instances ? "import '@babylonjs/core/Meshes/thinInstanceMesh';" : ''}
${composition ? "import { PassPostProcess } from '@babylonjs/core/PostProcesses/passPostProcess';" : ''}`
    : ''
}
${canvas}
const engine = new Engine(canvas,false);
${
  mesh
    ? `const scene = new Scene(engine); scene.useRightHandedSystem = true;
const camera = new FreeCamera('view',new Vector3(0,0,5),scene); camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
camera.orthoLeft = camera.orthoBottom = -2; camera.orthoRight = camera.orthoTop = 2; camera.minZ = 0.1; camera.maxZ = 20;
camera.setTarget(Vector3.Zero());
const box = CreateBox('box',{size:1},scene); const material = new StandardMaterial('unlit',scene);
material.disableLighting = true; material.diffuseColor = Color3.Black(); material.emissiveColor = Color3.White(); box.material = material;
${hierarchy ? "const group = new TransformNode('parent',scene); box.parent = group; const child = box.clone('second',group); child.position.x = 1;" : ''}
${instances ? "box.thinInstanceSetBuffer('matrix',new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1,1,0,0,0,0,1,0,0,0,0,1,0,1,0,0,1]),16);" : ''}
${composition ? "new PassPostProcess('compose',1,camera);" : ''}
await scene.whenReadyAsync(); engine.beginFrame(); scene.render(false); engine.endFrame();`
    : 'engine.clear({r:0,g:0,b:0,a:1},true,true,true);'
}`;
    case 'playcanvas':
      return `import { AppBase, AppOptions, createGraphicsDevice, DEVICETYPE_WEBGL2, CameraComponentSystem, RenderComponentSystem, Entity, PROJECTION_ORTHOGRAPHIC, Mesh, BoxGeometry, MeshInstance, StandardMaterial, VertexBuffer, VertexFormat, CameraFrame, TONEMAP_NONE } from 'playcanvas';
${canvas}
const device = await createGraphicsDevice(canvas,{deviceTypes:[DEVICETYPE_WEBGL2],antialias:false});
const options = new AppOptions(); options.graphicsDevice = device;
options.componentSystems = ${mesh ? '[CameraComponentSystem,RenderComponentSystem]' : '[CameraComponentSystem]'};
const app = new AppBase(canvas); app.init(options);
const camera = new Entity('view',app); camera.setLocalPosition(0,0,5);
camera.addComponent('camera',{projection:PROJECTION_ORTHOGRAPHIC,orthoHeight:2,nearClip:0.1,farClip:20}); app.root.addChild(camera);
${
  mesh
    ? `const mesh = Mesh.fromGeometry(device,new BoxGeometry()); const material = new StandardMaterial();
material.useLighting = false; material.diffuse.set(0,0,0); material.emissive.set(1,1,1); material.update();
const object = new Entity('box',app); const instance = new MeshInstance(mesh,material,object);
object.addComponent('render',{meshInstances:[instance]}); app.root.addChild(object);
${hierarchy ? "const group = new Entity('parent',app); app.root.addChild(group); object.reparent(group); const child = object.clone(); group.addChild(child); child.setLocalPosition(1,0,0);" : ''}
${instances ? 'instance.setInstancing(new VertexBuffer(device,VertexFormat.getDefaultInstancingFormat(device),2,{data:new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1,1,0,0,0,0,1,0,0,0,0,1,0,1,0,0,1])}));' : ''}
${composition ? 'const frame = new CameraFrame(app,camera.camera); frame.rendering.toneMapping = TONEMAP_NONE; frame.update();' : ''}`
    : ''
}
app.render();`;
  }
};
