import '@babylonjs/core/Meshes/thinInstanceMesh';

import { Camera } from '@babylonjs/core/Cameras/camera';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Material } from '@babylonjs/core/Materials/material';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Texture } from '@babylonjs/core/Materials/Textures/texture';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { ImageProcessingPostProcess } from '@babylonjs/core/PostProcesses/imageProcessingPostProcess';
import { PassPostProcess } from '@babylonjs/core/PostProcesses/passPostProcess';
import { Scene } from '@babylonjs/core/scene';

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
  palette,
  type Population,
  scenarios,
  sustainedSparse,
  textureCanvas,
  translationBuffer,
  usesTextures,
} from '../workload';

declare const __SPATIAL_WEBGPU__: boolean;

export const create: CreateAdapter = async (canvas, workload, backend) => {
  const engine = __SPATIAL_WEBGPU__
    ? await (async () => {
        const { WebGPUEngine } = await import('@babylonjs/core/Engines/webgpuEngine');
        const gpu = new WebGPUEngine(canvas, { antialias: false, powerPreference: 'high-performance' });
        await gpu.initAsync();

        return gpu;
      })()
    : await import('@babylonjs/core/Engines/engine').then(
        ({ Engine }) => new Engine(canvas, false, { disableWebGL2Support: false }, false),
      );

  if (backend === 'webgpu' ? !engine.isWebGPU : engine.version !== 2) {
    throw new Error('Babylon.js selected a different graphics backend.');
  }

  engine.setHardwareScalingLevel(1);
  engine.setSize(workload.width, workload.height);
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.clearColor = new Color4(0, 0, 0, 1);
  const camera = new FreeCamera('view', new Vector3(0, 0, cameraZ), scene);
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.setTarget(Vector3.Zero());
  const grid = layout(workload);
  camera.orthoLeft = -grid.viewWidth / 2;
  camera.orthoRight = grid.viewWidth / 2;
  camera.orthoBottom = -grid.viewHeight / 2;
  camera.orthoTop = grid.viewHeight / 2;
  camera.minZ = appearance.near;
  camera.maxZ = appearance.far;
  new PassPostProcess('composition', 1, camera);
  const sorted = workload.scenario === 'graph-sorted';

  if (sorted) {
    const output = new ImageProcessingPostProcess('output', 1, camera);
    output.fromLinearSpace = true;
  } else {
    new PassPostProcess('output', 1, camera);
  }

  const textured = usesTextures(workload.scenario);
  const cutout = workload.scenario === 'graph-alpha-test';
  const materials = Array.from({ length: materialCount(workload.scenario) }, (_, id) => {
    const color = materialColor(workload.scenario, id);
    const material = new StandardMaterial('unlit', scene);
    material.disableLighting = true;
    material.diffuseColor = Color3.Black();
    material.emissiveColor =
      textured && !cutout ? Color3.Black() : Color3.FromHexString(`#${(cutout ? appearance.mesh : color).toString(16).padStart(6, '0')}`);
    material.specularColor = Color3.Black();
    material.alpha = sorted ? 0.5 : 1;

    if (textured) {
      const texture = new DynamicTexture(
        `solid-${id}`,
        textureCanvas(color, cutout && id % 2 === 1),
        scene,
        false,
        Texture.NEAREST_SAMPLINGMODE,
      );
      texture.update();

      if (cutout) {
        texture.hasAlpha = true;
        material.diffuseTexture = texture;
        material.useAlphaFromDiffuseTexture = true;
        material.transparencyMode = Material.MATERIAL_ALPHATEST;
        material.alphaCutOff = 0.5;
      } else {
        material.emissiveTexture = texture;
      }
    }

    return material;
  });
  const box = CreateBox('box', { size: geometry.edge }, scene);
  box.material = materials[0]!;
  let nodes: Omit<Population, 'moveCamera'>;

  if (scenarios[workload.scenario] === 'instances') {
    const matrices = translationBuffer(workload);
    box.alwaysSelectAsActiveMesh = true;
    const dynamic = ['sparse', 'dense', 'mixed'].includes(workload.scenario) || sustainedSparse(workload.scenario);
    box.thinInstanceSetBuffer('matrix', matrices, 16, !dynamic);
    const changingColor = workload.scenario === 'sparse-appearance';
    const colors = changingColor ? new Float32Array(workload.count * 4).fill(1) : null;

    if (colors) {
      box.thinInstanceSetBuffer('color', colors, 4, false);
    }

    nodes = {
      ...instanceOperations(),
      move: (id, x, y) => {
        matrices[id * 16 + 12] = x;
        matrices[id * 16 + 13] = y;
      },
      appearance: (id, index) => {
        const color = palette[index]!;
        colors![id * 4] = (color >> 16) / 255;
        colors![id * 4 + 1] = ((color >> 8) & 255) / 255;
        colors![id * 4 + 2] = (color & 255) / 255;
      },
      commit: (first, end, stride) => {
        const kind = changingColor ? 'color' : 'matrix';

        if (stride === 1) {
          box.thinInstancePartialBufferUpdate(kind, end - first, first);
        } else {
          for (let id = first; id < end; id += stride) {
            box.thinInstancePartialBufferUpdate(kind, 1, id);
          }
        }
      },
    };
  } else {
    box.isVisible = false;
    const small = workload.scenario === 'graph-resource' ? CreateBox('small-box', { size: alternateEdge }, scene) : box;
    small.isVisible = false;
    const root = new TransformNode('root', scene);
    nodes = createGraph(workload, root, {
      group: parent => {
        const node = new TransformNode('group', scene);
        node.parent = parent;

        return node;
      },
      mesh: (parent, material) => {
        const mesh = new Mesh('object', scene);
        box.geometry!.applyToMesh(mesh);
        mesh.material = materials[material]!;
        mesh.parent = parent;

        return mesh;
      },
      appearance: (node, material, alternate) => {
        if (!(node instanceof Mesh)) {
          throw new Error('Resource replacement requires a mesh.');
        }

        (alternate ? small : box).geometry!.applyToMesh(node);
        node.material = materials[material]!;
      },
      move: (node, x, y, z) => {
        node.position.set(x, y, z);
      },
      attach: (node, parent) => {
        node.parent = null;
        node.parent = parent;
      },
      destroy: node => node.dispose(),
      show: (node, visible) => node.setEnabled(visible),
    });
  }

  await scene.whenReadyAsync();

  return {
    canvas,
    backend,
    population: {
      ...nodes,
      moveCamera: x => {
        camera.position.x = x;
      },
    },
    render: () => {
      engine.beginFrame();
      scene.render(false);
      engine.endFrame();
    },
    destroy: () => {
      scene.dispose();
      engine.dispose();
    },
  };
};
