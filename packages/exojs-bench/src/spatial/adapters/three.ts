import {
  BoxGeometry,
  CanvasTexture,
  DynamicDrawUsage,
  Group,
  InstancedMesh,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  NearestFilter,
  NoToneMapping,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  type Texture,
  WebGLRenderTarget,
} from 'three';

import { createGraph, instanceOperations } from '../graph';
import type { CreateAdapter } from '../types';
import {
  alternateEdge,
  appearance,
  cameraZ,
  geometry,
  layout,
  materialCount,
  palette,
  type Population,
  scenarios,
  textureCanvas,
  translationBuffer,
  usesTextures,
} from '../workload';

declare const __SPATIAL_WEBGPU__: boolean;

export const create: CreateAdapter = async (canvas, workload, backend) => {
  const renderer = __SPATIAL_WEBGPU__
    ? await (async () => {
        const { WebGPURenderer } = await import('three/webgpu');
        const gpu = new WebGPURenderer({ canvas, antialias: false, alpha: false });
        await gpu.init();

        if (!('isWebGPUBackend' in gpu.backend) || gpu.backend.isWebGPUBackend !== true) {
          throw new Error('Three.js fell back from native WebGPU.');
        }

        // Three configures its canvas lazily. Resolve the actual device before starting frame timing.
        gpu.getContext();

        return gpu;
      })()
    : await import('three').then(
        ({ WebGLRenderer }) => new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance' }),
      );
  renderer.setPixelRatio(1);
  renderer.setSize(workload.width, workload.height, false);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = NoToneMapping;
  renderer.setClearColor(appearance.clear, 1);

  const targetFor = (depthBuffer: boolean) => {
    const options = { depthBuffer, colorSpace: SRGBColorSpace, minFilter: LinearFilter, magFilter: LinearFilter };

    return new WebGLRenderTarget(workload.width, workload.height, options);
  };

  const target = targetFor(true);
  const working = targetFor(false);
  const plane = new PlaneGeometry(2, 2);

  const pass = (texture: Texture) => {
    const material = new MeshBasicMaterial({ map: texture, depthTest: false, depthWrite: false, toneMapped: false });
    const scene = new Scene();
    scene.add(new Mesh(plane, material));

    return { scene, material };
  };

  const composition = pass(target.texture);
  const output = pass(working.texture);
  const outputCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 2);
  outputCamera.position.z = 1;

  const grid = layout(workload);
  const camera = new OrthographicCamera(
    -grid.viewWidth / 2,
    grid.viewWidth / 2,
    grid.viewHeight / 2,
    -grid.viewHeight / 2,
    appearance.near,
    appearance.far,
  );
  camera.position.z = cameraZ;
  const scene = new Scene();
  const root = new Group();
  scene.add(root);
  const box = new BoxGeometry(geometry.edge, geometry.edge, geometry.edge);
  const small = workload.scenario === 'graph-resource' ? new BoxGeometry(alternateEdge, alternateEdge, alternateEdge) : box;
  const textured = usesTextures(workload.scenario);
  const cutout = workload.scenario === 'graph-alpha-test';
  const materials = palette.slice(0, materialCount(workload.scenario)).map((color, id) => {
    const texture = textured ? new CanvasTexture(textureCanvas(color, cutout && id % 2 === 1)) : null;

    if (texture) {
      texture.colorSpace = SRGBColorSpace;
      texture.minFilter = texture.magFilter = NearestFilter;
      texture.generateMipmaps = false;
    }

    return new MeshBasicMaterial({
      color: textured ? appearance.mesh : color,
      map: texture,
      alphaTest: cutout ? 0.5 : 0,
      toneMapped: false,
    });
  });
  let nodes: Omit<Population, 'moveCamera'>;
  let batch: InstancedMesh | undefined;

  if (scenarios[workload.scenario] === 'instances') {
    batch = new InstancedMesh(box, materials[0]!, workload.count);
    batch.frustumCulled = false;
    const attribute = batch.instanceMatrix;
    attribute.array.set(translationBuffer(workload));

    if (['sparse', 'dense', 'mixed'].includes(workload.scenario)) {
      attribute.setUsage(DynamicDrawUsage);
    }

    const matrices = attribute.array;
    root.add(batch);
    nodes = {
      ...instanceOperations(),
      move: (id, x, y) => {
        matrices[id * 16 + 12] = x;
        matrices[id * 16 + 13] = y;
      },
      commit: (first, end, stride) => {
        if (stride === 1) {
          if (end < workload.count) {
            attribute.addUpdateRange(first * 16, (end - first) * 16);
          }
        } else {
          for (let id = first; id < end; id += stride) {
            attribute.addUpdateRange(id * 16, 16);
          }
        }

        attribute.needsUpdate = true;
      },
    };
  } else {
    nodes = createGraph(workload, root as Group | Mesh, {
      group: parent => {
        const node = new Group();
        parent.add(node);

        return node;
      },
      mesh: (parent, material) => {
        const mesh = new Mesh(box, materials[material]!);
        parent.add(mesh);

        return mesh;
      },
      appearance: (node, material, alternate) => {
        if (!(node instanceof Mesh)) {
          throw new Error('Resource replacement requires a mesh.');
        }

        node.geometry = alternate ? small : box;
        node.material = materials[material]!;
      },
      move: (node, x, y, z) => {
        node.position.set(x, y, z);
      },
      attach: (node, parent) => {
        node.removeFromParent();
        parent.add(node);
      },
      destroy: node => {
        node.removeFromParent();
        node.clear();
      },
      show: (node, visible) => {
        node.visible = visible;
      },
    });
  }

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
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(working);
      renderer.render(composition.scene, outputCamera);
      renderer.setRenderTarget(null);
      renderer.render(output.scene, outputCamera);
    },
    destroy: () => {
      scene.clear();
      batch?.dispose();
      box.dispose();

      if (small !== box) {
        small.dispose();
      }

      for (const material of materials) {
        material.map?.dispose();
        material.dispose();
      }

      target.dispose();
      working.dispose();
      composition.material.dispose();
      output.material.dispose();
      plane.dispose();
      renderer.dispose();
    },
  };
};
