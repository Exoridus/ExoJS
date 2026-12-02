# @codexo/exojs/skeleton

Native 2D skeletal and cutout animation for ExoJS: reusable rigs, slots with
rigid or weighted attachments, bone sockets for ordinary scene nodes, IK and
chain constraints, and a native JSON format. Animation playback uses the Core
`AnimationController` and `AnimationClip`.

Ships inside `@codexo/exojs`; import it from the `/skeleton` subpath.

```ts
import { AnimationClip, Container, Texture } from '@codexo/exojs';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

declare const parts: Texture;

const rig = new SkeletonData(
  {
    bones: [{ name: 'body' }, { name: 'arm', parent: 'body', x: 12, y: -20, length: 40 }, { name: 'hand', parent: 'arm', x: 40 }],
    slots: [
      { name: 'arm', bone: 'arm', attachment: 'arm' },
      { name: 'body', bone: 'body', attachment: 'body' },
    ],
    skins: { default: { body: { body: {} }, arm: { arm: { x: 20 } } } },
    animations: {
      wave: {
        loop: true,
        tracks: {
          'arm/rotation': [
            [0, -20, 'sineInOut'],
            [0.5, 40, 'sineInOut'],
            [1, -20],
          ],
        },
      },
    },
  },
  { regions: { body: parts, arm: parts } },
);

const robot = new Skeleton(rig);
const anim = robot.animate({ states: { wave: rig.animation('wave') } });

robot.attach('hand', new Container());
anim.play('wave');
```

## What it covers

- **Rigs** (`SkeletonData`): validated, immutable bones, slots, skins,
  constraints and clips, shared by any number of `Skeleton` instances.
- **Cutout characters**: region attachments with pivots, offsets, mirroring and
  draw order, rendered as ordinary sprites so batching and materials apply.
- **Sockets** (`Skeleton.attach`): containers that follow a bone's final pose,
  for weapons, lights, particle emitters, sensors and gameplay points.
- **Procedural control**: write bone values in `onPose`, aim bones, add your
  own `SkeletonConstraint`s.
- **Constraints**: one- and two-bone IK (`ik`) and FABRIK chains (`chain`)
  with fixed or trailing roots.
- **Weighted meshes**: per-vertex bone weights skinned on the CPU into a Core
  `Mesh`, identical on WebGL2 and WebGPU.
- **Mesh shapes**: named vertex offsets (blend shapes) weighted per slot by
  animation channels or `Slot.setShapeWeight`, for faces, cloth and
  flexible parts; recomputed from setup geometry, so they never accumulate.
- **Clipping**: `clip` attachments clip a draw-order range of slots to a
  bone-attached polygon through Core's stencil clip.
- **Assets**: `skeletonExtension` loads `.skeleton.json` files with their images.
- **Spine import** (`@codexo/exojs/skeleton/spine`): `convertSpineSkeleton`, `parseSpineAtlas` and `spineAtlasRegions` convert
  supported Spine 3.8 to 4.2 JSON and atlas features into native rigs, with warnings for unsupported features.

The [real-export qualification runner](../../scripts/qualification/SPINE.md)
uses pinned Essential and Pro examples stored outside the repository. Its reports
separate conversion checks from actual WebGL2/WebGPU rendering and preserve all
unsupported-feature warnings. Successful playback does not imply exact Spine
fidelity: shear and unsupported constraints can change
the result, and the native weighted-mesh representation uses a shared bind position.
Delayed first keys hold the setup value until their original time. When layering
imported clips, this writes setup values during the leading interval instead of
preserving a lower Spine track's value.

## Texture ownership

`convertSpineSkeleton` returns plain definition data and warnings. `spineAtlasRegions` borrows the page textures supplied by the caller; it creates frame metadata without copying or owning the images. Rigs and their instances can share those textures. Destroying a `Skeleton` destroys its drawables and sockets, while the reusable `SkeletonData` and external textures remain available. Release caller-owned textures only after every rig instance that uses them is finished.

For native files loaded with `skeletonType`, the loader owns the `images` dependencies for as long as a loader scope claims the rig. Keep that scope alive while using the data or its instances, then destroy the instances and release the scope. Another independent claim on the same image keeps it resident. There is no separate `SkeletonData.destroy()` operation.

See the Animation guide for the update order, gameplay synchronization and
performance notes.
