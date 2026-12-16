import {
  AppBase,
  AppOptions,
  BLEND_NORMAL,
  BoxGeometry,
  BUFFER_DYNAMIC,
  BUFFER_STATIC,
  CameraComponentSystem,
  CameraFrame,
  Color,
  createGraphicsDevice,
  DEVICETYPE_WEBGL2,
  DEVICETYPE_WEBGPU,
  Entity,
  FILTER_NEAREST,
  Mesh,
  MeshInstance,
  PIXELFORMAT_SRGBA8,
  PROJECTION_ORTHOGRAPHIC,
  RenderComponentSystem,
  StandardMaterial,
  Texture,
  TONEMAP_NONE,
  Vec3,
  VertexBuffer,
  VertexFormat,
} from 'playcanvas';

import { createGraph, instanceOperations } from '../graph';
import type { CreateAdapter } from '../types';
import {
  alternateEdge,
  appearance,
  cameraZ,
  geometry,
  layout,
  materialColor,
  materialCount,
  type Population,
  scenarios,
  textureCanvas,
  textureSize,
  translationBuffer,
  usesTextures,
} from '../workload';

export const create: CreateAdapter = async (canvas, workload, backend) => {
  const device = await createGraphicsDevice(canvas, {
    deviceTypes: [backend === 'webgpu' ? DEVICETYPE_WEBGPU : DEVICETYPE_WEBGL2],
    antialias: false,
    alpha: false,
    powerPreference: 'high-performance',
  });

  if (backend === 'webgpu' ? !device.isWebGPU : !device.isWebGL2) {
    throw new Error('PlayCanvas selected a different graphics backend.');
  }

  const options = new AppOptions();
  options.graphicsDevice = device;
  options.componentSystems = [CameraComponentSystem, RenderComponentSystem];
  const app = new AppBase(canvas);
  app.init(options);
  device.resizeCanvas(workload.width, workload.height);
  const camera = new Entity('view', app);
  const grid = layout(workload);
  camera.addComponent('camera', {
    projection: PROJECTION_ORTHOGRAPHIC,
    orthoHeight: grid.viewHeight / 2,
    nearClip: appearance.near,
    farClip: appearance.far,
    clearColor: new Color(0, 0, 0, 1),
  });
  camera.setLocalPosition(0, 0, cameraZ);
  app.root.addChild(camera);
  const cameraFrame = new CameraFrame(app, camera.camera!);
  cameraFrame.rendering.toneMapping = TONEMAP_NONE;
  cameraFrame.update();
  const createBox = (edge: number) => Mesh.fromGeometry(device, new BoxGeometry({ halfExtents: new Vec3(edge / 2, edge / 2, edge / 2) }));
  const box = createBox(geometry.edge);
  const small = workload.scenario === 'graph-resource' ? createBox(alternateEdge) : box;
  box.incRefCount();

  if (small !== box) {
    small.incRefCount();
  }

  const textured = usesTextures(workload.scenario);
  const cutout = workload.scenario === 'graph-alpha-test';
  const sorted = workload.scenario === 'graph-sorted';
  const materials = Array.from({ length: materialCount(workload.scenario) }, (_, id) => {
    const color = materialColor(workload.scenario, id);
    const material = new StandardMaterial();
    material.useLighting = false;
    material.diffuse.set(0, 0, 0);
    material.emissive.fromString(`#${(textured ? appearance.mesh : color).toString(16).padStart(6, '0')}`);

    if (textured) {
      const texture = new Texture(device, {
        width: textureSize,
        height: textureSize,
        format: PIXELFORMAT_SRGBA8,
        mipmaps: false,
        minFilter: FILTER_NEAREST,
        magFilter: FILTER_NEAREST,
      });
      texture.setSource(textureCanvas(color, cutout && id % 2 === 1));
      material.emissiveMap = texture;

      if (cutout) {
        material.opacityMap = texture;
        material.opacityMapChannel = 'a';
        material.alphaTest = 0.5;
      }
    }

    if (sorted) {
      material.blendType = BLEND_NORMAL;
      material.depthWrite = false;
      material.opacity = 0.5;
    }

    material.update();

    return material;
  });

  const group = (parent: Entity): Entity => {
    const entity = new Entity(undefined, app);
    parent.addChild(entity);

    return entity;
  };

  const mesh = (parent: Entity, material: number): Entity => {
    const entity = group(parent);
    entity.addComponent('render', { meshInstances: [new MeshInstance(box, materials[material]!, entity)] });

    return entity;
  };

  let nodes: Omit<Population, 'moveCamera'>;
  let buffer: VertexBuffer | undefined;

  if (scenarios[workload.scenario] === 'instances') {
    const instance = mesh(app.root, 0).render!.meshInstances[0]!;
    const matrices = translationBuffer(workload);
    const vertexBuffer = new VertexBuffer(device, VertexFormat.getDefaultInstancingFormat(device), workload.count, {
      usage: ['sparse', 'dense', 'mixed'].includes(workload.scenario) ? BUFFER_DYNAMIC : BUFFER_STATIC,
      data: matrices,
    });
    buffer = vertexBuffer;
    instance.setInstancing(vertexBuffer, false);
    nodes = {
      ...instanceOperations(),
      move: (id, x, y) => {
        matrices[id * 16 + 12] = x;
        matrices[id * 16 + 13] = y;
      },
      commit: (first, end, stride) => {
        if (stride === 1) {
          vertexBuffer.unlock(first * 64, (end - first) * 64);
        } else {
          for (let id = first; id < end; id += stride) {
            vertexBuffer.unlock(id * 64, 64);
          }
        }
      },
    };
  } else {
    nodes = createGraph(workload, app.root, {
      group,
      mesh,
      appearance: (node, material, alternate) => {
        const instance = node.render!.meshInstances[0]!;
        instance.mesh = alternate ? small : box;
        instance.material = materials[material]!;
      },
      move: (node, x, y, z) => node.setLocalPosition(x, y, z),
      attach: (node, parent) => {
        node.parent?.removeChild(node);
        parent.addChild(node);
      },
      destroy: node => node.destroy(),
      show: (node, visible) => {
        node.enabled = visible;
      },
    });
  }

  return {
    canvas,
    backend,
    population: { ...nodes, moveCamera: x => camera.setLocalPosition(x, 0, cameraZ) },
    render: () => app.render(),
    destroy: () => {
      cameraFrame.destroy();
      app.root.destroy();
      buffer?.destroy();
      box.destroy();

      if (small !== box) {
        small.destroy();
      }

      for (const material of materials) {
        material.emissiveMap?.destroy();
        material.destroy();
      }

      app.destroy();
    },
  };
};
