import { Mesh, type Texture } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';
import { convertSpineSkeleton, parseSpineAtlas, spineAtlasRegions } from '@codexo/exojs/skeleton/spine';

export interface SpineCase {
  readonly id: string;
  readonly label: string;
  readonly json: string;
  readonly atlas: string;
  readonly skin: string;
  readonly motion: string;
}

export interface SpinePoseSummary {
  readonly bones: number;
  readonly visibleAttachments: number;
  readonly meshVertices: number;
  readonly signature: string;
}

/** Public pose and mesh state, checked after native animation and constraints. */
export const inspectSpinePose = (skeleton: Skeleton): SpinePoseSummary => {
  const values: number[] = [];
  let meshVertices = 0;

  for (const bone of skeleton.bones) {
    values.push(bone.x, bone.y, bone.rotation, bone.scaleX, bone.scaleY, bone.skeletonX, bone.skeletonY, bone.skeletonRotation);
  }

  for (const child of skeleton.children) {
    if (child instanceof Mesh) {
      values.push(...child.vertices);
      meshVertices += child.vertices.length / 2;
    }
  }

  for (const constraint of skeleton.constraints) {
    values.push(constraint.mix);
  }

  if (values.some(value => !Number.isFinite(value))) {
    throw new Error('Native skeleton evaluation produced a non-finite bone, mesh vertex, or constraint value.');
  }

  return {
    bones: skeleton.bones.length,
    visibleAttachments: skeleton.slots.filter(slot => slot.visible && slot.attachment !== null).length,
    meshVertices,
    signature: JSON.stringify(values.map(value => Math.round(value * 1e5) / 1e5)),
  };
};

/** Compiles the unmodified export through the public native conversion surface. */
export const loadSpineCase = (json: unknown, atlasText: string, pages: Readonly<Record<string, Texture>>) => {
  const conversion = convertSpineSkeleton(json);
  const atlas = parseSpineAtlas(atlasText);
  const data = new SkeletonData(conversion.definition, { regions: spineAtlasRegions(atlas, pages) });
  let regions = 0;
  let rigidMeshes = 0;
  let weightedMeshes = 0;

  for (const skin of data.skins.values()) {
    for (const attachments of skin.values()) {
      for (const attachment of attachments.values()) {
        if (attachment.type === 'region') {
          regions++;
        } else if (attachment.type === 'mesh') {
          if (attachment.weighted) {
            weightedMeshes++;
          } else {
            rigidMeshes++;
          }
        }
      }
    }
  }

  return { data, warnings: conversion.warnings, attachments: { regions, rigidMeshes, weightedMeshes } };
};

/** Conversion qualification does not require a browser and makes no rendering claim. */
export const sampleSpineCase = (data: SkeletonData, skin: string) => {
  const setup = new Skeleton(data, { skin });
  const setupPose = inspectSpinePose(setup);

  setup.destroy();

  const animations = [];

  for (const [name, clip] of data.animations) {
    const skeleton = new Skeleton(data, { skin });
    const controller = skeleton.animate({ states: { clip } });
    const events: string[] = [];
    const poses = new Set<string>();

    controller.onEvent.add(event => events.push(event.name));

    try {
      let previous = 0;

      for (let sample = 0; sample <= 32; sample++) {
        const time = (clip.duration * sample) / 32;

        controller.update(time - previous);
        poses.add(inspectSpinePose(skeleton).signature);
        previous = time;
      }

      const expectedEvents = clip.events.map(event => event.name);

      if (JSON.stringify(events) !== JSON.stringify(expectedEvents)) {
        throw new Error(`Animation "${name}" dispatched ${JSON.stringify(events)} instead of ${JSON.stringify(expectedEvents)}.`);
      }

      animations.push({ name, duration: clip.duration, samples: 33, distinctPoses: poses.size, events });
    } finally {
      skeleton.destroy();
    }
  }

  return { setup: { ...setupPose, signature: undefined }, animations };
};
