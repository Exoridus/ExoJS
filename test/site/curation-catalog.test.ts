// @vitest-environment node
import fs from 'node:fs';

import { describe, expect, it } from 'vitest';

import curation from '../../docs/curation/catalog.json';
import { getRunnableExamples } from '../../site/src/lib/examples-catalog';

describe('curated curriculum preservation', () => {
  it('owns exactly 48 unique targets, each with an existing primary source and one batch', () => {
    expect(curation.targets).toHaveLength(48);
    expect(new Set(curation.targets.map(target => target.id)).size).toBe(48);
    expect(new Set(curation.targets.map(target => target.source)).size).toBe(48);
    expect(curation.targets.map(target => target.number)).toEqual(Array.from({ length: 48 }, (_, index) => index + 1));

    for (const target of curation.targets) {
      expect(fs.existsSync(target.source)).toBe(true);
      expect(target.batch).toMatch(/^B[1-6]$/);
      expect(curation.contracts.some(contract => contract.source === target.source && contract.target === target.id)).toBe(true);
    }
  });

  it('retains every one of the 111 original runnable sources and subsequent direct links', () => {
    const paths = getRunnableExamples().map(example => `examples/${example.path.replace(/\.js$/, '.ts')}`);

    expect(curation.contracts).toHaveLength(111);
    expect(new Set(curation.contracts.map(contract => contract.source)).size).toBe(111);
    expect(paths.sort()).toEqual(
      [
        ...curation.contracts.map(contract => contract.source),
        'examples/guide-fixtures/component-motion.ts',
        'examples/guide-fixtures/pooled-projectiles.ts',
        'examples/guide-fixtures/platform-jump.ts',
        'examples/guide-fixtures/chase.ts',
        'examples/guide-fixtures/moving-orbs.ts',
        'examples/guide-fixtures/pier-walk.ts',
        'examples/guide-fixtures/first-scene.ts',
        'examples/guide-fixtures/quadtree.ts',
        'examples/guide-fixtures/enemy-sensors.ts',
        'examples/guide-fixtures/plank-bridge.ts',
        'examples/guide-fixtures/push-out.ts',
        'examples/guide-fixtures/basic-hud.ts',
        'examples/guide-fixtures/name-form.ts',
        'examples/guide-fixtures/typed-events.ts',
        'examples/guide-fixtures/basic-emitter.ts',
        'examples/guide-fixtures/basic-lightmap.ts',
        'examples/guide-fixtures/falling-box.ts',
        'examples/guide-fixtures/kinematic-sensor-pose.ts',
        'examples/guide-fixtures/parallax-scene.ts',
        'examples/guide-fixtures/pause-scene.ts',
        'examples/guide-fixtures/pickup-count.ts',
        'examples/guide-fixtures/pickup-hud.ts',
        'examples/guide-fixtures/spatial-box.ts',
        'examples/guide-fixtures/spatial-depth.ts',
        'examples/guide-fixtures/ferry-crossing.ts',
        'examples/guide-fixtures/first-movement.ts',
        'examples/guide-fixtures/application-loading.ts',
        'examples/guide-fixtures/aseprite-tags.ts',
        'examples/guide-fixtures/text-styles.ts',
        'examples/guide-fixtures/bitmap-layout.ts',
        'examples/geometry-graphics/graphics-quality-lab.ts',
        'examples/geometry-graphics/graphics-stroke-lab.ts',
        'examples/geometry-graphics/circles-curves-strokes.ts',
        'examples/geometry-graphics/vector-zoom-dpi.ts',
        'examples/geometry-graphics/static-graphics-optimization.ts',
        'examples/geometry-graphics/dynamic-graphics-stress.ts',
        'examples/geometry-graphics/large-graphics-reuse.ts',
        'examples/geometry-graphics/antialiasing-backends.ts',
        'examples/application-scenes/pixelfx-transitions.ts',
        'examples/application-scenes/transition-gallery.ts',
        'examples/physics/materials-playground.ts',
        'examples/physics/silk-and-glass.ts',
        'examples/showcase/collect-survive.ts',
        'examples/application-scenes/explicit-preload.ts',
        'examples/application-scenes/loading-transition.ts',
        'examples/application-scenes/typed-custom-assets.ts',
        'examples/application-scenes/native-exopack.ts',
        'examples/getting-started/lazy-sprite.ts',
        'examples/scene-graph/prefab-format-3.ts',
        'examples/sprites-textures/shared-texture-ownership.ts',
        'examples/showcase/boss-intro-sequence.ts',
        'examples/showcase/camera-rig-director.ts',
        'examples/ui/debug-inspector.ts',
        'examples/ui/observable-counter.ts',
        'examples/ui/player-stats.ts',
        'examples/lighting/color-transmission.ts',
        'examples/lighting/lighting-validation-lab.ts',
        'examples/tweens-animation/action-character.ts',
        'examples/tweens-animation/mech-titan.ts',
        'examples/tweens-animation/mech-serpent.ts',
        'examples/tweens-animation/weighted-deformation.ts',
        'examples/tweens-animation/mesh-shapes.ts',
        'examples/audio-fx/input-inspector.ts',
        'examples/audio-fx/musical-tuner.ts',
        'examples/audio-fx/melody-matching.ts',
        'examples/audio-fx/rhythm-analysis.ts',
        'examples/audio-fx/audio-calibration.ts',
        'examples/audio-fx/record-and-replay.ts',
        'examples/audio-fx/source-effects-and-emitters.ts',
        'examples/particles/advanced-particle-stress-lab.ts',
        'examples/particles/arcane-blade.ts',
        'examples/particles/dissolve-reassemble.ts',
        'examples/particles/fireworks-evolution.ts',
        'examples/particles/magic-projectile.ts',
        'examples/particles/particle-morphing-lab.ts',
        'examples/pathfinding/signal-yard.ts',
        'examples/vfx/black-hole.ts',
        'examples/vfx/inferno.ts',
        'examples/vfx/living-fog.ts',
        'examples/vfx/arcane-portal.ts',
        'examples/vfx/shockwave-impact-lab.ts',
        'examples/vfx/energy-shield.ts',
        'examples/vfx/fluid-playground.ts',
        'examples/vfx/native-transitions.ts',
        'examples/vfx/density-lighting.ts',
        'examples/vfx/analytic-energy-surfaces.ts',
        'examples/vfx/native-effect-assets.ts',
        'examples/vfx/gpu-native-fireworks.ts',
        'examples/vfx/particle-fluid-coupling.ts',
        'examples/vfx/projectile-impact.ts',
        'examples/vfx/swarm-arena.ts',
        'examples/vfx/combined-explosion.ts',
        'examples/scene-graph/transform-bounds-lab.ts',
        'examples/scene-graph/character-workshop.ts',
        'examples/showcase/orbital-survey.ts',
        'examples/vfx/character-transport.ts',
        'examples/spatial/asset-gallery.ts',
        'examples/spatial/radio-showroom.ts',
        'examples/vfx/spatial-stellar-morph.ts',
        'examples/vfx/spatial-arcane-arena.ts',
        'examples/vfx/spatial-inferno.ts',
        'examples/spatial/hd2d-adventure.ts',
        'examples/spatial/imported-character.ts',
        'examples/spatial/moon-rush.ts',
        'examples/spatial/lantern-relay.ts',
        'examples/spatial/harbor-mail.ts',
        'examples/pathfinding/otter-post.ts',
        'examples/spatial/material-environment.ts',
        'examples/spatial/solstice.ts',
        'examples/spatial/material-layers.ts',
        'examples/spatial/transmission.ts',
        'examples/spatial/meridian.ts',
        'examples/spatial/native-environment.ts',
        'examples/spatial/cargo-shift.ts',
        'examples/spatial/signal-step.ts',
        'examples/spatial/sunbreak.ts',
        'examples/spatial/tide-runner.ts',
        'examples/spatial/twin-flywheels.ts',
        'examples/spatial/wind-shrine.ts',
        'examples/spatial/ragdoll-lab.ts',
        'examples/spatial/transfer-station.ts',
        'examples/spatial/physics-vfx-arena.ts',
        'examples/audio-fx/sample-instruments.ts',
        'examples/audio-fx/musical-timeline-studio.ts',
        'examples/audio-fx/beat-intelligence-lab.ts',
        'examples/audio-fx/musical-light-garden.ts',
        'examples/spatial/streaming-budget.ts',
        'examples/spatial/adaptive-geometry.ts',
        'examples/spatial/geometry-districts.ts',
        'examples/spatial/retained-archipelago.ts',
        'examples/spatial/gpu-crystal-dunes.ts',
        'examples/spatial/dynamic-interior-lighting.ts',
        'examples/spatial/atmospheric-hd2d-lighting.ts',
        'examples/spatial/emissive-vfx-lighting.ts',
        'examples/lighting/radiance-rooms-next.ts',
      ].sort(),
    );

    for (const contract of curation.contracts) {
      expect(fs.existsSync(contract.source)).toBe(true);
    }

    expect(
      ['retain', 'polish', 'merge', 'guide-tool-test'].map(
        disposition => curation.contracts.filter(contract => contract.disposition === disposition).length,
      ),
    ).toEqual([17, 31, 12, 51]);
  });
});

it.each([
  ['input/multitouch.js', 'touch'],
  ['input/action-mapping.js', 'gamepad'],
])('keeps optional hardware optional for %s', (path, capability) => {
  const entry = getRunnableExamples().find(example => example.path === path);
  expect(entry).toMatchObject({ capabilities: expect.not.arrayContaining([capability]) });
});

it('reports the initialized renderer for every curated entry point', () => {
  for (const target of curation.targets) {
    expect(fs.readFileSync(target.source, 'utf8')).toMatch(/await startExample\(app, \(\) => app\.start\(/);
  }
});
