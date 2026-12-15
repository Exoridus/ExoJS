import type { SpatialAnimationClip } from '@codexo/exojs/spatial/animation';
import type { GltfModel } from '@codexo/exojs/spatial/gltf';

export interface WayfarerUpperBody {
  readonly clip: SpatialAnimationClip;
  readonly mask: readonly string[];
  readonly jointNames: readonly string[];
}

/** The authored Spine subtree contains the torso, head and arms, leaving Root, Hips and both legs on locomotion. */
export const wayfarerUpperBody = (model: GltfModel): WayfarerUpperBody => {
  const spine = model.nodes.findIndex(node => node.name === 'Spine');
  const clip = model.animations[model.animationIndex('Action')];

  if (spine === -1 || clip === undefined) {
    throw new Error('The Wayfarer layer requires its authored Spine joint and Action clip.');
  }

  const joints = new Set(model.skins.flatMap(skin => skin.joints));
  const pending = [spine];
  const mask: string[] = [];
  const jointNames: string[] = [];

  while (pending.length > 0) {
    const index = pending.pop();
    const node = index === undefined ? undefined : model.nodes[index];

    if (index === undefined || node === undefined) {
      throw new Error('The Wayfarer upper-body hierarchy contains an invalid node.');
    }

    if (joints.has(index)) {
      mask.push(`nodes/${index}`);
      jointNames.push(node.name);
    }

    pending.push(...node.children);
  }

  return { clip, mask: Object.freeze(mask), jointNames: Object.freeze(jointNames) };
};
