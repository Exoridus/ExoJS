import { describe, expect, test } from 'vitest';

import { EffectFormatError } from '../../../src/vfx/composition/EffectFormatError';
import { VisualEffect } from '../../../src/vfx/composition/VisualEffect';
import { VisualEffectInstance } from '../../../src/vfx/composition/VisualEffectInstance';

const ring = (options: { cues?: ReadonlyArray<{ id: string; at: number }>; loop?: boolean }) =>
  new VisualEffect({
    id: 'cued',
    timeline: [{ id: 'ring', at: 0, duration: 1, layer: { type: 'ring', radius: 10 } }],
    ...options,
  });

describe('timeline cues', () => {
  test('normalize in time order and round-trip through the document', () => {
    const effect = ring({
      cues: [
        { id: 'late', at: 0.8 },
        { id: 'start', at: 0 },
        { id: 'tie', at: 0.8 },
      ],
    });

    expect(effect.document.cues?.map(cue => cue.id)).toEqual(['start', 'late', 'tie']);
    expect(new VisualEffect({ id: 'copy', timeline: effect.document.timeline, cues: effect.toJSON().cues }).document.cues).toEqual(
      effect.document.cues,
    );
    expect(ring({}).toJSON()).not.toHaveProperty('cues');
  });

  test('reject duplicates, unknown keys and cues a loop can never reach', () => {
    expect(() =>
      ring({
        cues: [
          { id: 'a', at: 0 },
          { id: 'a', at: 1 },
        ],
      }),
    ).toThrow(EffectFormatError);
    expect(() => ring({ cues: [{ id: 'a', at: 0, extra: 1 } as unknown as { id: string; at: number }] })).toThrow('$.cues[0]');
    expect(() => ring({ loop: true, cues: [{ id: 'never', at: 1.5 }] })).toThrow('$.cues[0].at');
    expect(() => ring({ cues: [{ id: 'early', at: -1 }] })).toThrow('$.cues[0].at');
  });

  test('dispatch once per cycle as playback reaches them, never on seek', () => {
    const effect = ring({
      loop: true,
      cues: [
        { id: 'start', at: 0 },
        { id: 'impact', at: 0.35 },
      ],
    });
    const instance = new VisualEffectInstance(effect);
    const fired: string[] = [];
    instance.onCue.add((id, cycle) => fired.push(`${id}@${cycle}`));

    instance.update(0.3);
    expect(fired).toEqual(['start@0']);
    instance.update(0.1);
    expect(fired).toEqual(['start@0', 'impact@0']);
    instance.update(0.7);
    expect(fired).toEqual(['start@0', 'impact@0', 'start@1']);

    instance.seek(0.5);
    instance.update(0.1);
    expect(fired).toHaveLength(3);
    instance.replay();
    instance.update(0.4);
    expect(fired.slice(3)).toEqual(['start@0', 'impact@0']);
    instance.destroy();
  });

  test('stay silent while paused or draining', () => {
    const instance = new VisualEffectInstance(ring({ cues: [{ id: 'impact', at: 0.5 }] }));
    const fired: string[] = [];
    instance.onCue.add(id => fired.push(id));

    instance.pause();
    instance.update(1);
    instance.resume();
    instance.update(0.2);
    instance.stop();
    instance.update(1);
    expect(fired).toEqual([]);
    instance.destroy();
  });
});
