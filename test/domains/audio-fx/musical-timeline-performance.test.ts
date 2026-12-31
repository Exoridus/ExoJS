import type { AudioInstrument, AudioSystem } from '@codexo/exojs/audio';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MusicalSequence } from '../../../src/audio/music/MusicalSequence';
import { MusicalSequencePlayer } from '../../../src/audio/music/MusicalSequencePlayer';
import { TempoMap } from '../../../src/audio/music/TempoMap';

const clock = vi.hoisted(() => ({ currentTime: 0, state: 'running' }));
vi.mock('@codexo/exojs/audio', () => ({ getAudioContext: () => clock }));

afterEach(() => vi.unstubAllGlobals());

const summarize = (samples: readonly number[]) => {
  const sorted = [...samples].sort((a, b) => a - b);

  return {
    medianMs: sorted[Math.floor(sorted.length / 2)],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    maxMs: sorted.at(-1),
    samplesMs: samples,
  };
};

/** Submission-only benchmark. Native AudioNode/voice allocation is measured by the separate instrument browser suite. */
describe('bounded musical scheduler performance', () => {
  it.each([1, 5, 16])('records preparation, refill, future edits and adaptive changes for %s tracks', tracks => {
    let pending: (() => void) | undefined;
    vi.stubGlobal('setTimeout', (callback: () => void) => {
      pending = callback;

      return 1;
    });
    vi.stubGlobal('clearTimeout', () => (pending = undefined));
    clock.currentTime = 0;
    let submitted = 0;
    let nativeGainPoints = 0;
    const audio = {
      locked: false,
      play: () => {
        submitted++;
        let stopped = false;
        let release = Infinity;

        return {
          get ended() {
            return stopped || clock.currentTime >= release;
          },
          noteOff: (at: number) => (release = at),
          pause: () => {},
          resume: () => {},
          stop: () => (stopped = true),
          volume: 1,
        };
      },
    } as unknown as AudioSystem;
    const instrument = {} as AudioInstrument;
    const bindings = Array.from({ length: tracks }, () => ({ instrument }));
    const tempo = new TempoMap([
      { beat: 0, bpm: 120 },
      { beat: 16, bpm: 96 },
    ]);
    const score = (lastNote: number) =>
      new MusicalSequence({
        tempo,
        length: 32,
        tracks: Array.from({ length: tracks }, (_, track) => ({
          id: `track-${track}`,
          notes: Array.from({ length: 256 }, (_, index) => ({
            beat: index / 8,
            duration: Math.min(0.25, 32 - index / 8),
            note: index === 255 ? lastNote : 48 + (index % 24),
          })),
        })),
      });
    const original = score(60);
    const alternate = score(64);
    const preparation: number[] = [];

    for (let index = 0; index < 60; index++) {
      const began = performance.now();
      const prepared = new MusicalSequencePlayer(audio, original, bindings);
      const elapsed = performance.now() - began;
      prepared.destroy();

      if (index >= 10) {
        preparation.push(elapsed);
      }
    }

    const player = new MusicalSequencePlayer(audio, original, bindings, {
      loop: { start: 0, end: 32 },
      _applyMix: (_track, points) => (nativeGainPoints += points.length),
    });
    const refills: number[] = [];
    const edits: number[] = [];
    const transitions: number[] = [];
    let maximumActiveNotes = 0;

    try {
      player.play();

      for (let index = 0; index < 250; index++) {
        clock.currentTime += 0.025;
        const refill = pending;
        expect(refill).toBeTypeOf('function');
        const began = performance.now();
        refill!();
        const elapsed = performance.now() - began;
        maximumActiveNotes = Math.max(maximumActiveNotes, player.activeVoiceCount);

        if (index >= 50) {
          refills.push(elapsed);
        }
      }

      for (let index = 0; index < 60; index++) {
        clock.currentTime += 0.025;
        const began = performance.now();
        player.update(index % 2 ? original : alternate, bindings);
        const elapsed = performance.now() - began;

        if (index >= 10) {
          edits.push(elapsed);
        }
      }

      for (let index = 0; index < 110; index++) {
        clock.currentTime += 0.025;
        pending!();
        const began = performance.now();
        player.setTrackVolume(index % tracks, index % 2 ? 0.25 : 1, { division: 0.25, fadeBeats: 0.25 });
        const elapsed = performance.now() - began;

        if (index >= 10) {
          transitions.push(elapsed);
        }
      }

      expect(submitted).toBeGreaterThan(tracks * 100);
      expect(maximumActiveNotes).toBeLessThanOrEqual(tracks * 5);
      console.info(
        `timeline-benchmark ${JSON.stringify({ workload: { tracks, authoredEvents: tracks * 256, eventsPerTrack: 256, lookAheadSeconds: 0.1, refillStepSeconds: 0.025, nativeAudioNodes: 0, instrumentLayers: 0, voiceAdapter: 'inert deadline-aware handles; no DSP or Web Audio creation', warmupIterations: { preparation: 10, refill: 50, update: 10, transition: 10 } }, submittedAttacks: submitted, maximumActiveNotes, gainAutomationPoints: nativeGainPoints, preparation: summarize(preparation), refill: summarize(refills), futureUpdate: summarize(edits), adaptiveTransition: summarize(transitions) })}`,
      );
    } finally {
      player.destroy();
    }

    expect(pending).toBeUndefined();
  });
});
