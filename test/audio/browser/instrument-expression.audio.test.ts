import { Envelope } from '#audio/Envelope';
import { seconds } from '#core/units';

import {
  constantSample,
  finishInstrumentRendering,
  flatLayer,
  instrumentVoice,
  recordInstrumentEvidence,
  suspendInstrumentAt,
} from './_instrumentFixture';

test.each([44100, 48000, 96000])('renders exact onset and a retimed release at %i Hz', async sampleRate => {
  const context = new OfflineAudioContext(1, 20000, sampleRate);
  const onset = 1001;
  const release = 16001;
  const releaseFrames = 321;
  const buffer = constantSample(context);
  const envelope = new Envelope({ attack: seconds(0), decay: seconds(0), sustainLevel: 1, release: seconds(releaseFrames / sampleRate) });
  const voice = instrumentVoice(context, [{ ...flatLayer(buffer), envelope }], onset / sampleRate);
  voice.begin();
  voice.noteOff(10001 / sampleRate);
  voice.noteOff(release / sampleRate);

  try {
    const result = await context.startRendering();
    const pcm = result.getChannelData(0);
    const actualOnset = pcm.findIndex(value => value !== 0);
    const actualEnd = pcm.findIndex((value, frame) => frame > release && value === 0);
    let envelopeError = 0;

    for (let frame = onset; frame < release + releaseFrames; frame++) {
      const expected = frame < release ? 0.25 : 0.25 * Math.exp((-3 * (frame - release)) / releaseFrames);
      envelopeError = Math.max(envelopeError, Math.abs(pcm[frame]! - expected));
    }

    await recordInstrumentEvidence(
      `instrument-gate-${sampleRate}`,
      { sampleRate, onset, actualOnset, release, actualEnd, envelopeError },
      result,
    );
    expect(actualOnset).toBe(onset);
    expect(actualEnd).toBe(release + releaseFrames);
    expect(envelopeError).toBeLessThan(2e-6);
    expect(pcm.subarray(actualEnd).every(value => value === 0)).toBe(true);
  } finally {
    voice.stop();
  }
});

test.each([44100, 48000, 96000])('matches independently scheduled native pitch, expression and stereo pan at %i Hz', async sampleRate => {
  const context = new OfflineAudioContext(4, Math.ceil(sampleRate * 0.4), sampleRate);
  const buffer = context.createBuffer(1, sampleRate, sampleRate);

  for (let frame = 0; frame < buffer.length; frame++) {
    buffer.getChannelData(0)[frame] = 0.3 * Math.sin((2 * Math.PI * 220 * frame) / sampleRate);
  }

  const merger = context.createChannelMerger(4);
  merger.connect(context.destination);
  const output = context.createGain();
  const actualChannels = context.createChannelSplitter(2);
  output.connect(actualChannels);
  actualChannels.connect(merger, 0, 0);
  actualChannels.connect(merger, 1, 1);
  const start = 1001 / sampleRate;
  const voice = instrumentVoice(context, [flatLayer(buffer)], start, output);
  voice.begin();
  voice.setExpression({ pitchBend: 12, expression: 0.5, pan: -1 }, 0.1, 0.05);
  voice.setExpression({ pitchBend: -12, expression: 0.8, pan: 1 }, 0.23, 0);
  voice.noteOff(0.35);

  const reference = context.createBufferSource();
  const gain = context.createGain();
  const pan = context.createStereoPanner();
  const referenceChannels = context.createChannelSplitter(2);
  reference.buffer = buffer;
  reference.connect(gain);
  gain.connect(pan);
  pan.connect(referenceChannels);
  referenceChannels.connect(merger, 0, 2);
  referenceChannels.connect(merger, 1, 3);
  reference.playbackRate.setValueAtTime(1, start);
  reference.playbackRate.setValueAtTime(1, 0.1);
  reference.playbackRate.linearRampToValueAtTime(2, 0.15);
  reference.playbackRate.setValueAtTime(0.5, 0.23);
  gain.gain.setValueAtTime(1, start);
  gain.gain.setValueAtTime(1, 0.1);
  gain.gain.linearRampToValueAtTime(0.5, 0.15);
  gain.gain.setValueAtTime(0.8, 0.23);
  pan.pan.setValueAtTime(0, start);
  pan.pan.setValueAtTime(0, 0.1);
  pan.pan.linearRampToValueAtTime(-1, 0.15);
  pan.pan.setValueAtTime(1, 0.23);
  reference.start(start);
  reference.stop(0.35);

  try {
    const result = await context.startRendering();
    let maximumError = 0;

    for (let channel = 0; channel < 2; channel++) {
      const actual = result.getChannelData(channel);
      const expected = result.getChannelData(channel + 2);

      for (let frame = 0; frame < actual.length; frame++) {
        maximumError = Math.max(maximumError, Math.abs(actual[frame]! - expected[frame]!));
      }
    }

    await recordInstrumentEvidence(
      `instrument-expression-${sampleRate}`,
      { sampleRate, maximumError, channelOrder: ['actual L', 'actual R', 'reference L', 'reference R'] },
      result,
    );
    expect(maximumError).toBeLessThan(2e-6);
  } finally {
    voice.stop();
    reference.disconnect();
    merger.disconnect();
  }
});

test('pausing before onset keeps the rescheduled attack silent until its ramp', async () => {
  const context = new OfflineAudioContext(1, 24000, 48000);
  const envelope = new Envelope({ attack: seconds(0.01), sustainLevel: 1 });
  const voice = instrumentVoice(context, [{ ...flatLayer(constantSample(context)), envelope }], 0.334);
  voice.begin();
  const halt = suspendInstrumentAt(context, 20);
  const resume = suspendInstrumentAt(context, 70);
  const rendered = context.startRendering();

  try {
    await halt;
    voice.pause();
    await context.resume();
    await resume;
    voice.resume();
    await context.resume();
    const pcm = (await rendered).getChannelData(0);
    const onset = 16032 + (70 - 20) * 128;
    expect(pcm.subarray(0, onset + 1).every(sample => sample === 0)).toBe(true);
    expect(pcm[onset + 240]).toBeCloseTo(0.125, 3);
  } finally {
    voice.stop();
    await finishInstrumentRendering(context, rendered, [halt, resume]);
  }
});

test.each([44100, 48000, 96000])('resumes retained PCM inside a pitch ramp without losing source phase at %i Hz', async sampleRate => {
  const context = new OfflineAudioContext(2, 128 * 140, sampleRate);
  const buffer = context.createBuffer(1, sampleRate * 2, sampleRate);

  for (let frame = 0; frame < buffer.length; frame++) {
    buffer.getChannelData(0)[frame] = 0.125 + frame / sampleRate / 16;
  }

  const output = context.createGain();
  const merger = context.createChannelMerger(2);
  output.connect(merger, 0, 0);
  merger.connect(context.destination);
  const start = (3 * 128 + 17) / sampleRate;
  const bend = (8 * 128 + 11) / sampleRate;
  const transition = (80 * 128) / sampleRate;
  const voice = instrumentVoice(context, [flatLayer(buffer)], start, output);
  voice.begin();
  voice.setExpression({ pitchBend: 12 }, bend, transition);
  const reference = context.createBufferSource();
  reference.buffer = buffer;
  reference.connect(merger, 0, 1);
  reference.playbackRate.setValueAtTime(1, start);
  reference.playbackRate.setValueAtTime(1, bend);
  reference.playbackRate.linearRampToValueAtTime(2, bend + transition);
  reference.start(start);
  const halt = suspendInstrumentAt(context, 40);
  const resume = suspendInstrumentAt(context, 60);
  const rendered = context.startRendering();

  try {
    await halt;
    const pauseFrame = Math.round(context.currentTime * sampleRate);
    voice.pause();
    await context.resume();
    await resume;
    const resumeFrame = Math.round(context.currentTime * sampleRate);
    voice.resume();
    await context.resume();
    const result = await rendered;
    const actual = result.getChannelData(0);
    const expected = result.getChannelData(1);
    let maximumPositionErrorFrames = 0;
    let beforePauseErrorFrames = 0;

    for (let frame = 0; frame < pauseFrame; frame++) {
      beforePauseErrorFrames = Math.max(beforePauseErrorFrames, Math.abs(actual[frame]! - expected[frame]!) * 16 * sampleRate);
    }

    for (let frame = resumeFrame; frame < actual.length; frame++) {
      maximumPositionErrorFrames = Math.max(
        maximumPositionErrorFrames,
        Math.abs(actual[frame]! - expected[frame - (resumeFrame - pauseFrame)]!) * 16 * sampleRate,
      );
    }

    await recordInstrumentEvidence(
      `instrument-pause-${sampleRate}`,
      { sampleRate, pauseFrame, resumeFrame, beforePauseErrorFrames, maximumPositionErrorFrames },
      result,
    );
    expect(pauseFrame).toBe(40 * 128);
    expect(resumeFrame).toBe(60 * 128);
    expect(actual.subarray(pauseFrame, resumeFrame).every(value => value === 0)).toBe(true);
    expect(beforePauseErrorFrames).toBeLessThan(2);
    expect(maximumPositionErrorFrames).toBeLessThan(2);
  } finally {
    voice.stop();
    reference.disconnect();
    await finishInstrumentRendering(context, rendered, [halt, resume]);
  }
});

test('release samples follow retimed note-off while attack layers release independently', async () => {
  const sampleRate = 48000;
  const context = new OfflineAudioContext(1, sampleRate / 2, sampleRate);
  const attack = constantSample(context, 0.25);
  const release = constantSample(context, 0.125, 0.05);
  const voice = instrumentVoice(context, [flatLayer(attack), { ...flatLayer(release), trigger: 'release', oneShot: true }], 0.05);
  voice.begin();
  voice.noteOff(0.15);
  voice.noteOff(0.25);

  try {
    const result = await context.startRendering();
    const pcm = result.getChannelData(0);
    expect(pcm[7200]).toBe(0.25);
    expect(pcm[11999]).toBe(0.25);
    expect(pcm[12000]).toBe(0.125);
    expect(pcm[14399]).toBe(0.125);
    expect(pcm.subarray(14400).every(value => value === 0)).toBe(true);
    await recordInstrumentEvidence('instrument-release-sample', { sampleRate, releaseOnsetFrame: 12000, releaseEndFrame: 14400 }, result);
  } finally {
    voice.stop();
  }
});

test('a future choke fades only its selected layer over five milliseconds', async () => {
  const sampleRate = 48000;
  const context = new OfflineAudioContext(1, sampleRate / 2, sampleRate);
  const sample = constantSample(context);
  const voice = instrumentVoice(context, [{ ...flatLayer(sample), offBy: 7 }, flatLayer(sample)]);
  voice.begin();
  voice.choke([7], 0.1);
  voice.noteOff(0.25);

  try {
    const result = await context.startRendering();
    const pcm = result.getChannelData(0);
    expect(pcm[4799]).toBe(0.5);
    expect(pcm[4920]).toBeCloseTo(0.375, 5);
    expect(pcm[5040]).toBe(0.25);
    expect(pcm[11000]).toBe(0.25);
    expect(pcm.subarray(12000).every(value => value === 0)).toBe(true);
    await recordInstrumentEvidence('instrument-choke', { sampleRate, chokeFrame: 4800, chokeEndFrame: 5040 }, result);
  } finally {
    voice.stop();
  }
});

test('orders choke attacks by audio time even when voices are submitted in reverse order', async () => {
  const sampleRate = 48000;
  const context = new OfflineAudioContext(1, sampleRate / 2, sampleRate);
  const sample = constantSample(context);
  const layer = { ...flatLayer(sample), group: 7, offBy: 7, oneShot: true };
  const later = instrumentVoice(context, [layer], 0.2);
  const earlier = instrumentVoice(context, [layer], 0.1);
  later.begin();
  earlier.begin();
  later._syncChoke(earlier);
  earlier._syncChoke(later);

  try {
    const result = await context.startRendering();
    const pcm = result.getChannelData(0);
    let maximumError = 0;

    for (let frame = 0; frame < pcm.length; frame++) {
      let expected = 0;

      if (frame >= 4800 && frame < 9600) {
        expected = 0.25;
      } else if (frame >= 9600 && frame < 9840) {
        expected = 0.25 + 0.25 * ((9840 - frame) / 240);
      } else if (frame >= 9840) {
        expected = 0.25;
      }

      maximumError = Math.max(maximumError, Math.abs(pcm[frame]! - expected));
    }

    await recordInstrumentEvidence('instrument-choke-order', { sampleRate, maximumError }, result);
    expect(maximumError).toBeLessThan(2e-6);
  } finally {
    later.stop();
    earlier.stop();
  }
});

test('cancelling an owned future choke preserves sounding source phase and expression', async () => {
  const sampleRate = 48000;
  const context = new OfflineAudioContext(2, sampleRate / 2, sampleRate);
  const sample = context.createBuffer(1, sampleRate * 2, sampleRate);

  for (let frame = 0; frame < sample.length; frame++) {
    sample.getChannelData(0)[frame] = 0.125 + frame / sampleRate / 16;
  }

  const merger = context.createChannelMerger(2);
  const output = context.createGain();
  output.connect(merger, 0, 0);
  merger.connect(context.destination);
  const voice = instrumentVoice(context, [{ ...flatLayer(sample), offBy: 7 }], 0, output);
  voice.begin();
  voice.setExpression({ pitchBend: 12 }, 0.05, 0.1);
  const choker = instrumentVoice(context, [{ ...flatLayer(constantSample(context, 0)), group: 7 }], 0.2);
  choker.begin();
  voice._syncChoke(choker);
  const reference = context.createBufferSource();
  reference.buffer = sample;
  reference.connect(merger, 0, 1);
  reference.playbackRate.setValueAtTime(1, 0);
  reference.playbackRate.setValueAtTime(1, 0.05);
  reference.playbackRate.linearRampToValueAtTime(2, 0.15);
  reference.start(0);
  const cancel = suspendInstrumentAt(context, 30);
  const rendered = context.startRendering();

  try {
    await cancel;
    choker.stop();
    voice._syncChoke(choker);
    await context.resume();
    const result = await rendered;
    const actual = result.getChannelData(0);
    const expected = result.getChannelData(1);
    let maximumPositionErrorFrames = 0;

    for (let frame = 0; frame < actual.length; frame++) {
      maximumPositionErrorFrames = Math.max(maximumPositionErrorFrames, Math.abs(actual[frame]! - expected[frame]!) * 16 * sampleRate);
    }

    await recordInstrumentEvidence('instrument-choke-cancel', { sampleRate, maximumPositionErrorFrames }, result);
    expect(maximumPositionErrorFrames).toBeLessThan(2);
  } finally {
    voice.stop();
    choker.stop();
    reference.disconnect();
    await finishInstrumentRendering(context, rendered, [cancel]);
  }
});

test.each([false, true])('a normal choke retains its exponential release across pause (hold fallback: %s)', async fallback => {
  const sampleRate = 48000;
  const context = new OfflineAudioContext(1, sampleRate / 2, sampleRate);
  const createGain = context.createGain.bind(context);
  const gains = vi.spyOn(context, 'createGain').mockImplementation(() => {
    const node = createGain();

    if (fallback) {
      Object.defineProperty(node.gain, 'cancelAndHoldAtTime', { value: undefined });
    }

    return node;
  });
  const buffer = constantSample(context);
  const envelope = new Envelope({ attack: seconds(0.02), decay: seconds(0.03), sustainLevel: 0.6, release: seconds(0.04) });
  const voice = instrumentVoice(context, [{ ...flatLayer(buffer), envelope, offBy: 7, offMode: 'normal' }]);
  gains.mockRestore();
  voice.begin();
  voice.choke([7], 0.15);
  voice.noteOff(0.4);
  const halt = suspendInstrumentAt(context, 64);
  const resume = suspendInstrumentAt(context, 96);
  const rendered = context.startRendering();

  try {
    await halt;
    const pauseAt = context.currentTime;
    voice.pause();
    await context.resume();
    await resume;
    const resumedAt = context.currentTime;
    voice.resume();
    await context.resume();
    const result = await rendered;
    const pcm = result.getChannelData(0);
    let maximumError = 0;

    for (let frame = 0; frame < pcm.length; frame++) {
      const time = frame / sampleRate;
      const elapsedFrame = time < resumedAt ? frame : frame - 32 * 128;
      const elapsed = elapsedFrame / sampleRate;
      let expected = 0;

      if (time < pauseAt || time >= resumedAt) {
        if (elapsedFrame < 960) {
          expected = 0.25 * (elapsed / 0.02);
        } else if (elapsedFrame < 2400) {
          expected = 0.25 * (1 - 0.4 * ((elapsed - 0.02) / 0.03));
        } else if (elapsedFrame < 7200) {
          expected = 0.15;
        } else if (elapsedFrame < 9120) {
          expected = 0.15 * Math.exp((-3 * (elapsed - 0.15)) / 0.04);
        }
      }

      maximumError = Math.max(maximumError, Math.abs(pcm[frame]! - expected));
    }

    await recordInstrumentEvidence(
      `instrument-choke-normal-${fallback ? 'fallback' : 'native'}`,
      { sampleRate, pauseAt, resumedAt, maximumError },
      result,
    );
    expect(maximumError).toBeLessThan(2e-6);
  } finally {
    voice.stop();
    await finishInstrumentRendering(context, rendered, [halt, resume]);
  }
});
