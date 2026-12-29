/** @jsxImportSource @codexo/exojs */
import { combineObservables, Observable } from '@codexo/exojs';
import { Label, Panel, ProgressBar, Stack } from '@codexo/exojs/ui';

import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

describe('combined observable JSX bindings', () => {
  test('keeps a native HUD current and releases only its own subscriptions on destruction', () => {
    const health = new Observable(80);
    const maximum = new Observable(100);
    const ammo = new Observable(3);
    const cooldown = new Observable(0);
    const ratio = combineObservables([health, maximum], (current, total) => (total > 0 ? current / total : 0));
    const readiness = combineObservables([ammo, cooldown], (remaining, seconds) => remaining > 0 && seconds <= 0);
    const seen: number[] = [];
    const keepHealth = health.subscribe(value => seen.push(value));
    const bars: ProgressBar[] = [];
    const labels: Label[] = [];
    const panels: Panel[] = [];
    const hud = (
      <Stack spacing={8}>
        <ProgressBar value={ratio} ref={bar => bars.push(bar)} />
        <Label
          text={combineObservables([health, maximum], (current, total) => `${current} / ${total}`)}
          ref={label => labels.push(label)}
        />
        <Panel visible={readiness} ref={panel => panels.push(panel)} />
      </Stack>
    );

    expect(bars[0]!.value).toBe(0.8);
    expect(labels[0]!.text).toBe('80 / 100');
    expect(panels[0]!.visible).toBe(true);
    Observable.batch(() => {
      health.value = 60;
      maximum.value = 120;
      cooldown.value = 2;
    });
    expect(bars[0]!.value).toBe(0.5);
    expect(labels[0]!.text).toBe('60 / 120');
    expect(panels[0]!.visible).toBe(false);

    hud.destroy();
    expect([health.subscriberCount, maximum.subscriberCount, ammo.subscriberCount, cooldown.subscriberCount]).toEqual([1, 0, 0, 0]);
    health.value = 30;
    expect(seen).toEqual([60, 30]);
    keepHealth();
    expect(health.subscriberCount).toBe(0);
  });
});
