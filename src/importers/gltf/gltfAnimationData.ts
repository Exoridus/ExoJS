import {
  AnimationClip3D,
  type AnimationClipChannel3D,
  type AnimationClipInterpolation3D,
  type AnimationClipPath3D,
} from '#animation/3d/AnimationClip3D';

import type { GltfAccessor } from './GltfAccessor';
import {
  array,
  type DecodeBudget,
  fail,
  GLTF_LIMITS,
  integer,
  name,
  optionalIndex,
  record,
  records,
  reference,
  requireGltfValue,
  string,
} from './gltfData';
import type { GltfHierarchy, GltfMeshDefinition, GltfNodeDefinition, GltfTables } from './gltfDocument';

/** Identifies the joints, optional skeleton root and inverse bind matrices used to skin a mesh. */
export interface GltfSkinDefinition {
  readonly name: string;
  readonly joints: readonly number[];
  readonly inverseBindMatrices: Float32Array | undefined;
  readonly skeleton: number | undefined;
}

const ancestors = (node: number, parents: Int32Array): number[] => {
  const chain: number[] = [];

  while (node !== -1) {
    chain.push(node);
    node = requireGltfValue(parents[node]);
  }

  return chain;
};

export const readGltfSkins = (
  tables: GltfTables,
  hierarchy: GltfHierarchy,
  meshes: readonly GltfMeshDefinition[],
  accessors: readonly GltfAccessor[],
  budget: DecodeBudget,
): readonly GltfSkinDefinition[] => {
  let jointCount = 0;
  const hierarchyRoots = Int32Array.from(hierarchy.nodes, (_, index) => requireGltfValue(ancestors(index, hierarchy.parents).at(-1)));
  const checkedMeshes = new Set<string>();
  const skins = tables.skins.map((source, index): GltfSkinDefinition => {
    const path = `skins[${index}]`;
    const joints = array(source.joints, `${path}.joints`, hierarchy.nodes.length).map((value, jointIndex) =>
      integer(value, `${path}.joints[${jointIndex}]`, 0, hierarchy.nodes.length - 1),
    );

    if (joints.length === 0 || new Set(joints).size !== joints.length) {
      fail(`${path}.joints`, 'skins require a nonempty list of unique joint nodes.');
    }

    if ((jointCount += joints.length) > GLTF_LIMITS.skinJoints) {
      fail(`${path}.joints`, `aggregate skin joint count exceeds ${GLTF_LIMITS.skinJoints}.`, 'limit');
    }

    const skeleton = optionalIndex(source.skeleton, hierarchy.nodes.length, `${path}.skeleton`);
    const firstAncestors = ancestors(requireGltfValue(joints[0]), hierarchy.parents);
    let common = new Set(firstAncestors);

    for (let joint = 1; joint < joints.length; joint++) {
      const current = new Set(ancestors(requireGltfValue(joints[joint]), hierarchy.parents));
      common = new Set([...common].filter(node => current.has(node)));
    }

    if (common.size === 0 || (skeleton !== undefined && !common.has(skeleton))) {
      fail(path, 'skin joints require a common hierarchy root, and skeleton must be an ancestor of every joint.');
    }

    let inverseBindMatrices: Float32Array | undefined;

    if (source.inverseBindMatrices !== undefined) {
      const matrices = reference(source.inverseBindMatrices, accessors, `${path}.inverseBindMatrices`);
      matrices.use('skin');

      if (matrices.type !== 'MAT4' || matrices.layout.componentType !== 5126 || matrices.count < joints.length) {
        fail(`${path}.inverseBindMatrices`, 'inverse bind matrices require FLOAT MAT4 and at least one matrix per joint.');
      }

      for (let matrix = 0; matrix < matrices.count; matrix++) {
        if (
          matrices.getRaw(matrix, 3) !== 0 ||
          matrices.getRaw(matrix, 7) !== 0 ||
          matrices.getRaw(matrix, 11) !== 0 ||
          matrices.getRaw(matrix, 15) !== 1
        ) {
          fail(`${path}.inverseBindMatrices`, 'inverse bind matrices must be affine.');
        }
      }

      inverseBindMatrices = matrices.allocateFloat32();
    }

    budget.add(joints.length * 16 * 8, path);

    return Object.freeze({ name: name(source.name, `${path}.name`), joints: Object.freeze(joints), inverseBindMatrices, skeleton });
  });

  for (const [nodeIndex, node] of hierarchy.nodes.entries()) {
    if (node.skin === undefined || node.mesh === undefined) {
      continue;
    }

    const skin = requireGltfValue(skins[node.skin]);
    const meshKey = `${node.mesh}/${node.skin}`;

    if (checkedMeshes.has(meshKey)) {
      continue;
    }

    checkedMeshes.add(meshKey);

    for (const primitive of requireGltfValue(meshes[node.mesh]).primitives) {
      if (primitive.attributes.JOINTS_0 === undefined || primitive.attributes.WEIGHTS_0 === undefined) {
        fail(`nodes[${nodeIndex}].skin`, 'every primitive of a skinned mesh requires JOINTS_0 and WEIGHTS_0.');
      }

      for (let set = 0; set < 2; set++) {
        const joints = primitive.attributes[`JOINTS_${set}`];

        if (joints !== undefined) {
          for (let vertex = 0; vertex < joints.count; vertex++) {
            for (let component = 0; component < 4; component++) {
              if (joints.getRaw(vertex, component) >= skin.joints.length) {
                fail(`nodes[${nodeIndex}].skin`, 'a vertex joint index exceeds this node skin joint count.');
              }
            }
          }
        }
      }
    }
  }

  for (const [sceneIndex, scene] of hierarchy.scenes.entries()) {
    const roots = new Set(scene.nodes);

    for (let nodeIndex = 0; nodeIndex < hierarchy.nodes.length; nodeIndex++) {
      const node = requireGltfValue(hierarchy.nodes[nodeIndex]);

      if (node.skin === undefined) {
        continue;
      }

      const nodeRoot = requireGltfValue(hierarchyRoots[nodeIndex]);

      if (!roots.has(nodeRoot)) {
        continue;
      }

      const jointRoot = requireGltfValue(hierarchyRoots[requireGltfValue(requireGltfValue(skins[node.skin]).joints[0])]);

      if (!roots.has(jointRoot)) {
        fail(`scenes[${sceneIndex}]`, 'a skinned node and its joint hierarchy must belong to the same scene.');
      }
    }
  }

  return Object.freeze(skins);
};

interface GltfAnimationSampler {
  readonly input: GltfAccessor;
  readonly output: GltfAccessor;
  readonly interpolation: AnimationClipInterpolation3D;
}

const animationItemSize = (path: AnimationClipPath3D, node: GltfNodeDefinition, meshes: readonly GltfMeshDefinition[]): number => {
  if (path === 'rotation') {
    return 4;
  }

  if (path === 'weights') {
    return node.mesh === undefined ? 0 : requireGltfValue(meshes[node.mesh]).weights.length;
  }

  return 3;
};

const checkRotationOutput = (
  output: GltfAccessor,
  keyCount: number,
  multiplier: number,
  normalized: boolean,
  path: string,
  checked: Map<GltfAccessor, Set<number>>,
): void => {
  const rotations = checked.get(output) ?? new Set<number>();

  if (rotations.has(multiplier)) {
    return;
  }

  for (let frame = 0; frame < keyCount; frame++) {
    const element = frame * multiplier + (multiplier === 3 ? 1 : 0);
    const length = Math.hypot(output.get(element, 0), output.get(element, 1), output.get(element, 2), output.get(element, 3));

    // Published glTF examples round authored float quaternions to three
    // decimals. Bound that rounding error; playback normalizes the result.
    if (Math.abs(length - 1) > (normalized ? 0.02 : 1e-3)) {
      fail(path, 'rotation values must be unit quaternions; cubic tangents are not normalized.');
    }
  }

  rotations.add(multiplier);
  checked.set(output, rotations);
};

const checkAnimationOutput = (
  sampler: GltfAnimationSampler,
  targetPath: AnimationClipPath3D,
  itemSize: number,
  path: string,
  checkedRotations: Map<GltfAccessor, Set<number>>,
): void => {
  const { input, output, interpolation } = sampler;
  const expectedType = targetPath === 'weights' ? 'SCALAR' : `VEC${itemSize}`;
  const normalized = [5120, 5121, 5122, 5123].includes(output.layout.componentType) && output.layout.normalized;
  const validComponents = output.layout.componentType === 5126 || ((targetPath === 'rotation' || targetPath === 'weights') && normalized);
  const multiplier = interpolation === 'CUBICSPLINE' ? 3 : 1;
  const expectedCount = input.count * multiplier * (targetPath === 'weights' ? itemSize : 1);

  if (itemSize === 0 || output.type !== expectedType || !validComponents || output.count !== expectedCount) {
    fail(path, 'animation output shape/count does not match the target property, key count and interpolation.');
  }

  if (targetPath === 'rotation') {
    checkRotationOutput(output, input.count, multiplier, normalized, path, checkedRotations);
  }
};

export const readGltfAnimations = (
  tables: GltfTables,
  hierarchy: GltfHierarchy,
  meshes: readonly GltfMeshDefinition[],
  accessors: readonly GltfAccessor[],
  budget: DecodeBudget,
): readonly AnimationClip3D[] => {
  const copies = new Map<GltfAccessor, Float32Array>();
  const checkedTimes = new Set<GltfAccessor>();
  const checkedRotations = new Map<GltfAccessor, Set<number>>();

  const copy = (accessor: GltfAccessor): Float32Array => {
    let values = copies.get(accessor);

    if (values === undefined) {
      values = accessor.allocateFloat32();
      copies.set(accessor, values);
    }

    return values;
  };

  let channelCount = 0;

  return Object.freeze(
    tables.animations.map((source, animationIndex) => {
      const path = `animations[${animationIndex}]`;
      const samplers = records(source.samplers, `${path}.samplers`, GLTF_LIMITS.animationChannels, false).map((sampler, index) => {
        const samplerPath = `${path}.samplers[${index}]`;
        const input = reference(sampler.input, accessors, `${samplerPath}.input`);
        const output = reference(sampler.output, accessors, `${samplerPath}.output`);
        const interpolation = sampler.interpolation ?? 'LINEAR';
        input.use('animation');
        output.use('animation');

        if (input.type !== 'SCALAR' || input.layout.componentType !== 5126 || input.min === undefined || input.max === undefined) {
          fail(`${samplerPath}.input`, 'animation times require a FLOAT SCALAR accessor with min/max bounds.');
        }

        if (!['STEP', 'LINEAR', 'CUBICSPLINE'].includes(interpolation as string)) {
          fail(`${samplerPath}.interpolation`, 'unsupported animation interpolation.', 'unsupported');
        }

        if (interpolation === 'CUBICSPLINE' && input.count < 2) {
          fail(`${samplerPath}.input`, 'cubic spline interpolation requires at least two keys.');
        }

        if (!checkedTimes.has(input)) {
          let previous = -1;

          for (let key = 0; key < input.count; key++) {
            const time = input.getRaw(key);

            if (time < 0 || time <= previous) {
              fail(`${samplerPath}.input`, 'animation timestamps must be nonnegative and strictly increasing.');
            }

            previous = time;
          }

          checkedTimes.add(input);
        }

        return { input, output, interpolation: interpolation as AnimationClipInterpolation3D };
      });
      const sourceChannels = array(source.channels, `${path}.channels`, GLTF_LIMITS.animationChannels);

      if (samplers.length === 0 || sourceChannels.length === 0 || (channelCount += sourceChannels.length) > GLTF_LIMITS.animationChannels) {
        fail(path, 'animations require channels and samplers within the aggregate channel budget.', 'limit');
      }

      const targets = new Set<string>();
      const channels: AnimationClipChannel3D[] = [];
      let duration = 0;

      for (const [channelIndex, value] of sourceChannels.entries()) {
        const channelPath = `${path}.channels[${channelIndex}]`;
        const channel = record(value, channelPath);
        const target = record(channel.target, `${channelPath}.target`);
        const sampler = reference(channel.sampler, samplers, `${channelPath}.sampler`);
        // Preserve the authored timeline, even if its longest channel cannot be played.
        duration = Math.max(duration, sampler.input.getRaw(sampler.input.count - 1));
        const extensions = target.extensions === undefined ? undefined : record(target.extensions, `${channelPath}.target.extensions`);
        const pointer = 'KHR_animation_pointer';

        if (target.path === 'pointer' || extensions?.[pointer] !== undefined) {
          const site = `${channelPath}.target.extensions.${pointer}`;

          if (target.path !== 'pointer' || target.node !== undefined || !tables.extensions.has(pointer)) {
            fail(site, 'KHR_animation_pointer must be declared in extensionsUsed and target path "pointer" without a node.');
          }

          const pointerPath = `${site}.pointer`;
          const property = string(record(extensions?.[pointer], site).pointer, pointerPath);

          if (!property.startsWith('/') || /~(?![01])/u.test(property)) {
            fail(pointerPath, 'expected a JSON Pointer to an animated property.');
          }

          tables.diagnostics.push(
            Object.freeze({
              code: 'ignored-channel',
              path: pointerPath,
              message: `KHR_animation_pointer is unsupported. Skipped animation of ${property}.`,
            }),
          );
          continue;
        }

        const targetPath = target.path as AnimationClipPath3D;

        if (!['translation', 'rotation', 'scale', 'weights'].includes(targetPath)) {
          fail(`${channelPath}.target.path`, 'unsupported animation target property.', 'unsupported');
        }

        if (target.node === undefined) {
          tables.diagnostics.push(
            Object.freeze({ code: 'ignored-channel', path: channelPath, message: 'Animation channel without a target node is ignored.' }),
          );
          continue;
        }

        const nodeIndex = integer(target.node, `${channelPath}.target.node`, 0, hierarchy.nodes.length - 1);
        const node = requireGltfValue(hierarchy.nodes[nodeIndex]);
        const key = `${nodeIndex}/${targetPath}`;

        if (targets.has(key) || node.matrixAuthored) {
          fail(`${channelPath}.target`, 'animation targets must be unique within a clip and cannot reference matrix-authored nodes.');
        }

        targets.add(key);
        const itemSize = animationItemSize(targetPath, node, meshes);
        const { input, output, interpolation } = sampler;
        checkAnimationOutput(sampler, targetPath, itemSize, channelPath, checkedRotations);

        // AnimationClip3D copies key data to share it safely across instances.
        budget.add((input.count + output.count * output.components) * 8, channelPath);
        channels.push({
          nodeIndex,
          path: targetPath,
          interpolation,
          itemSize,
          times: copy(input),
          values: copy(output),
        });
      }

      return new AnimationClip3D({ name: name(source.name, `${path}.name`), channels, duration });
    }),
  );
};
