# @codexo/exojs/skeleton

Build 2D cutout characters, weighted meshes and bone sockets with `@codexo/exojs/skeleton`. Use `/skeleton/spine` for Spine conversion and `/skeleton/formats` for format tools. The [character rig guide](https://exoridus.github.io/ExoJS/next/guide/rendering/character-rigs/) shows how to load artwork and drive a rig.

## Install

The rig, importer and format entries ship together in [Core 0.23](../../docs/README.md#packages).

```sh
npm install --save-exact @codexo/exojs
```

## Animate a bone

Run this scene in a browser. The amber marker follows the hand socket. The scene owns the skeleton through its root, and the skeleton owns its sockets. A rig with slots can also display artwork from borrowed textures.

```ts
import { Application, Color, Scene } from '@codexo/exojs';
import { Graphics } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

class WaveScene extends Scene {
  override init(): void {
    const data = new SkeletonData({
      bones: [{ name: 'arm' }, { name: 'hand', parent: 'arm', x: 80 }],
      animations: {
        wave: {
          loop: true,
          tracks: {
            'arm/rotation': [
              [0, -30],
              [0.5, 30],
              [1, -30],
            ],
          },
        },
      },
    });
    const robot = new Skeleton(data);
    const hand = new Graphics();

    hand.fillColor = new Color(0xffba60);
    hand.drawCircle(0, 0, 10);
    robot.setPosition(200, 150);
    robot.attach('hand', hand);
    this.root.addChild(robot);
    robot.animate({ states: { wave: data.animation('wave') } }).play('wave');
  }
}

const app = new Application({ scenes: { WaveScene }, canvas: { width: 400, height: 300, mount: 'body' } });

await app.start(WaveScene);
```

## Add a skin

The following example assumes a texture named `parts`. Attach the resulting skeleton to a scene before playing it.

```ts
import { Container, Texture } from '@codexo/exojs/rendering';
import { Skeleton, SkeletonData } from '@codexo/exojs/skeleton';

declare const parts: Texture;
declare const parent: Container;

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
parent.addChild(robot);
anim.play('wave');
```

## Typed timeline events

Declare the rig's complete marker union on `SkeletonDefinition<Event>` or `SkeletonData<Event>`. The compiled `animations` map and `animation(name)` retain `AnimationClip<Event>`, and `skeleton.animate({ states })` infers the shared event type for `onEvent`. Narrow `event.name` before reading its payload. If one marker name has both payload-bearing and payload-free forms, check `event.data` in that branch as well.

```ts
import type { AnimationController, AnimationStateOptions } from '@codexo/exojs/animation';
import type { Scene } from '@codexo/exojs';
import { Skeleton, SkeletonData, type SkeletonDefinition } from '@codexo/exojs/skeleton';

type RigEvent =
  | { name: 'hit-open'; time: number; data: { window: number; damageScale: number } }
  | { name: 'recover'; time: number; data?: undefined };
type Parameters = { speed: number };
type Action = 'attack';
declare const scene: Scene;

const definition: SkeletonDefinition<RigEvent> = {
  bones: [{ name: 'root' }],
  animations: {
    attack: {
      duration: 0.5,
      events: [
        { name: 'hit-open', time: 0.1, data: { window: 0, damageScale: 1.5 } },
        { name: 'recover', time: 0.4 },
      ],
    },
  },
};
const data = new SkeletonData(definition);
const skeleton = new Skeleton(data, { clock: 'fixed' });
scene.root.addChild(skeleton);
const states: Record<Action, AnimationStateOptions<Parameters, Action, RigEvent>> = {
  attack: { clip: data.animation('attack'), speed: parameters => parameters.speed },
};
const animator: AnimationController<Parameters, Action, RigEvent> = skeleton.animate<Parameters, Action, RigEvent>({
  clock: 'fixed',
  parameters: { speed: 1 },
  states,
});

animator.onEvent.add(event => {
  if (event.name === 'hit-open') {
    console.log(event.data.window, event.data.damageScale);
  }
});
```

`animate` attaches the controller as a component and inherits the skeleton's clock. An explicit clock must match it. Adding the skeleton to an active scene schedules the rig and its controller; constructing a controller with a target alone does not. Fixed-clock events arrive after the finalized pose and before scene fixed systems. Destroying the skeleton or its scene ends the attached controller.

When supplying parameter and state type arguments, supply the third event argument too. When sources have different event schemas, declare their union explicitly on the controller or its options. Heterogeneous sources without a common declared schema remain compatible through the untyped `AnimationEvent` contract, whose `data` is `unknown`.

The skeleton loader and Spine importer return that untyped contract. Skeleton format validation checks the rig and animation structure; it does not validate game-specific event payloads. Validate external markers with a schema or type guard before constructing typed definitions. A type argument or assertion does not perform that validation. The Animation guide includes a complete mounted fixed-clock scene and a checked external-data adapter.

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
- **Assets**: `{ type: SkeletonData, source }` loads `.skeleton.json` files with their images; no `extensions` entry is needed.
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

For native files loaded with `{ type: SkeletonData, source }`, the loader owns the `images` dependencies for as long as a loader scope claims the rig. Keep that scope alive while using the data or its instances, then destroy the instances and release the scope. Another independent claim on the same image keeps it resident. There is no separate `SkeletonData.destroy()` operation.

See [animation](https://exoridus.github.io/ExoJS/guide/rendering/animation/) for update order and gameplay synchronization.
