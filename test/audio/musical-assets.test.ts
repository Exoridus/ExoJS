import {
  audioInstrumentBankType,
  audioInstrumentType,
  audioTimelineType,
  beatMapType,
  MidiFile,
  musicalSequenceType,
  sfzType,
} from '@codexo/exojs/audio/music';

import { coreAssetTypes } from '#assets/coreAssetTypes';
import { Loader } from '#assets/Loader';
import { getAudioContext } from '#audio/audioContext';
import { AudioSystem } from '#audio/AudioSystem';
import { Sound } from '#audio/Sound';
import { materializeAssetTypes } from '#core/extensions/materialize';

const { buffer, decode } = vi.hoisted(() => {
  const buffer = { duration: 2, sampleRate: 48000, numberOfChannels: 1, length: 96000 } as AudioBuffer;

  return { buffer, decode: vi.fn(async () => buffer) };
});

vi.mock('#audio/audioContext', async importOriginal => ({
  ...(await importOriginal<typeof import('#audio/audioContext')>()),
  decodeAudioData: decode,
}));

const instrument = (sample: string) => ({
  format: 'exojs.instrument',
  version: 1,
  regions: [{ sample, rootNote: 60, envelope: { attack: 0, release: 0.02 } }],
});
const sourceMap = new Map<string, unknown>();
const fetched: string[] = [];
let loader: Loader;

beforeEach(() => {
  sourceMap.clear();
  fetched.length = 0;
  decode.mockClear();
  loader = new Loader({ basePath: '/assets/' });
  materializeAssetTypes(loader, coreAssetTypes);
  (getAudioContext() as AudioContext & { state: AudioContextState }).state = 'running';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: RequestInfo | URL): Promise<Response> => {
      const url = request instanceof Request ? request.url : String(request);
      fetched.push(url);
      const source = sourceMap.get(url);

      if (source === undefined) {
        return new Response('missing', { status: 404 });
      }

      return new Response(
        source instanceof Uint8Array ? new Uint8Array(source) : typeof source === 'string' ? source : JSON.stringify(source),
      );
    }),
  );
});

afterEach(() => {
  loader.destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('independent loaded instruments share one decoded sample and release claims independently', async () => {
  sourceMap.set('/assets/programs/a.instrument.json', instrument('../pcm/piano.wav'));
  sourceMap.set('/assets/programs/b.instrument.json', instrument('../pcm/piano.wav'));
  sourceMap.set('/assets/pcm/piano.wav', new Uint8Array([0, 1, 2, 3]));
  const firstOwner = loader.createScope();
  const secondOwner = loader.createScope();
  const first = await firstOwner.load({ type: audioInstrumentType, source: 'programs/a.instrument.json' });
  const second = await secondOwner.load({ type: audioInstrumentType, source: 'programs/b.instrument.json' });
  const sample = first.regions[0]!.sound;
  expect(second.regions[0]!.sound).toBe(sample);
  expect(decode).toHaveBeenCalledOnce();
  expect(fetched.filter(path => path.endsWith('piano.wav'))).toHaveLength(1);
  firstOwner.destroy();
  expect(sample.audioBuffer).toBe(buffer);
  expect(second.destroyed).toBe(false);
  secondOwner.destroy();
  expect(loader.inspect()).toHaveLength(0);
  expect(sample.audioBuffer).toBeNull();
});

test.each(['instrument', 'bank', 'timeline'] as const)(
  'cancelling a %s owner settles while another owner still waits for the shared sample',
  async kind => {
    sourceMap.set('/assets/program.instrument.json', instrument('sample.wav'));
    const document =
      kind === 'instrument'
        ? instrument('sample.wav')
        : kind === 'bank'
          ? { format: 'exojs.instrument-bank', version: 1, programs: [{ program: 0, source: 'program.instrument.json' }] }
          : {
              format: 'exojs.audio-timeline',
              version: 1,
              sequence: {
                format: 'exojs.musical-sequence',
                version: 1,
                length: 1,
                tempo: [{ beat: 0, bpm: 120 }],
                timeSignatures: [{ beat: 0, numerator: 4, denominator: 4 }],
                tracks: [{ notes: [], triggers: [{ beat: 0 }] }],
              },
              tracks: [{ source: 'sample.wav', type: 'sound' }],
            };
    sourceMap.set('/assets/a.json', document);
    sourceMap.set('/assets/b.json', document);
    const originalFetch = globalThis.fetch;
    let resolveSample!: (response: Response) => void;
    let sampleSignal: AbortSignal | undefined;
    let sampleRequests = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn((request: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = request instanceof Request ? request.url : String(request);

        if (url !== '/assets/sample.wav') {
          return originalFetch(request, init);
        }

        sampleRequests++;
        sampleSignal = init?.signal ?? undefined;

        return new Promise(resolve => {
          resolveSample = resolve;
        });
      }),
    );

    const load = async (owner: ReturnType<Loader['createScope']>, source: string): Promise<unknown> => {
      if (kind === 'bank') {
        return owner.load({ type: audioInstrumentBankType, source });
      }

      if (kind === 'timeline') {
        return owner.load({ type: audioTimelineType, source });
      }

      return owner.load({ type: audioInstrumentType, source });
    };

    const first = loader.createScope();
    const second = loader.createScope();
    let rejected: unknown;
    const cancelled = load(first, 'a.json').catch(error => {
      rejected = error;
    });
    const retained = load(second, 'b.json');
    await vi.waitFor(() => expect(sampleRequests).toBe(1));
    // Both resource documents have been fetched before cancellation, and the
    // shared Sound's fetch deliberately remains unresolved throughout the assertion.
    await vi.waitFor(() => expect(fetched).toContain('/assets/b.json'));
    first.destroy();

    try {
      await vi.waitFor(() => expect(rejected).toMatchObject({ name: 'AbortError' }));
      expect(sampleSignal?.aborted).toBe(false);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      resolveSample(new Response(new Uint8Array([0, 1, 2, 3])));
      await Promise.all([cancelled, retained]);
      second.destroy();
    }

    expect(decode).toHaveBeenCalledOnce();
    expect(loader.inspect()).toHaveLength(0);
  },
);

test('evicting instrument and sample claims keeps a currently sounding native note alive', async () => {
  sourceMap.set('/assets/a.instrument.json', instrument('piano.wav'));
  sourceMap.set('/assets/piano.wav', new Uint8Array([0, 1, 2, 3]));
  const owner = loader.createScope();
  const program = await owner.load({ type: audioInstrumentType, source: 'a.instrument.json' });
  const sample = program.regions[0]!.sound;
  const context = getAudioContext();
  const create = context.createBufferSource.bind(context);
  const nodes: AudioBufferSourceNode[] = [];
  vi.spyOn(context, 'createBufferSource').mockImplementation(() => {
    const node = create();
    nodes.push(node);

    return node;
  });
  const audio = new AudioSystem();

  try {
    const note = audio.play(program, { note: 60 });
    expect(note.ended).toBe(false);
    owner.destroy();
    expect(sample.audioBuffer).toBeNull();
    expect(note.ended).toBe(false);
    expect(nodes[0]!.buffer).toBe(buffer);
    note.stop();
    expect(note.ended).toBe(true);
    expect(loader.inspect()).toHaveLength(0);
  } finally {
    audio.destroy();
  }
});

test('bank aliases and SFZ mappings use the same Loader dependency ownership', async () => {
  sourceMap.set('/assets/bank.instrument-bank.json', {
    format: 'exojs.instrument-bank',
    version: 1,
    programs: [
      { program: 0, source: 'piano.instrument.json' },
      { program: 'lead', source: 'piano.instrument.json' },
      { program: 'drum', source: 'drum.sfz', type: 'sfz' },
    ],
  });
  sourceMap.set('/assets/piano.instrument.json', instrument('sample.wav'));
  sourceMap.set('/assets/drum.sfz', '<region> sample=sample.wav key=60 loop_mode=one_shot');
  sourceMap.set('/assets/sample.wav', new Uint8Array([0, 1, 2, 3]));
  const owner = loader.createScope();
  const sampleOwner = loader.createScope();
  const bank = await owner.load({ type: audioInstrumentBankType, source: 'bank.instrument-bank.json' });
  const sample = await sampleOwner.load({ type: Sound, source: 'sample.wav' });
  expect(bank.get(0)).toBe(bank.get('lead'));
  expect(bank.get('drum')!.regions[0]!.sound).toBe(sample);
  expect(decode).toHaveBeenCalledOnce();
  owner.destroy();
  expect(bank.get(0)).toBeUndefined();
  expect(sample.audioBuffer).toBe(buffer);
  sampleOwner.destroy();
  expect(loader.inspect()).toHaveLength(0);
});

test('invalid declarative fields fail before samples are acquired', async () => {
  sourceMap.set('/assets/bad.instrument.json', { ...instrument('missing.wav'), execute: 'arbitrary script' });
  await expect(loader.load({ type: audioInstrumentType, source: 'bad.instrument.json' })).rejects.toThrow(/unsupported field execute/);
  expect(fetched).toEqual(['/assets/bad.instrument.json']);
  sourceMap.set('/assets/bad-envelope.instrument.json', {
    format: 'exojs.instrument',
    version: 1,
    regions: [{ sample: 'missing.wav', envelope: { attack: -1 } }],
  });
  await expect(loader.load({ type: audioInstrumentType, source: 'bad-envelope.instrument.json' })).rejects.toThrow(/Envelope/);
  expect(fetched.every(path => !path.endsWith('.wav'))).toBe(true);
});

test('native MIDI and beat-map assets load as reusable data without opening playback', async () => {
  sourceMap.set(
    '/assets/empty.mid',
    Uint8Array.from([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 77, 84, 114, 107, 0, 0, 0, 4, 0, 255, 47, 0]),
  );
  sourceMap.set('/assets/music.beat-map.json', {
    format: 'exojs.beat-map',
    version: 1,
    origin: 'authored',
    source: { id: 'fixture:pcm-v1', sampleRate: 48000, frames: 48000, channels: 1 },
    onsets: [],
    beats: [
      { time: 0, score: 1, origin: 'authored' },
      { time: 0.5, score: 1, origin: 'authored' },
    ],
    tempoSegments: [{ time: 0, bpm: 120, score: 1, alternatives: [] }],
    meterSegments: [],
  });
  const midi = await loader.load({ type: MidiFile, source: 'empty.mid' });
  const map = await loader.load({ type: beatMapType, source: 'music.beat-map.json' });
  expect(midi.sequence.length).toBe(0);
  expect(map.nextBeatAt(0.1)?.time).toBe(0.5);
  expect(decode).not.toHaveBeenCalled();
  expect(sfzType.id).toBe('sfz');
});

test('timeline dependencies resolve once and preserve an immutable score with direct sample bindings', async () => {
  const score = {
    format: 'exojs.musical-sequence',
    version: 1,
    length: 4,
    tempo: [{ beat: 0, bpm: 120 }],
    timeSignatures: [{ beat: 0, numerator: 4, denominator: 4 }],
    tracks: [{ id: 'drums', name: 'Drums', notes: [], triggers: [{ beat: 0 }, { beat: 2 }] }],
  };
  sourceMap.set('/assets/scores/drums.sequence.json', score);
  sourceMap.set('/assets/scenes/arrangement.audio-timeline.json', {
    format: 'exojs.audio-timeline',
    version: 1,
    sequence: '../scores/drums.sequence.json',
    tracks: [{ source: '../pcm/kick.wav', type: 'sound', volume: 0.6 }],
    loop: true,
    seed: 51,
  });
  sourceMap.set('/assets/pcm/kick.wav', new Uint8Array([0, 1, 2, 3]));
  const owner = loader.createScope();
  const timeline = await owner.load({ type: audioTimelineType, source: 'scenes/arrangement.audio-timeline.json' });
  expect(timeline.tracks[0]!.source).toBeInstanceOf(Sound);
  expect(timeline.tracks[0]!.volume).toBe(0.6);
  expect(timeline.toSequence().tracks[0]!.triggers).toEqual([{ beat: 0 }, { beat: 2 }]);
  expect(timeline.seed).toBe(51);
  expect(fetched).toEqual(['/assets/scenes/arrangement.audio-timeline.json', '/assets/scores/drums.sequence.json', '/assets/pcm/kick.wav']);
  owner.destroy();
  expect(loader.inspect()).toHaveLength(0);
  timeline.destroy();
});

test('score and timeline validation reject invalid identities and mismatched resource counts before sample loads', async () => {
  const score = {
    format: 'exojs.musical-sequence',
    version: 1,
    length: 4,
    tempo: [{ beat: 0, bpm: 120 }],
    timeSignatures: [{ beat: 0, numerator: 4, denominator: 4 }],
    tracks: [
      { id: 'same', notes: [] },
      { id: 'same', notes: [] },
    ],
  };
  sourceMap.set('/assets/bad.sequence.json', score);
  await expect(loader.load({ type: musicalSequenceType, source: 'bad.sequence.json' })).rejects.toThrow(/duplicate track/);
  sourceMap.set('/assets/bad.audio-timeline.json', {
    format: 'exojs.audio-timeline',
    version: 1,
    sequence: { ...score, tracks: [{ notes: [] }] },
    tracks: [],
  });
  await expect(loader.load({ type: audioTimelineType, source: 'bad.audio-timeline.json' })).rejects.toThrow(/exactly one resource/);
  expect(decode).not.toHaveBeenCalled();
});
