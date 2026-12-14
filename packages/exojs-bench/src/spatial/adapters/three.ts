import {
  BoxGeometry,
  CanvasTexture,
  Color,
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
  materialColor,
  materialCount,
  palette,
  type Population,
  scenarios,
  textureCanvas,
  translationBuffer,
  usesTextures,
  viewCount,
  viewShift,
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

  const targetFor = (depthBuffer: boolean, width: number) => {
    const options = { depthBuffer, colorSpace: SRGBColorSpace, minFilter: LinearFilter, magFilter: LinearFilter };

    return new WebGLRenderTarget(width, workload.height, options);
  };

  const views = viewCount(workload.scenario);
  const targets = Array.from({ length: views }, () => targetFor(true, workload.width / views));
  const working = targetFor(false, workload.width);
  const outputPlane = new PlaneGeometry(2, 2);
  const tile = new PlaneGeometry(2 / views, 2);
  const composition = new Scene();
  const materialsForView = targets.map((target, index) => {
    const material = new MeshBasicMaterial({ map: target.texture, depthTest: false, depthWrite: false, toneMapped: false });
    const quad = new Mesh(tile, material);
    quad.position.x = (2 * (index + 0.5)) / views - 1;
    composition.add(quad);

    return material;
  });
  const finalMaterial = new MeshBasicMaterial({ map: working.texture, depthTest: false, depthWrite: false, toneMapped: false });
  const output = new Scene();
  output.add(new Mesh(outputPlane, finalMaterial));
  const outputCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 2);
  outputCamera.position.z = 1;
  const grid = layout(workload);
  const cameras = targets.map((_, index) => {
    const camera = new OrthographicCamera(
      -grid.viewWidth / 2,
      grid.viewWidth / 2,
      grid.viewHeight / 2,
      -grid.viewHeight / 2,
      appearance.near,
      appearance.far,
    );
    camera.position.set(index * viewShift, 0, cameraZ);

    return camera;
  });
  const camera = cameras[0]!;
  const scene = new Scene();
  const root = new Group();
  scene.add(root);
  const box = new BoxGeometry(geometry.edge, geometry.edge, geometry.edge);
  const small = workload.scenario === 'graph-resource' ? new BoxGeometry(alternateEdge, alternateEdge, alternateEdge) : box;
  const textured = usesTextures(workload.scenario);
  const cutout = workload.scenario === 'graph-alpha-test';
  const sorted = workload.scenario === 'graph-sorted';
  const materials = Array.from({ length: materialCount(workload.scenario) }, (_, id) => {
    const color = materialColor(workload.scenario, id);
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
      transparent: sorted,
      opacity: sorted ? 0.5 : 1,
      depthWrite: !sorted,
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

    const changingColor = workload.scenario === 'sparse-appearance';
    const color = new Color();

    if (changingColor) {
      batch.setColorAt(0, color.setHex(appearance.mesh));
      batch.instanceColor!.setUsage(DynamicDrawUsage);
    }

    const instances = batch;
    const matrices = attribute.array;
    root.add(batch);
    nodes = {
      ...instanceOperations(),
      move: (id, x, y) => {
        matrices[id * 16 + 12] = x;
        matrices[id * 16 + 13] = y;
      },
      appearance: (id, index) => instances.setColorAt(id, color.setHex(palette[index]!)),
      commit: (first, end, stride) => {
        const edited = changingColor ? instances.instanceColor! : attribute;
        const components = edited.itemSize;

        if (stride === 1) {
          if (end < workload.count) {
            edited.addUpdateRange(first * components, (end - first) * components);
          }
        } else {
          for (let id = first; id < end; id += stride) {
            edited.addUpdateRange(id * components, components);
          }
        }

        edited.needsUpdate = true;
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
      for (let i = 0; i < targets.length; i++) {
        renderer.setRenderTarget(targets[i]!);
        renderer.render(scene, cameras[i]!);
      }

      renderer.setRenderTarget(working);
      renderer.render(composition, outputCamera);
      renderer.setRenderTarget(null);
      renderer.render(output, outputCamera);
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

      for (const target of targets) {
        target.dispose();
      }

      working.dispose();

      for (const material of materialsForView) {
        material.dispose();
      }

      finalMaterial.dispose();
      tile.dispose();
      outputPlane.dispose();
      renderer.dispose();
    },
  };
};
