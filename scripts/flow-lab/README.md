# Night Post

Call Pip and decide where the last spark goes. The harbor fills with lanterns or the stars come out. Return during a shot to send the courier home from the current camera pose. Repeat without reloading. The code button opens the live state and the exact JSON used for playback.

## Run

Use the repository's Node 24 and pnpm toolchain. From the repository root run

```sh
pnpm bootstrap
pnpm build
node --import tsx scripts/flow-lab/build.ts
```

Open `.workspace/flow-lab/ExoJS-Night-Post.html` in a browser. The file embeds the built engine, scene and sounds. Append `?backend=webgl2` or `?backend=webgpu` to force a backend. Auto selection is the default. WebGPU requires a secure context on supported browsers. Serving the output directory from localhost also works.

Click or tap the on-screen actions. **1** calls Pip, chooses the harbor or returns after delivery. **2** chooses the stars. **Escape** closes the inspector or returns from a flight. Gamepad South, West and East map to the first, second and return actions. The sound button mutes playback. The scene uses captions and sound effects. Playback can be silent before a browser accepts a user gesture or if decoding fails.

[Definition](night-post.ts) · [TypeScript consumer](client.ts) · [Validation and sequence compilation](definition.ts) · [State ownership](flow.ts) · [Generator comparison](benchmark.ts)

## Author a sequence

The lab imports the built public `@codexo/exojs` with its animation, audio, input, rendering, rendering/3d and lighting/3d entries. The flow adapter itself is local. No package install path for Flow has been assigned.

The opening starts a camera move, a wave and a delayed greeting together. In an ordinary ExoJS generator, given the same typed application registry, that beat reads as follows.

```ts
import type { Sequence } from '@codexo/exojs';
import type { Registry } from './flow.ts';
import type { Delivery } from './night-post.ts';

export const welcome = (game: Registry<Delivery>): Sequence =>
  function* (context) {
    yield* context.all([
      lane => lane.waitFor(game.actions.camera.start('close'), { cancelOnExit: true }),
      lane => lane.waitFor(game.actions.gesture.start('greet'), { cancelOnExit: true }),
      function* (lane) {
        yield* lane.wait(14 / 60);
        game.cues.hello!();
      },
    ]);
    game.cues.ask!();
  };
```

Use a generator directly for local control flow, calculations, a dynamically chosen set of actors, signal or promise waits, and bespoke `try/finally` cleanup. Its owner still decides when to cancel the handle and which inputs are legal. The equivalent [welcome sequence](night-post.ts) can be inspected and checked before it plays. Change the timing or branch order in the data. Keep camera paths, animation binding, mixer policy, UI, inventory writes, permissions and quest rules in application code. Those are the only places where the words in the JSON acquire effects.

`FlowDefinition<Delivery>` couples each action name to its argument type. Serialize it once with `JSON.stringify`, or supply the same JSON text from a file. The constructor checks version 1, all destinations and invocations, both sides of branches, unused sequences, allowed fields, registry membership and action arguments. It freezes the parsed values and captures the selected handlers. Keep validators pure and use synchronous predicates and cues. A cue returns nothing and is a one-shot effect. For work with a lifetime, return a fresh owned `Completion & Cancelable` from an action. A tween's `start()` and a controller's `play()` supply these directly. A custom asynchronous adapter should publish its outcome on its own handle and stop its work on cancel. Never write into a later scene from a promise continuation.

## Timing, ownership and replay

- Register one Flow with `scene.systems.add(flow)`, then call `flow.start()`. The scene's fixed step and the flow rate must agree, here 60 Hz. In headless code call `step()` once per tick. The consumer advances its own TweenSystem and AnimationController in `Scene.fixedUpdate`, before the system polls the resulting handles. Scene suspension stops both. An app-level UI flow can be driven by a different owner. No wall-clock timer advances a wait.
- A state waits for events, offers choices, invokes one sequence, or ends the run. Capture the current `entry.send` when binding a callback. The first valid transition reserves that entry. Unknown events, competing clicks and old entry functions return false. A choice records the selected key until the next choice or a new run. Only registered predicates can interpret it.
- A tick consumes the reserved event before polling completions. State exit invalidates the old entry, cancels its root and releases its owned work before entering the target. An input-triggered invocation can start that tick. A completion or error enters its target after the tick, so chained invocations always cross a tick boundary. Events sent during processing wait for the next tick and expire on exit. Recursive stepping is rejected.
- The existing Sequencer runs each compiled array in order. The private Sequencer counts one virtual second per tick so a timer and a completion on the same tick cannot drift apart. The fixed step and all game-side animations still use real seconds. The first execution establishes tick zero. Operations are observed from the following tick. Parallel groups explicitly join all branches or race them. The Sequencer orders by deadline and ready order, including declaration order for sibling waits registered together. A race cancels the remaining owned lanes when the first settles. Effects already fired are irreversible.
- Concurrent actions claiming the same channel within a flow fail. Each action releases its claim in `finally`. A failure cancels siblings and takes the state's optional error edge, retaining `flow.error` for diagnosis. An unhandled failure ends the run. An externally cancelled operation cancels the run. Use an explicit back event for a graceful return, and `cancel()` or system detach for synchronous teardown.
- Replay starts a fresh execution after completion, cancellation or failure. Restore application facts separately. For reproducible input playback record the tick, accepted events and external completion outcomes. The JSON describes the show. It cannot restore a live audio voice, pending IO or a suspended generator.

This bounded prototype accepts at most 262,144 UTF-16 code units, 960 operations, nesting depth 24, 32 lanes per group and a rate of 1 through 1,000 Hz. A wait can span 0 through 2,147,483,647 ticks. An empty array finishes immediately. Use a separate input state for manual continuation. There are no expressions, arbitrary calls, hidden global event subscriptions or automatic undo.

## Verify

The lab project checks the client, benchmark and their imports with the engine's strict settings. The repository scripts project covers the entire lab, including the Node build and browser harness with its shared PNG decoder.

```sh
pnpm typecheck:scripts
pnpm exec tsc -p scripts/flow-lab
pnpm exec vitest run --project=exojs test/qualification/flow.test.ts test/core/sequencer.test.ts test/core/sequencer-integration.test.ts test/site/playground-design.test.ts
node .workspace/flow-lab/benchmark.mjs
node --import tsx scripts/flow-lab/check.ts
```

The benchmark alternates warm runs of a handwritten generator, its data equivalent and construction from JSON. Both runners join three- and five-tick lanes and emit one verified cue in six calls. The comparison includes lifecycle allocations. The generator reuses its scheduler and the terminal flow replaces its private clock. It reports the median of nine batches of 10,000 after three warmups. The build reports minified and compressed bytes with the engine external. These are CPU and size probes. Rendering and game handlers have separate costs.

The browser check uses Playwright Chromium or the executable in `CHROMIUM`. It uses the repository Chromium profiles for WebGL2 and WebGPU, drives the HTML offline at desktop and portrait sizes, checks for Pip in the rendered pixels, verifies interruption before a delivery cue, checks submitted audio buffers, and saves branch and reset frames under `.workspace/visual-review/current/`. Physical devices, controller mapping on hardware, speaker output and artistic acceptance require separate checks.

## Integration path

1. Keep this lab out of package exports and discovery while the public package migration settles. Review the two authoring paths, the single-event policy, branch cancellation and compact captures.
2. With maintainer approval, move only the definition and flow modules to the optional location selected by the migration. Retain the public Sequencer contract. Qualify packed external consumers, declaration generation, tree shaking and bundle budgets without bringing rendering into the adapter.
3. Exercise a second consumer with real asset gates and an idempotent application commit before defining skip semantics. Consider stable node IDs, tracing, schema migration and named checkpoints when content needs them. Keep editor tooling, arbitrary save/resume and network authority separate.

Pip, its keyframes, the sky and the story are original to this example. The embedded bell, glass and wood impacts come from the repository's [Kenney Impact Sounds, CC0](../../examples/assets/licenses/kenney-impact-sounds.txt). ExoJS is distributed under the [MIT license](../../LICENSE).
