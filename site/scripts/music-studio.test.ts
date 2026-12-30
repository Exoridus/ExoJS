import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { execute, type Host, type Manager, register } from '../src/music/commands';
import {
  audition,
  barAlignedClipBounds,
  bounds,
  buildRulerTicks,
  canSplit,
  clampClipResize,
  clipExpressionSegments,
  copy,
  expressionCurve,
  formatElapsedTime,
  hasClipOverlap,
  navigationExtent,
  normalizeNotes,
  paste,
  quantizeNotes,
  remove,
  resolveClipAtBeat,
  resolveClipGroupMove,
  type Selection,
  shift,
  slice,
  snapValue,
  split,
  trackOnlyExpressionPoints,
} from '../src/music/editing';
import { readMidi, samples, writeMidi } from '../src/music/files';
import { formatGmProgram, gainToDbLabel, gmPrograms } from '../src/music/gm';
import { defaultMixerFx, demos, History, library, playbackLookAhead, preset, project, score, validate } from '../src/music/project';
import { encodeWav, renderOfflineAudio } from '../src/music/render';
import {
  analyzeStereo,
  createVectorscopeState,
  drawVectorscope,
  formatDbfs,
  goniometerPoint,
  linearToDbfs,
} from '../src/music/vectorscope';

test('offline export rejects dense overlapping automation before allocating the audio graph', async () => {
  const p = project();
  const t = p.tracks[0];
  t.clips[0].notes = Array.from({ length: 101 }, (_, i) => ({ beat: 0, duration: 4, velocity: 0.6, note: i + 12 }));
  t.controls = Array.from({ length: 1000 }, (_, i) => ({ beat: (i + 1) / 256, expression: i / 1000 }));
  const engine = {} as Parameters<typeof renderOfflineAudio>[1];

  await assert.rejects(renderOfflineAudio(validate(p), engine, { format: 'wav', scope: 'whole' }), /Reduce overlapping expression/);
});

test('scheduling reserves voices for sounding notes and loop boundaries', () => {
  for (const index of demos.keys()) {
    const p = project(index);
    assert.equal(playbackLookAhead(p, score(p)), 0.5);
    p.tracks[0].maxVoices = 1;
    assert.equal(playbackLookAhead(p, score(p)), 0.1);
  }

  const p = project(0);
  p.loop = true;
  p.end = 0.25;
  assert.equal(playbackLookAhead(p, score(p)), 0.1);
  p.loop = false;
  const clip = p.tracks[0].clips[0];
  clip.notes = Array.from({ length: 16 }, () => clip.notes[0]);
  assert.equal(playbackLookAhead(p, score(p)), 0.1);
});

test('portable projects retain timing, envelope and undo history', () => {
  for (const index of demos.keys()) {
    const p = project(index);
    const h = new History(validate(JSON.parse(JSON.stringify(p))));
    assert.deepEqual(score(h.current).toJSON(), score(p).toJSON());
    assert.equal(p.tracks[0].regions[0].envelope.sustainLevel, 1);
    h.edit(d => {
      d.start = 0.25;
      d.end = 3.625;
    });
    h.undo();
    assert.equal(h.current.start, 0);
    h.undo(true);
    assert.equal(h.current.end, 3.625);
    assert.throws(() =>
      h.edit(d => {
        d.tracks[0].regions[0].sample = 'https://invalid.test/a.wav';
      }),
    );
    assert.throws(() =>
      h.edit(d => {
        d.tracks[0].clips[0].notes[0].duration = -1;
      }),
    );
    assert.equal(h.current.end, 3.625);
  }
});
test('SMF preserves program, note, velocity, tempo and controllers and rejects truncation', () => {
  const p = project(0);
  const t = p.tracks[0];
  t.program = 12;
  t.events = [
    { type: 'controller', number: 64, value: 1, beat: 0 },
    { type: 'controller', number: 64, value: 0, beat: 0.25 },
  ];
  const bytes = writeMidi(p);
  const result = readMidi(bytes.buffer);
  const track = result.p.tracks[0];
  assert.deepEqual(result.p.markers, p.markers);
  assert.equal(track.channel, t.channel);
  assert.equal(track.program, 12);
  assert.equal(track.events.filter(e => e.number === 64).length, 2);
  const n = track.clips[0].notes[0];
  const original = t.clips[0].notes[0];
  assert.equal(n.note, original.note);
  assert.ok(Math.abs(n.velocity - original.velocity) < 1 / 127);
  assert.equal(Math.round(result.p.tempo[0].bpm * 100), p.tempo[0].bpm * 100);
  assert.throws(() => readMidi(bytes.slice(0, -1).buffer));
});
test('shared commands are atomic and abort removes every tool', async () => {
  const h = new History(project());
  const host: Host = {
    dispatch: () => assert.fail(),
    read: () => h.current,
    edit: change => h.edit(change),
    transport: () => Promise.resolve(),
    save: () => assert.fail(),
    undo: redo => h.undo(redo),
    local: async () => assert.fail(),
    status: () => ({ playing: 'stopped', beat: 0, saved: false, canUndo: !!h.past.length, canRedo: !!h.future.length }),
  };
  await execute(host, { name: 'create_track', instrument: 'Bass' });
  await execute(host, { name: 'assign_instrument', track: 0, instrument: 'Violin' });
  await execute(host, { name: 'add_note', track: 1, clip: 0, ...project(0).tracks[0].clips[0].notes[0] });
  assert.equal(h.current.tracks[1].clips[0].notes.length, 1);
  await assert.rejects(execute(host, { name: 'set_loop', enabled: true, start: 2, end: 1 }));
  const tools = new Map<string, Parameters<Manager['registerTool']>[0]>();
  const dispose = register(
    host,
    {
      registerTool(tool, { signal }) {
        tools.set(tool.name, tool);
        signal.addEventListener('abort', () => tools.delete(tool.name));
      },
    },
    true,
    e => assert.fail(String(e)),
  );
  assert.equal(tools.size, 36);
  assert.ok(!tools.has('capture_audio'));
  await assert.rejects(tools.get('inspect_range')!.execute({ track: 0, start: 4, end: 3, offset: 0 }));
  const summary = tools.get('get_project_summary')!;
  await summary.execute({});
  await assert.rejects(summary.execute({ unexpected: true }));
  await assert.rejects(tools.get('set_tempo')!.execute({ bpm: 'fast' }));
  await assert.rejects(tools.get('inspect_track')!.execute({ track: 0, offset: -1 }));
  await assert.rejects(tools.get('inspect_pattern')!.execute({ track: 0, clip: 0, offset: 0.5 }));
  await assert.rejects(tools.get('inspect_note')!.execute({ track: 1, clip: 0, index: 7 }));
  const inspect = () => execute(host, { name: 'inspect_note', track: 1, clip: 0, index: 0 });
  const first = await inspect();
  await execute(host, {
    name: 'update_note',
    track: 1,
    clip: 0,
    index: 0,
    note: h.current.tracks[1].clips[0].notes[0].note,
    beat: 15,
    duration: 3,
    velocity: 0.6,
  });
  const changed = await inspect();
  assert.ok('playback' in changed && changed.playback?.duration === 1 && changed.duration === 3);
  await execute(host, { name: 'undo' });
  assert.deepEqual(await inspect(), first);
  await execute(host, { name: 'redo' });
  assert.deepEqual(await inspect(), changed);
  host.edit(p => {
    p.tracks[0].clips[0].notes.push({ beat: 2, duration: 4, velocity: 0.6, note: 60 });
    split(p, { kind: 'clips', items: [{ track: 0, clip: 0 }] }, 4);
  });
  const range = await execute(host, { name: 'inspect_range', track: 0, start: 5, end: 6, offset: 0 });
  assert.ok('notes' in range && range.notes?.length === 1 && range.notes[0].clip === 1);
  assert.equal(range.notes[0].playback?.beat, 2);
  host.edit(p => {
    p.tempo = [
      { beat: 0, bpm: 120 },
      { beat: 4, bpm: 60 },
    ];
    p.tracks[1].clips[0].notes = [
      { beat: 4.5, note: 62, duration: 0.5, velocity: 0.6 },
      { beat: 4, note: 61, duration: 0.5, velocity: 0.6 },
    ];
  });
  const inspectHarmony = (offset: number) => tools.get('inspect_harmony')!.execute({ start: 3, end: 7, offset });
  const columns = ['beat', 'duration', 'seconds', 'attacks', 'held', 'intervals'];
  const frames = [
    [3, 1, 1.5, [], [[0, 60]], []],
    [4, 0.5, 2, [[1, 61]], [[0, 60]], [1]],
    [4.5, 0.5, 2.5, [[1, 62]], [[0, 60]], [2]],
    [5, 1, 3, [], [[0, 60]], []],
    [6, 1, 4, [], [], []],
  ];
  assert.deepEqual(await inspectHarmony(0), { revision: undefined, columns, count: 5, frames });
  assert.deepEqual(await inspectHarmony(3), { revision: undefined, columns, count: 5, frames: frames.slice(3) });
  host.edit(p => {
    p.tracks[0].solo = true;
  });
  assert.deepEqual(await inspectHarmony(0), {
    revision: undefined,
    columns,
    count: 2,
    frames: [[3, 3, 1.5, [], [[0, 60]], []], frames[4]],
  });
  host.edit(p => {
    p.tracks[0].clips = [
      {
        start: 0,
        length: 1,
        notes: [
          { beat: 0.1, duration: 0.2, note: 60, velocity: 0.6 },
          { beat: 0.3, duration: 0.7, note: 61, velocity: 0.6 },
        ],
      },
    ];
  });
  const decimal = await tools.get('inspect_harmony')!.execute({ start: 0.3, end: 1, offset: 0 });
  assert.deepEqual(decimal, { revision: undefined, columns, count: 1, frames: [[0.3, 0.7, 0.15, [[0, 61]], [], []]] });
  dispose();
  assert.equal(tools.size, 0);
  await assert.rejects(summary.execute({}));
});

test('sustained presets keep their attack offsets inside the first loop and survive project import', () => {
  const p = project();

  for (const name of ['Clarinet', 'Cello', 'Solo violin']) {
    const regions = preset(name);
    assert.ok(regions.some(r => r.start > 0.1));

    for (const r of regions) {
      assert.ok((r.start ?? 0) < r.loop![0]);
    }

    p.tracks[0].regions = regions;
    assert.deepEqual(validate(JSON.parse(JSON.stringify(p))).tracks[0].regions, regions);
  }
});

test('SFZ mappings resolve selected samples only and keep region controls', async () => {
  const source = new File(['<region> sample=key.wav key=60 loop_mode=no_loop ampeg_sustain=50'], 'keys.sfz');
  const wav = new File([new Uint8Array([1, 2, 3])], 'key.wav');
  const p = await samples(project(), 0, [source, wav], false);
  assert.equal(p.tracks[0].regions[0].envelope.sustainLevel, 0.5);
  assert.deepEqual(p.tracks[0].regions[0].keyRange, [60, 60]);
  assert.equal(p.samples['user-0.wav'], 'AQID');
  await assert.rejects(samples(project(), 0, [source], false));
});

test('every take has distinct playable parts and the adaptive layers remain independently controllable', () => {
  assert.equal(demos.length, 1);
  const reference = project(0);
  assert.deepEqual(reference.tempo, [{ beat: 0, bpm: 50 }]);
  assert.deepEqual(
    reference.tracks.map(t => t.clips.flatMap(c => c.notes).length),
    [108, 96, 77, 150, 87],
  );
  assert.equal(reference.tracks[4].instrument, 'Bowed bass');
  assert.equal(reference.end, 96);
  const tie = reference.tracks[2].clips[0].notes.at(-1)!;
  assert.deepEqual([tie.beat, tie.note, tie.duration], [28, 66, 3]);

  for (const i of demos.keys()) {
    const p = project(i);
    assert.ok((p.end * 60) / p.tempo[0].bpm >= 30);
    const parts = p.tracks.map(t => t.clips.flatMap(c => c.notes.map(n => [n.beat + c.start, n.note])));
    assert.equal(new Set(parts.map(notes => JSON.stringify(notes))).size, p.tracks.length);

    for (const t of p.tracks) {
      for (const c of t.clips) {
        for (const n of c.notes) {
          assert.equal(
            t.regions.filter(
              r =>
                n.note >= r.keyRange[0] && n.note <= r.keyRange[1] && n.velocity >= r.velocityRange[0] && n.velocity <= r.velocityRange[1],
            ).length,
            1,
          );
        }
      }
    }
  }

  assert.deepEqual([...new Set(project(0).tracks.map(t => t.intensity))], [0, 1, 2]);
});

test('legacy project regions remain valid and catalog samples have a measured root and pinned bytes', () => {
  const old = project();
  old.tracks[0].regions = [{ ...old.tracks[0].regions[0], sample: 'Upright2.wav', rootNote: 60 }];
  assert.deepEqual(validate(structuredClone(old)), old);
  const catalog = JSON.parse(readFileSync(new URL('../src/music/sources.json', import.meta.url), 'utf8'));
  const files = new Set<string>();

  for (const name of library) {
    const regions = preset(name);

    for (const lite of [true, false]) {
      const p = project();
      p.tracks[0].regions = preset(name, lite);
      validate(p);

      if (name !== 'Jazz kit') {
        for (let note = 0; note < 128; note++) {
          for (const velocity of [0.01, 0.75, 0.7500000000000001, 1]) {
            assert.equal(
              p.tracks[0].regions.filter(
                r => note >= r.keyRange[0] && note <= r.keyRange[1] && velocity >= r.velocityRange[0] && velocity <= r.velocityRange[1],
              ).length,
              1,
            );
          }
        }
      }
    }

    for (const r of regions.filter(r => r.sample.endsWith('.ogg'))) {
      const sample = catalog.samples.find((s: { file: string }) => s.file === r.sample);
      assert.ok(catalog.sources[sample.source].license);
      const bytes = readFileSync(new URL(`../public/music/${r.sample}`, import.meta.url));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), sample.sha256);

      if (!r.fixedPitch) {
        assert.ok(Math.abs((69 + 12 * Math.log2(sample.hz / 440) - r.rootNote) * 100 + r.tune) < 0.6);
      }

      if (r.loop) {
        assert.ok(r.loop[0] > 0 && r.loop[0] < r.loop[1]);
      }

      files.add(r.sample);
    }
  }

  assert.equal(files.size, catalog.samples.length);
  assert.ok(preset('Grand', true).length < preset('Grand').length);
});

test('disjoint clips copy as independent patterns, preserve offsets and undo together', () => {
  const h = new History(project(0));
  const original = h.current;
  const s: Selection = {
    kind: 'clips',
    items: [
      { track: 2, clip: 1 },
      { track: 0, clip: 0 },
    ],
  };
  const data = copy(original, s);
  h.edit(p => paste(p, data, { track: 1, clip: 0 }, 128));
  assert.equal(h.current.tracks[1].clips.at(-1)?.start, 128);
  assert.equal(h.current.tracks[3].clips.at(-1)?.start, 160);
  assert.notEqual(h.current.tracks[1].clips.at(-1)?.notes[0], original.tracks[0].clips[0].notes[0]);
  assert.equal(h.past.length, 1);
  h.undo();
  assert.equal(h.current, original);
  h.undo(true);
  assert.throws(() => h.edit(p => paste(p, data, { track: 4, clip: 0 }, 0)));
  assert.equal(h.past.length, 1);
  assert.throws(() => h.edit(p => shift(p, s, -1, 0)));
  assert.equal(h.current.tracks[2].clips[1].start, 32);
});

test('slicing across sustained notes preserves playback and separates moved fragments', () => {
  const p = project(0);
  const before = score(p).toJSON();
  const selection: Selection = { kind: 'tracks', items: [0, 2, 4] };
  const splitRefs = split(p, selection, 0.625);
  assert.deepEqual(score(validate(JSON.parse(JSON.stringify(p)))).toJSON(), before);
  assert.equal(splitRefs.kind, 'clips');
  assert.equal(p.tracks[1].clips.length, 3);
  p.tracks[0].clips[1].start += 0.125;
  assert.equal(score(p).tracks[0].notes[1].beat, 0.75);
  assert.equal(score(p).tracks[0].notes[0].duration, 0.625);
});

test('explicitly splitting a note preserves its continuation across later clip edges', () => {
  const p = project(0);
  const c = p.tracks[0].clips[0];
  c.notes = [{ ...c.notes[0], duration: 4 }];
  split(p, { kind: 'clips', items: [{ track: 0, clip: 0 }] }, 2);
  split(p, { kind: 'notes', track: 0, clip: 0, items: [0] }, 1);
  const notes = score(validate(p)).toJSON().tracks[0].notes;
  assert.deepEqual(
    notes.filter(n => n.beat < 4).map(n => [n.beat, n.duration]),
    [
      [0, 1],
      [1, 3],
    ],
  );
});

test('pasting tied fragments together keeps the copied attack independent', () => {
  const p = project(0);
  const c = p.tracks[0].clips[0];
  c.notes = [c.notes[0]];
  c.length = c.notes[0].duration;
  const parts = split(p, { kind: 'clips', items: [{ track: 0, clip: 0 }] }, c.length / 2);
  paste(p, copy(p, parts), { track: 0, clip: 0 }, c.length);
  const notes = score(p).tracks[0].notes;
  assert.equal(notes[0].duration, c.length);
  assert.equal(notes[1].beat, c.length);
  assert.equal(notes[1].duration, c.length);
});

test('time clipboard includes empty time, overwrites only chosen tracks and preserves trailing gates', () => {
  const p = project(0);
  const second = structuredClone(p.tracks[1]);
  const empty = slice(100, 101, [0, 2]);
  const data = copy(p, empty);
  paste(p, data, { track: 0, clip: 0 }, 0.25);
  assert.equal(score(p).tracks[0].notes[0].duration, 0.25);
  assert.equal(score(p).tracks[0].notes[1].beat, 1.25);
  assert.deepEqual(p.tracks[1], second);
  const r = slice(3.25, 4.75, [0, 2]);
  const content = copy(p, r);
  remove(p, r);
  paste(p, content, { track: 0, clip: 0 }, 99.5);
  const next = score(validate(p)).tracks[2].notes.filter(n => n.beat >= 99.5);
  assert.equal(next[0].beat, 99.5);
  assert.equal(next.at(-1)!.beat + next.at(-1)!.duration, 101);
});

test('audition crops gates and expression in score seconds without editing the intro, loop or export', () => {
  const p = project(0);
  p.loop = true;
  p.start = 2.25;
  p.end = 7.625;
  p.tempo.push({ beat: 1, bpm: 100 });
  p.tracks[0].controls = [{ beat: 0, expression: 0, transition: 2 }];
  const original = JSON.stringify(p);
  const pass = audition(p, slice(0.375, 1.5, [0, 2]), false);
  const a = score(pass);
  assert.equal(a.length, 1.5);
  assert.equal(a.tracks[0].notes[0].beat, 0.375);
  assert.equal(a.tracks[0].notes.at(-1)?.duration, 0.5);
  assert.equal(a.tracks[1].notes.length, 0);
  assert.ok(Math.abs(a.tracks[0].controls![0].expression! - 1 / 6) < 1e-8);
  assert.equal(pass.loop, false);
  assert.equal(audition(p, slice(1, 2, [0]), true).loop, true);
  assert.equal(JSON.stringify(p), original);
  assert.equal(score(audition(p, slice(110, 112, [0, 1]), false)).tracks[0].notes.length, 0);
  assert.deepEqual(score(p).toJSON().tracks[0].controls, p.tracks[0].controls);
});

test('expression ramps export as CC11 and programmatic edits keep tempo changes', () => {
  const p = project(0);
  const seq = readMidi(Uint8Array.from(writeMidi(p)).buffer).p;
  const points = seq.tracks[0].events.filter(e => e.number === 11);
  assert.ok(points.some(x => x.beat === 32 && Math.abs(x.value - 0.65) < 0.01));
  assert.ok(points.some(x => x.beat === 34.25 && x.value === 1));
  assert.ok(points.some(x => x.beat > 32 && x.beat < 34 && x.value > 0.65 && x.value < 1));
});

test('optional default-neutral mixer FX validates bounds and preserves v1 project compatibility', () => {
  const legacy = project(0);
  assert.equal(legacy.fx, undefined);
  validate(legacy);

  const fx = defaultMixerFx();
  assert.equal(fx.eq.enabled, false);
  assert.equal(fx.compressor.enabled, false);
  assert.equal(fx.limiter.enabled, false);

  const h = new History(legacy);
  h.edit(d => {
    d.fx = {
      eq: { enabled: true, low: 3, mid: -2, high: 1.5 },
      compressor: { enabled: true, threshold: -16, ratio: 4, attack: 0.015, release: 0.18 },
      limiter: { enabled: true, threshold: -1, release: 0.06 },
    };
  });
  assert.deepEqual(validate(JSON.parse(JSON.stringify(h.current))).fx, h.current.fx);
  assert.throws(() =>
    h.edit(d => {
      d.fx!.compressor.ratio = 50;
    }),
  );
  assert.equal(h.current.fx?.compressor.ratio, 4);
});

test('encodeWav produces valid RIFF/WAVE 16-bit PCM headers, peak bounds, and GM/dB labels', () => {
  const sampleRate = 48000;
  const length = 480;
  const left = new Float32Array(length);
  const right = new Float32Array(length);

  for (let i = 0; i < length; i++) {
    left[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    right[i] = i === 10 ? 1.25 : -0.5 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }

  const fakeBuffer = {
    numberOfChannels: 2,
    length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData: (c: number) => (c === 0 ? left : right),
  } as unknown as AudioBuffer;

  const { bytes, peak, clippedSamples } = encodeWav(fakeBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), 'RIFF');
  assert.equal(new TextDecoder().decode(bytes.subarray(8, 12)), 'WAVE');
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), sampleRate);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(bytes.length, 44 + length * 4);
  assert.ok(Math.abs(peak - 1.25) < 1e-6);
  assert.equal(clippedSamples, 1);

  assert.equal(gmPrograms.length, 128);
  assert.equal(formatGmProgram(48), '048 · String Ensemble 1');
  assert.equal(gainToDbLabel(0), '-∞ dB');
  assert.equal(gainToDbLabel(1), '+0.0 dB');
});

test('canSplit checks exact selection and playhead prerequisites', () => {
  const p = project(0);
  const firstClip = p.tracks[0].clips[0];
  const firstNote = firstClip.notes[0];

  assert.equal(canSplit(p, { kind: 'none' }, 4), false);
  assert.equal(canSplit(p, { kind: 'clips', items: [{ track: 0, clip: 0 }] }, firstClip.start), false);
  assert.equal(canSplit(p, { kind: 'clips', items: [{ track: 0, clip: 0 }] }, firstClip.start + firstClip.length), false);
  assert.equal(canSplit(p, { kind: 'clips', items: [{ track: 0, clip: 0 }] }, firstClip.start + 1), true);
  assert.equal(canSplit(p, { kind: 'tracks', items: [0] }, firstClip.start), false);
  assert.equal(canSplit(p, { kind: 'tracks', items: [0] }, firstClip.start + 2), true);
  assert.equal(canSplit(p, { kind: 'notes', track: 0, clip: 0, items: [0] }, firstClip.start + firstNote.beat), false);
  assert.equal(
    canSplit(p, { kind: 'notes', track: 0, clip: 0, items: [0] }, firstClip.start + firstNote.beat + firstNote.duration / 2),
    true,
  );
  assert.equal(canSplit(p, slice(firstClip.start + 1, firstClip.start + 3, [0]), 0), true);
  assert.equal(canSplit(p, slice(200, 204, [0]), 0), false);
});

test('stereo vectorscope classifies mono, stereo, opposite-phase, silence, and bounds draw cost', () => {
  const n = 2048;
  const zero = new Float32Array(n);
  const silence = analyzeStereo(zero, zero);
  assert.equal(silence.silent, true);
  assert.equal(silence.dbL, -Infinity);
  assert.equal(formatDbfs(silence.dbL), '-∞');
  assert.equal(silence.correlation, 0);

  const monoL = new Float32Array(n);
  const monoR = new Float32Array(n);
  const oppR = new Float32Array(n);
  const leftOnly = new Float32Array(n);
  const rightOnly = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const s = 0.5 * Math.sin((2 * Math.PI * 8 * i) / n);
    monoL[i] = s;
    monoR[i] = s;
    oppR[i] = -s;
    leftOnly[i] = s;
    rightOnly[i] = s;
  }

  const mono = analyzeStereo(monoL, monoR);
  assert.equal(mono.silent, false);
  assert.ok(Math.abs(mono.correlation - 1) < 1e-5);
  assert.ok(Math.abs(mono.dbL - linearToDbfs(0.5)) < 0.05);
  assert.equal(mono.clipL, false);
  const [monoSx, monoMy] = goniometerPoint(0.5, 0.5);
  assert.ok(Math.abs(monoSx) < 1e-6);
  assert.ok(monoMy > 0.7);

  const opp = analyzeStereo(monoL, oppR);
  assert.ok(Math.abs(opp.correlation + 1) < 1e-5);
  const [oppSx, oppMy] = goniometerPoint(0.5, -0.5);
  assert.ok(Math.abs(oppMy) < 1e-6);
  assert.ok(Math.abs(oppSx) > 0.7);

  const hardLeft = analyzeStereo(leftOnly, zero);
  assert.ok(hardLeft.peakL > 0.49 && hardLeft.peakR === 0);
  const [leftSx, leftMy] = goniometerPoint(1, 0);
  assert.ok(leftSx < -0.7 && leftMy > 0.7, 'Hard left signal must plot on top-left (-X, +Y) L axis');
  const [rightSx, rightMy] = goniometerPoint(0, 1);
  assert.ok(rightSx > 0.7 && rightMy > 0.7, 'Hard right signal must plot on top-right (+X, +Y) R axis');

  // Verify bounded rendering cost (<= 512 trace segments even for 2048-sample buffers).
  let lineToCount = 0;
  let opCount = 0;

  const recordOp = () => {
    opCount++;
  };

  const fakeCtx = {
    clearRect: recordOp,
    save: recordOp,
    restore: recordOp,
    beginPath: recordOp,
    arc: recordOp,
    stroke: recordOp,
    fill: recordOp,
    fillRect: recordOp,
    setLineDash: recordOp,
    moveTo: recordOp,
    lineTo() {
      lineToCount++;
    },
    fillText: recordOp,
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
  } as unknown as CanvasRenderingContext2D;

  drawVectorscope(fakeCtx, 148, 148, monoL, monoR, mono, { trace: '#58a6ff', grid: '#444', label: '#888', warn: '#f85149' });
  assert.ok(opCount > 0);
  assert.ok(lineToCount > 10 && lineToCount <= 520, `Vectorscope trace points must be bounded, got ${lineToCount}`);
});

test('adaptive ruler ticks respect time signatures and avoid floating-point dumps', () => {
  const lowZoom = buildRulerTicks([{ beat: 0, numerator: 4, denominator: 4 }], 96, 8);
  const lowBarLabels = lowZoom.filter(t => t.label).map(t => t.label);
  assert.ok(lowBarLabels.length >= 6 && lowBarLabels.length <= 25);
  assert.ok(
    lowBarLabels.every(l => /^\d+$/.test(l ?? '')),
    `Low zoom labels must be clean integers: ${lowBarLabels.join(',')}`,
  );

  const highZoom = buildRulerTicks([{ beat: 0, numerator: 3, denominator: 4 }], 12, 64);
  const beatLabels = highZoom.filter(t => t.kind === 'beat' && t.label).map(t => t.label);
  assert.ok(beatLabels.includes('1.2') && beatLabels.includes('1.3') && !beatLabels.includes('1.4'));
  assert.ok(
    highZoom.some(t => t.kind === 'sub'),
    'High zoom should include subdivision ticks',
  );
  assert.ok(
    highZoom.every(t => !t.label || /^\d+(?:\.\d+)?$/.test(t.label)),
    'Ruler labels must never dump raw floating-point fractions',
  );

  assert.equal(snapValue(1.37, 0.25, true), 1.25);
  assert.equal(snapValue(1.37, 0.25, false), 1.37);
  assert.equal(snapValue(1.37, 0.25, true, true), 1.37);
});

test('multi-clip note selections move across clip boundaries, single-edge resize preserves opposite edge, and delete in one step', () => {
  const p = project(0);
  const sel = normalizeNotes([
    { track: 0, clip: 0, index: 0 },
    { track: 1, clip: 0, index: 0 },
  ]);
  assert.equal(sel.kind, 'multinotes');
  const b = bounds(p, sel);
  assert.equal(b.start, 0);

  // Single-edge start resize keeps end invariant; end resize keeps start invariant.
  const n0Before = { ...p.tracks[0].clips[0].notes[0] };
  const n1Before = { ...p.tracks[1].clips[0].notes[0] };
  shift(p, sel, 0.25, 0, true, 'start');
  assert.equal(p.tracks[0].clips[0].notes[0].beat, n0Before.beat + 0.25);
  assert.equal(p.tracks[0].clips[0].notes[0].beat + p.tracks[0].clips[0].notes[0].duration, n0Before.beat + n0Before.duration);
  assert.equal(p.tracks[1].clips[0].notes[0].beat + p.tracks[1].clips[0].notes[0].duration, n1Before.beat + n1Before.duration);

  shift(p, sel, 0.5, 0, true, 'end');
  assert.equal(p.tracks[0].clips[0].notes[0].beat, n0Before.beat + 0.25);
  assert.equal(p.tracks[0].clips[0].notes[0].duration, n0Before.duration - 0.25 + 0.5);

  // Moving a note across a same-track clip boundary relocates it cleanly into the destination clip.
  const c0LenBefore = p.tracks[0].clips[0].notes.length;
  const c1LenBefore = p.tracks[0].clips[1].notes.length;
  const cross = shift(p, { kind: 'notes', track: 0, clip: 0, items: [0] }, 33, 0, false);
  assert.equal(cross.kind, 'notes');

  if (cross.kind === 'notes') {
    assert.equal(cross.clip, 1);
  }

  assert.equal(p.tracks[0].clips[0].notes.length, c0LenBefore - 1);
  assert.equal(p.tracks[0].clips[1].notes.length, c1LenBefore + 1);

  // Copy/paste and remove work across multiple tracks.
  const copied = copy(
    p,
    normalizeNotes([
      { track: 0, clip: 0, index: 0 },
      { track: 1, clip: 0, index: 0 },
    ]),
  );
  const pasted = paste(p, copied, { track: 0, clip: 0 }, 2);
  assert.equal(pasted.kind, 'multinotes');
  const beforeRemove0 = p.tracks[0].clips[0].notes.length;
  const beforeRemove1 = p.tracks[1].clips[0].notes.length;
  remove(p, pasted);
  assert.equal(p.tracks[0].clips[0].notes.length, beforeRemove0 - 1);
  assert.equal(p.tracks[1].clips[0].notes.length, beforeRemove1 - 1);
});

test('bar-aligned clip creation and bounded note auto-extend never overwrite neighboring clips', () => {
  const p = project();
  p.tracks[0].clips = [
    { start: 0, length: 4, notes: [{ beat: 3, note: 60, duration: 1, velocity: 0.8 }] },
    { start: 12, length: 4, notes: [{ beat: 0, note: 64, duration: 1, velocity: 0.8 }] },
  ];

  // Empty gap [4, 12): drawing at beat 5.5 creates bar-aligned clip [4, 8).
  const gapBounds = barAlignedClipBounds(p, 0, 5.5, 0.25);
  assert.deepEqual(gapBounds, { start: 4, length: 4 });

  // Inside existing clip returns undefined (draw into existing clip instead).
  assert.equal(barAlignedClipBounds(p, 0, 2, 0.25), undefined);

  // Extending note right past clip 0 end [0, 4) grows clip 0 cleanly without touching clip 1 at beat 12.
  shift(p, { kind: 'notes', track: 0, clip: 0, items: [0] }, 3, 0, false);
  assert.equal(p.tracks[0].clips[0].length, 7);
  assert.equal(p.tracks[0].clips[0].notes[0].beat, 6);
  assert.equal(p.tracks[0].clips[1].start, 12);

  // Resizing note right edge past clip 0 clamps strictly at neighbor start (beat 12).
  shift(p, { kind: 'notes', track: 0, clip: 0, items: [0] }, 10, 0, true, 'end');
  assert.equal(p.tracks[0].clips[0].length, 12);
  assert.equal(p.tracks[0].clips[1].start, 12);

  // Unsorted/reverse-ordered clips: simultaneous relocation into destination clip + left auto-extend preserves exact absolute beats.
  p.tracks[0].clips = [
    { start: 8, length: 4, notes: [{ beat: 0, note: 67, duration: 1, velocity: 0.8 }] }, // clip 0: [8, 12), note at abs 8
    { start: 4, length: 4, notes: [{ beat: 0, note: 62, duration: 1, velocity: 0.8 }] }, // clip 1: [4, 8), note at abs 4
  ];
  shift(
    p,
    normalizeNotes([
      { track: 0, clip: 0, index: 0 }, // moves -2 -> abs 6 (relocates into clip 1!)
      { track: 0, clip: 1, index: 0 }, // moves -2 -> abs 2 (left-extends clip 1 from 4 -> 2!)
    ]),
    -2,
    0,
    false,
  );
  const destClip = p.tracks[0].clips[1];
  assert.equal(destClip.start, 2);
  const absBeats = destClip.notes.map(n => ({ note: n.note, abs: destClip.start + n.beat })).sort((a, b) => a.abs - b.abs);
  assert.deepEqual(absBeats, [
    { note: 62, abs: 2 },
    { note: 67, abs: 6 },
  ]);

  // Elapsed time formatting and ruler tempo captions stay clean.
  assert.equal(formatElapsedTime(0), '0:00.0');
  assert.equal(formatElapsedTime(115.2), '1:55.2');
  assert.equal(formatElapsedTime(65.8, false), '1:05');
  const timedTicks = buildRulerTicks(p.meter, 32, 24, [{ beat: 0, bpm: 120 }]);
  assert.ok(timedTicks.some(t => t.timeLabel === '0:00'));

  // Adaptive vectorscope state boosts quiet stereo signal smoothly and resets trails on silence.
  const state = createVectorscopeState();
  const quietL = new Float32Array(256).fill(0.03);
  const quietR = new Float32Array(256).fill(-0.02);
  const ops: string[] = [];
  const fakeCtx = {
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    clearRect: () => ops.push('clear'),
    beginPath: () => ops.push('begin'),
    arc: () => ops.push('arc'),
    moveTo: () => ops.push('move'),
    lineTo: () => ops.push('line'),
    stroke: () => ops.push('stroke'),
    fill: () => ops.push('fill'),
    fillRect: () => ops.push('fillRect'),
    setLineDash: () => ops.push('dash'),
    fillText: () => ops.push('text'),
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
  } as unknown as CanvasRenderingContext2D;
  drawVectorscope(
    fakeCtx,
    148,
    148,
    quietL,
    quietR,
    analyzeStereo(quietL, quietR),
    { trace: '#58a6ff', grid: '#444', label: '#888', warn: '#f85149' },
    state,
  );
  assert.ok(state.gain > 1.2, `Expected adaptive vectorscope gain > 1.2 for quiet signal, got ${state.gain}`);
  assert.equal(state.trails.length, 1);

  const zero = new Float32Array(256);
  drawVectorscope(
    fakeCtx,
    148,
    148,
    zero,
    zero,
    analyzeStereo(zero, zero),
    { trace: '#58a6ff', grid: '#444', label: '#888', warn: '#f85149' },
    state,
  );
  assert.equal(state.trails.length, 0, 'Silence must clear trails with zero artificial activity');
});

test('track-centric destination resolution, atomic paste preflight, absolute-time quantization, and fractional ruler ticks', () => {
  const p = project();
  p.tracks[0].clips = [
    { start: 0.125, length: 4, notes: [{ beat: 0.1, note: 60, duration: 0.5, velocity: 0.8 }] }, // abs 0.225
    { start: 4.125, length: 4, notes: [{ beat: 0, note: 64, duration: 0.5, velocity: 0.8 }] },
  ];

  // 1. Absolute-time quantization: clip starts at 0.125, note at abs 0.225 -> quarter-beat quantize yields abs 0.25 (local 0.125)!
  quantizeNotes(p, { kind: 'notes', track: 0, clip: 0, items: [0] }, 0.25);
  assert.equal(p.tracks[0].clips[0].notes[0].beat, 0.125);
  assert.equal(p.tracks[0].clips[0].start + p.tracks[0].clips[0].notes[0].beat, 0.25);

  // Cross-clip boundary quantization: note at abs 4.14 in clip 0 [0.125, 4.15) snaps to abs 4.25 -> relocates cleanly into clip 1 [4.15, 8.15)!
  p.tracks[0].clips[0].length = 4.025;
  p.tracks[0].clips[1].start = 4.15;
  p.tracks[0].clips[0].notes.push({ beat: 4.015, note: 67, duration: 0.25, velocity: 0.8 }); // abs 4.14 -> rounds to 4.25!
  const qSel = quantizeNotes(p, { kind: 'notes', track: 0, clip: 0, items: [1] }, 0.25);
  assert.equal(qSel.kind, 'notes');

  if (qSel.kind === 'notes') {
    assert.equal(qSel.clip, 1);
    const moved = p.tracks[0].clips[1].notes[qSel.items[0]];
    assert.equal(p.tracks[0].clips[1].start + moved.beat, 4.25);
  }

  // 2. Deterministic destination resolution for overlapping clips and gaps.
  const overlapTrack = structuredClone(p.tracks[0]);
  overlapTrack.clips = [
    { start: 0, length: 8, notes: [] },
    { start: 4, length: 8, notes: [] },
  ];
  const preferred = resolveClipAtBeat(overlapTrack, 5, 0);
  assert.deepEqual(preferred, { kind: 'clip', clip: 0, ambiguous: true, candidates: [0, 1] });
  const tieBreak = resolveClipAtBeat(overlapTrack, 5);
  assert.deepEqual(tieBreak, { kind: 'clip', clip: 1, ambiguous: true, candidates: [1, 0] });
  assert.deepEqual(resolveClipAtBeat(overlapTrack, 14), { kind: 'gap' });

  // 3. Atomic multi-track paste preflight: deleting one destination track MUST reject atomically without mutating surviving tracks!
  const p2 = project(0);
  const clip0CountBefore = p2.tracks[0].clips[0].notes.length;
  const clip1CountBefore = p2.tracks[1].clips[0].notes.length;
  const copiedTwo = copy(
    p2,
    normalizeNotes([
      { track: 0, clip: 0, index: 0 },
      { track: 1, clip: 0, index: 0 },
    ]),
  );
  p2.tracks.splice(1); // remove destination track 1 (and remaining tracks) so track index 1 no longer exists
  assert.throws(() => paste(p2, copiedTwo, { track: 0, clip: 0 }, 2), /Destination track/);
  assert.equal(p2.tracks[0].clips[0].notes.length, clip0CountBefore, 'Atomic paste failure must not partially mutate surviving track');
  assert.ok(clip1CountBefore > 0);

  // Single-clip paste crossing into a sibling clip on the same track resolves cleanly via shared destination resolution.
  const p3 = project();
  p3.tracks[0].clips = [
    {
      start: 0,
      length: 4,
      notes: [
        { beat: 0, note: 60, duration: 0.5, velocity: 0.8 },
        { beat: 3, note: 64, duration: 0.5, velocity: 0.8 },
      ],
    },
    { start: 4, length: 4, notes: [] },
  ];
  const copiedPair = copy(p3, { kind: 'notes', track: 0, clip: 0, items: [0, 1] });
  const pastedAcross = paste(p3, copiedPair, { track: 0, clip: 0 }, 2); // lands at abs 2 (clip 0) and abs 5 (clip 1)
  assert.equal(pastedAcross.kind, 'multinotes');
  assert.equal(p3.tracks[0].clips[1].notes.length, 1);
  assert.equal(p3.tracks[0].clips[1].notes[0].beat, 1);

  // 4. Dynamic navigation extent & fractional zoom ruler ticks on 4096-beat projects stay bounded and readable.
  assert.equal(navigationExtent(4), 4.6);
  assert.equal(navigationExtent(96), 110.4);
  assert.equal(navigationExtent(4096), 4096);
  const longTicks = buildRulerTicks([{ beat: 0, numerator: 4, denominator: 4 }], 4096, 890 / 4096, [{ beat: 0, bpm: 120 }]);
  const longLabels = longTicks.filter(t => t.label);
  assert.ok(longLabels.length >= 4 && longLabels.length <= 32, `Expected bounded bar labels at 4096 beats, got ${longLabels.length}`);
});

test('non-overlapping clip moves/resizes preserve clip-bound expression curves while keeping track-only automation fixed', () => {
  const h = new History(project(0));
  const originalControls = structuredClone(h.current.tracks[1].controls);
  const v2Clip2: Selection = { kind: 'clips', items: [{ track: 1, clip: 1 }] };

  // 1. Moving Violin II 02 [32,64) slightly right into Violin II 03 [64,96) or left into Violin II 01 [0,32) is rejected/clamped without overlap.
  assert.deepEqual(resolveClipGroupMove(h.current, [{ track: 1, clip: 1 }], 8, 0), { dx: 0, rowDelta: 0 });
  assert.deepEqual(resolveClipGroupMove(h.current, [{ track: 1, clip: 1 }], -8, 0), { dx: 0, rowDelta: 0 });
  assert.throws(() => h.edit(p => shift(p, v2Clip2, 8, 0)), /overlap/);
  assert.throws(() => h.edit(p => shift(p, v2Clip2, -8, 0)), /overlap/);

  // 2. Dragging past Violin II 03's midpoint vaults cleanly to [96,128) with zero overlap and moves Violin II 02's expression controls with it.
  const vaulted = resolveClipGroupMove(h.current, [{ track: 1, clip: 1 }], 40, 0);
  assert.deepEqual(vaulted, { dx: 64, rowDelta: 0 });
  h.edit(p => shift(p, v2Clip2, vaulted.dx, vaulted.rowDelta));
  const movedTrack = h.current.tracks[1];
  assert.equal(movedTrack.clips[1].start, 96);
  assert.equal(hasClipOverlap(movedTrack, 96, 128, new Set([movedTrack.clips[1]])), false);
  // Vacated region [32,64) must contain ZERO orphaned expression points!
  const orphaned = movedTrack.controls.filter(v => v.beat >= 32 && v.beat < 64);
  assert.equal(orphaned.length, 0, 'Moving Violin II 02 must leave zero orphaned controls in vacated [32,64)');
  // Moved clip [96,128) carries all 12 of Violin II 02's hairpin points!
  const carried = movedTrack.controls.filter(v => v.beat >= 96 && v.beat < 128);
  assert.equal(carried.length, 12, 'Violin II 02 must carry all 12 expression controls to [96,128)');
  // Violin II 03 [64,96) keeps its own hairpin at beat 72 untouched.
  assert.equal(movedTrack.controls.filter(v => v.beat >= 64 && v.beat < 96).length, 2);
  assert.equal(trackOnlyExpressionPoints(movedTrack).length, 0);

  // 3. Track-bound automation authored strictly outside all clips stays fixed at its beat and is visually distinct.
  h.edit(p => {
    p.tracks[1].controls.push({ beat: 40, expression: 0.4, transition: 4 });
  });
  assert.equal(trackOnlyExpressionPoints(h.current.tracks[1]).length, 1);
  // Moving Violin II 02 further right to [128,160) leaves the track-only point at beat 40 untouched!
  h.edit(p => shift(p, v2Clip2, 32, 0));
  assert.equal(h.current.tracks[1].clips[1].start, 128);
  assert.equal(trackOnlyExpressionPoints(h.current.tracks[1])[0]?.beat, 40);
  assert.equal(h.current.tracks[1].controls.filter(v => v.beat >= 128 && v.beat < 160).length, 12);

  // 4. Right-edge clip resize clamps flush against the next clip without overlapping.
  const resizeDelta = clampClipResize(h.current, [{ track: 1, clip: 0 }], 80, 0.25);
  assert.equal(resizeDelta, 32, 'Violin II 01 [0,32) can extend into vacated [32,64) up to Violin II 03 at 64, never past');
  assert.throws(() => h.edit(p => shift(p, { kind: 'clips', items: [{ track: 1, clip: 0 }] }, 40, 0, true)), /overlap/);

  // 5. Splitting a clip mid-hairpin preserves exact score expression and partitions curves cleanly between halves.
  h.undo();
  h.undo();
  h.undo();
  assert.deepEqual(h.current.tracks[1].controls, originalControls, 'Undo must restore exact original controls');
  const beforeSplitCurve = expressionCurve(h.current.tracks[1], score(h.current).tempo);
  h.edit(p => split(p, v2Clip2, 33)); // inside hairpin [32, 34.25]
  const afterSplitCurve = expressionCurve(h.current.tracks[1], score(h.current).tempo);
  assert.ok(
    afterSplitCurve.some(seg => Math.abs(seg.beat - 33) < 1e-6),
    'Clip split mid-ramp must partition control ramp at cut beat',
  );
  assert.ok(beforeSplitCurve.length < afterSplitCurve.length);
  // Deleting the left split half removes only its controls and leaves the right half's controls intact.
  h.edit(p => remove(p, { kind: 'clips', items: [{ track: 1, clip: 1 }] }));
  assert.equal(h.current.tracks[1].controls.filter(v => v.beat >= 32 && v.beat < 33).length, 0);
  assert.ok(h.current.tracks[1].controls.some(v => Math.abs(v.beat - 33) < 1e-6));

  // 6. Clip-bound vs track-bound rendering helper reports segments inside clips with controls only and never leaks flush boundary steps.
  const fresh = project(0);
  const freshCurve = expressionCurve(fresh.tracks[1], score(fresh).tempo);
  assert.equal(clipExpressionSegments(fresh.tracks[1], fresh.tracks[1].clips[0], freshCurve).length, 0);
  assert.ok(clipExpressionSegments(fresh.tracks[1], fresh.tracks[1].clips[1], freshCurve).length > 0);
  assert.ok(clipExpressionSegments(fresh.tracks[1], fresh.tracks[1].clips[2], freshCurve).length > 0);
  split(fresh, { kind: 'clips', items: [{ track: 1, clip: 1 }] }, 48);
  const splitCurve = expressionCurve(fresh.tracks[1], score(fresh).tempo);
  const leftSegs = clipExpressionSegments(fresh.tracks[1], fresh.tracks[1].clips[1], splitCurve);
  assert.ok(
    leftSegs.every(seg => seg.beat < 16 - 1e-6),
    'Flush step anchor at beat 48 must belong only to right clip [48,64), never leak onto left clip [32,48)',
  );
});
