import { getAudioContext } from '@codexo/exojs/audio';

import { OnsetEvidenceRing } from '../../../src/audio/dsp/worklets/OnsetEvidenceRing';
import { BeatDetector } from '../../../src/audio/music/BeatDetector';

describe('estimated musical time', () => {
  beforeEach(() => {
    const context = getAudioContext();
    (context as unknown as { audioWorklet: { addModule: ReturnType<typeof vi.fn> } }).audioWorklet.addModule = vi
      .fn()
      .mockResolvedValue(undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:beat-musical-time');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('interpolates phase between messages and invalidates retained quantization on revision, epoch and expiry', async () => {
    const clock = vi.spyOn(getAudioContext(), 'currentTime', 'get').mockReturnValue(10);
    const detector = new BeatDetector();

    try {
      await detector.ready;
      const port = (detector as unknown as { _workletNode: AudioWorkletNode })._workletNode.port;
      const state = {
        type: 'state',
        epoch: 0,
        analysisTime: 10,
        tempo: 120,
        beatPhase: 0,
        nextBeatTime: 10.5,
        predictionValidUntil: 11,
        predictionPulsePeriodSeconds: 0.5,
        lookaheadRevision: 1,
        beatConfidence: 0.7,
        predictionStatus: 'locked',
        lookahead: [
          { audioTime: 10.5, tempo: 120, beatInBar: 2, isDownbeat: false },
          { audioTime: 11, tempo: 120, beatInBar: 3, isDownbeat: false },
        ],
      };
      port.onmessage!.call(port, { data: state } as MessageEvent);
      clock.mockReturnValue(10.125);
      expect(detector.beatPhase).toBeCloseTo(0.25);
      expect(detector.secondsSinceLastBeat).toBeCloseTo(0.125);
      expect(detector.pulse).toBeCloseTo(2 ** (-0.125 / 0.15));
      const prediction = detector.quantize(10.126, 4)!;
      expect(prediction).toMatchObject({ origin: 'estimated', audioTime: 10.25, epoch: 0, revision: 1, confidence: 0.7 });
      expect(detector.isPredictionCurrent(prediction)).toBe(true);
      expect(detector.quantize(10.126, 'bar')).toBeNull();
      expect(detector.quantize(20)).toBeNull();
      port.onmessage!.call(port, { data: { ...state, lookaheadRevision: 2 } } as MessageEvent);
      expect(detector.isPredictionCurrent(prediction)).toBe(false);
      const revised = detector.quantize(10.126)!;
      detector.reset();
      expect(detector.isPredictionCurrent(revised)).toBe(false);
      port.onmessage!.call(port, { data: { ...state, epoch: 1, lookaheadRevision: 1 } } as MessageEvent);
      clock.mockReturnValue(11);
      expect(detector.quantize(11)).toBeNull();
      expect(detector.beatPhase).toBe(0);
    } finally {
      detector.destroy();
    }
  });

  it('does not deliver an onset retained across a source discontinuity or after destruction', async () => {
    const detector = new BeatDetector();
    const receive = vi.fn();
    detector.onOnset.add(receive);
    await detector.ready;
    const port = (detector as unknown as { _workletNode: AudioWorkletNode })._workletNode.port;
    const dispatch = port.onmessage!.bind(port);
    const onset = { type: 'onset', epoch: 0, audioTime: 1, detectedAtAudioTime: 1.01, strength: 4, energy: 2 };
    dispatch({ data: onset } as MessageEvent);
    expect(receive).toHaveBeenCalledWith({ audioTime: 1, detectedAtAudioTime: 1.01, strength: 4, energy: 2 });
    detector.notifyDiscontinuity('sourceChange');
    dispatch({ data: onset } as MessageEvent);
    expect(receive).toHaveBeenCalledTimes(1);
    detector.destroy();
    dispatch({ data: { ...onset, epoch: 1 } } as MessageEvent);
    expect(receive).toHaveBeenCalledTimes(1);
  });

  it('requires repeated local attack evidence before an ACF estimate can replace the phase period', () => {
    const ring = new OnsetEvidenceRing();

    for (const sample of [0, 100, 202]) {
      ring.push(sample, 1, 4);
    }

    expect(ring.supportsPeriod(100)).toBe(false);
    ring.push(301, 1, 4);
    expect(ring.supportsPeriod(100)).toBe(true);
    expect(ring.supportsPeriod(90)).toBe(false);
    ring.push(350, 1, 4);
    expect(ring.supportsPeriod(100)).toBe(false);
    ring.reset();
    expect(ring.supportsPeriod(100)).toBe(false);
  });
});
