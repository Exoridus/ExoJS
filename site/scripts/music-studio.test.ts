import assert from 'node:assert/strict';
import { test } from 'node:test';

import { execute, type Host, type Manager, register } from '../src/music/commands';
import { readMidi, samples, writeMidi } from '../src/music/files';
import { History, project, score, validate } from '../src/music/project';

test('portable projects retain timing, envelope and undo history', () => {
  for (const index of [0, 1, 2]) {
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
  const p = project(1);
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
  assert.equal(result.p.tempo[0].bpm, 120);
  assert.throws(() => readMidi(bytes.slice(0, -1).buffer));
});
test('shared commands are atomic and abort removes every tool', async () => {
  const h = new History(project());
  const host: Host = {
    read: () => h.current,
    edit: change => h.edit(change),
    transport: () => Promise.resolve(),
    save: () => assert.fail(),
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
  assert.equal(tools.size, 14);
  const summary = tools.get('get_project_summary')!;
  await summary.execute({});
  await assert.rejects(summary.execute({ unexpected: true }));
  await assert.rejects(tools.get('set_tempo')!.execute({ bpm: 'fast' }));
  dispose();
  assert.equal(tools.size, 0);
  await assert.rejects(summary.execute({}));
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
