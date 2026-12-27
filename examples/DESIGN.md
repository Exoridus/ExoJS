# Playground design standard

A public example earns its place by showing one capability unusually clearly or by offering a distinct experience. There is no catalog size target. Prefer one strong example to a family of presets.

## What belongs where

- **Lesson.** Make the smallest useful program. Give the subject space. Plain geometry is appropriate when the geometry, coordinate space or API is the lesson.
- **Experience.** Compose a scene with a focal subject, coherent scale, light, palette and motion. Let a gesture visibly change the world. Use licensed assets through the shared catalog and record their provenance.
- **Lab.** Name the question and show a reproducible difference. A readout may stay visible only when it is the subject. Make precision controls opt-in and dismissible. Keep backend probes, performance matrices, validation scenes and superseded variations on direct routes.
- **Studio or UI lesson.** Persistent tools must operate on the authored work or demonstrate the actual widgets being taught. Justify each exception in review. A showcase title does not grant an exception.

## Interaction

1. Start on the subject. No generic panels, bottom control bars, unrelated button rows, sliders or dropdowns in ordinary examples, including restyled versions. Remove repeated titles, debug prose, permanent instructions and ornamental metrics.
2. Make the first action apparent through the scene, an accessible prompt or brief contextual feedback. Support pointer and touch together, keyboard alternatives and relevant gamepad input. Handle release, cancellation, focus loss and reset. Keep controls reachable on a phone without covering play.
3. Put explanation and editable TypeScript in the existing shell. Open the implementation first, include local dependencies, and preserve native canvas-only fullscreen, resize and standalone export. Keep the scene understandable in fullscreen.

## Acceptance

- [ ] Compare real desktop and narrow captures before and after. Check first frame, active state and a reset. Record motion when timing or interaction is the lesson.
- [ ] Perform the advertised gesture and alternate inputs. Verify the visible or audible result, compact hit targets and unclipped labels. Check every supported backend, console and network. Disclose untested hardware.
- [ ] Edit the visible source, run it and inspect the standalone archive. Verify metadata, guide links, aliases and direct routes. Check that fixtures stay out of public navigation, gallery and search.
- [ ] Run the [design regression test](../test/site/playground-design.test.ts). Review the experience independently. Passing automation alone cannot approve a visual change.
