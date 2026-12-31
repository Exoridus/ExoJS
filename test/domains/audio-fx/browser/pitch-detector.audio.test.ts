import { getAudioContext } from '@codexo/exojs/audio';
import { userEvent } from 'vitest/browser';

import { PitchDetector } from '../../../../src/audio/dsp/PitchDetector';

describe('native pitch capture and worker', () => {
  it('estimates an unmonitored oscillator, switches sources and disposes with the shared graph still running', async () => {
    const context = getAudioContext();
    const button = document.createElement('button');
    document.body.append(button);
    const low = context.createOscillator();
    const high = context.createOscillator();
    low.frequency.value = 220;
    high.frequency.value = 330;
    const detector = new PitchDetector({ source: low });
    low.start();
    high.start();

    try {
      await userEvent.click(button);
      await context.resume();
      await detector.ready;
      await expect.poll(() => detector.latest?.frequencyHz, { timeout: 5000 }).toBeCloseTo(220, 0);
      const first = detector.latest!;
      expect(first.endAudioTime - first.audioTime).toBeCloseTo(0.023, 3);
      detector.source = high;
      expect(detector.latest).toBeNull();
      await expect.poll(() => detector.latest?.frequencyHz, { timeout: 5000 }).toBeCloseTo(330, 0);
      expect(detector.latest!.epoch).toBeGreaterThan(first.epoch);
      expect(detector.latest!.centerFrame).toBeGreaterThan(first.centerFrame);
      detector.reset();
      expect(detector.latest).toBeNull();
    } finally {
      detector.destroy();
      low.disconnect();
      high.disconnect();
      low.stop();
      high.stop();
      button.remove();
    }

    expect(context.state).toBe('running');
  });
});
