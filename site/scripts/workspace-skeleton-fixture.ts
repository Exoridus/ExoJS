/** Authored inline fixture shared by the workspace browser and package-contract checks. */
export const workspaceSkeletonPath = 'src/rigs/hero.ts';

export const workspaceSkeletonMarker = { bones: 2, x: 30, y: -10 };

export const workspaceSkeletonSource = `import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';
import { convertSpineSkeleton } from '@codexo/exojs/skeleton/spine';

export const createWorkspaceSkeleton = (): Skeleton => {
  const { definition, warnings } = convertSpineSkeleton({
    skeleton: { spine: '4.2.0' },
    bones: [
      { name: 'root', x: 10, y: 4 },
      { name: 'tip', parent: 'root', x: 20, y: 6 },
    ],
  });

  if (warnings.length > 0) throw new Error(warnings.join('\\n'));

  return new Skeleton(new SkeletonData(definition));
};
`;

export const withWorkspaceSkeleton = (main: string): string => `import { createWorkspaceSkeleton } from './rigs/hero';
${main}
const workspaceSkeleton = createWorkspaceSkeleton();
app.scenes.currentScene!.root.addChild(workspaceSkeleton);
const workspaceSocket = workspaceSkeleton.attach('tip');
workspaceSkeleton.updatePose();
Reflect.set(globalThis, '__workspaceSkeleton', {
  bones: workspaceSkeleton.bones.length,
  x: workspaceSocket.x,
  y: workspaceSocket.y,
});
`;
