import { MidiFile, parseSfz } from '@codexo/exojs/audio/music';
import { strToU8, zipSync } from 'fflate';

import catalog from './catalog.json';
import { expressionCurve } from './editing';
import { sampleBytes } from './engine';
import { playbackLookAhead, type Project, project, region, score, track, validate } from './project';

export const download = (name: string, data: string | Uint8Array) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([typeof data === 'string' ? data : new Uint8Array(data)]));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};

const encode = (data: ArrayBuffer) => {
  const bytes = new Uint8Array(data);
  let binary = '';

  for (let i = 0; i < bytes.length; i += 16384) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  }

  return btoa(binary);
};

export const readMidi = (data: ArrayBuffer) => {
  const midi = new MidiFile(data);
  const p = project();
  const seq = midi.sequence.toJSON();
  p.tempo = [...seq.tempo];
  p.meter = [...seq.timeSignatures];
  p.end = seq.length;
  p.sourceMidi = encode(data);
  p.markers = midi.text.filter(m => m.kind === 'marker' || m.kind === 'cue').map(m => ({ beat: m.beat, name: m.text }));
  p.tracks = midi.tracks.map((m, i) => {
    const t = track(m.percussion ? 'Percussion' : 'Upright', i);
    const source = seq.tracks[i];

    return {
      ...t,
      name: m.name.length > 0 ? m.name : `Channel ${String(m.channel + 1)}`,
      channel: m.channel,
      program: m.program,
      bankMsb: m.bankMsb,
      bankLsb: m.bankLsb,
      events: [...m.controls],
      controls: [...(source.controls ?? [])],
      clips: [{ start: 0, length: p.end, notes: source.notes.map(n => ({ ...n, velocity: n.velocity ?? 1 })) }],
    };
  });

  return { p: validate(p), diagnostics: midi.diagnostics };
};

type EventBytes = [number, ...number[]];

const delta = (value: number) => {
  const result = [value & 127];

  while (value >= 128) {
    value >>= 7;
    result.unshift((value & 127) | 128);
  }

  return result;
};

export const writeMidi = (p: Project) => {
  const sequence = score(p);
  const output = [77, 84, 104, 100, 0, 0, 0, 6, 0, 1, 0, p.tracks.length + 1, 1, 224];

  const chunk = (events: EventBytes[]) => {
    let last = 0;
    const bytes: number[] = [];

    for (const [beat, ...data] of events.sort((a, b) => a[0] - b[0])) {
      const tick = Math.round(beat * 480);
      bytes.push(...delta(tick - last), ...data);
      last = tick;
    }

    bytes.push(...delta(Math.max(0, Math.round(sequence.length * 480) - last)), 255, 47, 0);
    const n = bytes.length;
    output.push(77, 84, 114, 107, n >>> 24, n >>> 16, n >>> 8, n);

    for (const byte of bytes) {
      output.push(byte);
    }
  };

  const meta: EventBytes[] = [];

  for (const m of p.tempo) {
    const us = Math.round(60000000 / m.bpm);

    if (us < 1 || us > 0xffffff) {
      throw Error('Tempo outside MIDI range');
    }

    meta.push([m.beat, 255, 81, 3, us >>> 16, us >>> 8, us]);
  }

  for (const m of p.meter) {
    meta.push([m.beat, 255, 88, 4, m.numerator, Math.log2(m.denominator), 24, 8]);
  }

  for (const marker of p.markers) {
    const text = strToU8(marker.name);
    meta.push([marker.beat, 255, 6, ...delta(text.length), ...text]);
  }

  chunk(meta);
  const channels = new Set<number>();
  p.tracks.forEach((t, i) => {
    const c = t.channel;
    const events: EventBytes[] = [];

    if (!channels.has(c)) {
      for (const e of t.events) {
        if (t.expressionEdited && e.type === 'controller' && (e.number === 7 || e.number === 11)) {
          continue;
        }

        const v = Math.round(e.value * 127);

        if (e.type === 'controller') {
          events.push([e.beat, 176 + c, e.number ?? 0, v]);
        }

        if (e.type === 'channel-pressure') {
          events.push([e.beat, 208 + c, v]);
        }

        if (e.type === 'key-pressure') {
          events.push([e.beat, 160 + c, e.number ?? 0, v]);
        }

        if (e.type === 'pitch-bend') {
          const bend = Math.round(8192 + e.value * (e.value < 0 ? 8192 : 8191));
          events.push([e.beat, 224 + c, bend & 127, bend >> 7]);
        }
      }
    }

    if (t.expressionEdited) {
      if (p.tracks.some((other, j) => i !== j && other.channel === c)) {
        throw Error('Use separate MIDI channels for expression automation');
      }

      events.push([0, 176 + c, 7, 127]);

      for (const { beat, end, from, to } of expressionCurve(t, sequence.tempo)) {
        const start = sequence.tempo.beatToTime(beat);
        const seconds = sequence.tempo.beatToTime(end) - start;
        const count = Math.ceil((end - beat) * 24);

        for (let j = 0; j <= count; j++) {
          const at = count ? beat + ((end - beat) * j) / count : beat;
          const value = seconds ? from + ((to - from) * (sequence.tempo.beatToTime(at) - start)) / seconds : to;
          events.push([at, 176 + c, 11, Math.round(value * 127)]);
        }
      }
    }

    channels.add(c);

    for (const n of sequence.tracks[i].notes) {
      const end = Math.max(Math.round(n.beat * 480) + 1, Math.round((n.beat + n.duration) * 480)) / 480;
      events.push(
        [n.beat, 176 + c, 0, t.bankMsb],
        [n.beat, 176 + c, 32, t.bankLsb],
        [n.beat, 192 + c, t.program],
        [n.beat, 144 + c, n.note, Math.max(1, Math.round((n.velocity ?? 1) * 127))],
        [end, 128 + c, n.note, 0],
      );
    }

    chunk(events);
  });

  return Uint8Array.from(output);
};

export const samples = async (p: Project, index: number, files: File[], append: boolean) => {
  const t = p.tracks[index];
  const sfz = files.find(f => /\.sfz$/i.test(f.name));
  const audio = files.filter(f => f !== sfz);

  if (files.reduce((sum, f) => sum + f.size, 0) > 18000000) {
    throw Error('Choose less than 18 MB');
  }

  const keys = new Map<string, string>();

  for (const f of audio) {
    const ext = f.name.split('.').pop()?.toLowerCase();

    if (!ext || !['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus'].includes(ext) || keys.has(f.name)) {
      throw Error('Select unique audio files');
    }

    let id = 0;

    while (Object.hasOwn(p.samples, `user-${id}.${ext}`)) {
      id++;
    }

    const key = `user-${id}.${ext}`;
    p.samples[key] = encode(await f.arrayBuffer());
    keys.set(f.name, key);
  }

  if (sfz) {
    const def = parseSfz(await sfz.text());
    t.regions = def.regions.map(r => {
      const key = keys.get(r.sample.split('/').pop() ?? '');

      if (!key) {
        throw Error(`Include ${String(r.sample)} in selection`);
      }

      if (
        r.offsetFrames !== undefined ||
        r.endFrame !== undefined ||
        r.loopFrames ||
        r.sequence ||
        r.randomRange ||
        r.group ||
        r.offBy ||
        r.trigger !== 'attack' ||
        def.velocityGain === 'fixed'
      ) {
        throw Error('Studio SFZ supports simple pitched attack mappings only');
      }

      return {
        ...region(key),
        rootNote: r.rootNote,
        keyRange: [...r.keyRange],
        velocityRange: [...r.velocityRange],
        oneShot: r.oneShot,
        fixedPitch: r.fixedPitch,
        gain: r.gain,
        pan: r.pan,
        transpose: r.transpose,
        tune: r.tune,
        envelope: { ...region(key).envelope, ...r.envelope },
      };
    });
  } else {
    t.regions = [...(append ? t.regions : []), ...Array.from(keys.values(), key => region(key))];
  }

  t.instrument = sfz?.name ?? audio[0].name;

  return validate(p);
};

export const bundle = async (p: Project) => {
  const files: Record<string, Uint8Array> = {};

  const json = (name: string, value: unknown) => {
    files[name] = strToU8(JSON.stringify(value));
  };

  const sequence = score(p);
  json('assets/score.sequence.json', sequence.toJSON());
  const { default: sources } = await import('./sources.json');
  const used = new Set(p.tracks.flatMap(t => t.regions.map(r => r.sample)));
  json('sources.json', {
    ...sources,
    samples: sources.samples.filter(s => used.has(s.file)),
    legacy: { ...catalog, samples: catalog.samples.filter(s => used.has(s.file)) },
  });

  if (sources.samples.some(s => used.has(s.file) && s.source === 'SalamanderGrandPiano')) {
    files['NOTICE.txt'] = strToU8(sources.attribution);
  }

  const tracks = [];

  for (const [i, t] of p.tracks.entries()) {
    const source = `${i}.instrument.json`;

    for (const r of t.regions) {
      if (!files[`assets/${r.sample}`]) {
        files[`assets/${r.sample}`] = new Uint8Array(await sampleBytes(p, r.sample));
      }
    }

    json(`assets/${source}`, {
      format: 'exojs.instrument',
      velocityGain: 'squared',
      version: 1,
      maxVoices: t.maxVoices,
      regions: t.regions.map(r => ({ ...r, pan: Math.max(-1, Math.min(1, r.pan + t.pan)) })),
    });
    tracks.push({ source, type: 'instrument', volume: t.volume, muted: t.muted, solo: t.solo });
  }

  json('assets/music.audio-timeline.json', {
    format: 'exojs.audio-timeline',
    version: 1,
    sequence: 'score.sequence.json',
    loop: p.loop && { start: p.start, end: p.end },
    tracks,
  });
  files['exo.config.ts'] = strToU8(
    "import { defineConfig } from '@codexo/exojs-build'\nexport default defineConfig({assets:{root:'./assets',pack:true}})\n",
  );
  files['index.html'] = strToU8(
    '<button>Play</button><select disabled aria-label="State"><option>Exploration</option><option>Combat</option><option selected>Boss</option></select><output></output><script type="module" src="./main.ts"></script>',
  );
  const fx = p.fx;
  const fxImports = [
    fx?.eq.enabled ? 'EqualizerEffect' : '',
    fx?.compressor.enabled ? 'CompressorEffect' : '',
    fx?.limiter.enabled ? 'LimiterEffect' : '',
  ]
    .filter(Boolean)
    .join(',');
  const fxLines = [
    fx?.eq.enabled
      ? `app.audio.master.addEffect(new EqualizerEffect({low:${fx.eq.low},mid:${fx.eq.mid},high:${fx.eq.high},lowFrequency:250,midFrequency:1000,highFrequency:4000}))`
      : '',
    fx?.compressor.enabled
      ? `app.audio.master.addEffect(new CompressorEffect({threshold:${fx.compressor.threshold},ratio:${fx.compressor.ratio},attack:${fx.compressor.attack},release:${fx.compressor.release},knee:12}))`
      : '',
    fx?.limiter.enabled
      ? `app.audio.master.addEffect(new LimiterEffect({threshold:${fx.limiter.threshold},attack:0.003,release:${fx.limiter.release},ratio:20,knee:0}))`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  files['main.ts'] =
    strToU8(`import { Application } from '@codexo/exojs'; import { getAudioContext, LowpassFilter } from '@codexo/exojs/audio'
import {audioInstrumentType,audioTimelineType,musicalSequenceType${fxImports ? `,${fxImports}` : ''}} from '@codexo/exojs/audio/dsp'
const app=new Application({extensions:[{id:'studio.music',assets:[audioInstrumentType,musicalSequenceType,audioTimelineType]}]})
app.audio.master.volume=${p.master}
app.audio.master.pan=${p.pan}
app.audio.master.addEffect(new LowpassFilter({frequency:${p.cutoff}}))
${fxLines ? `${fxLines}\n` : ''}const button=document.querySelector('button')!
button.onclick=async()=>{
 button.disabled=true
 await getAudioContext().resume()
 const timeline=await app.loader.load({type:audioTimelineType,source:'./assets/music.audio-timeline.json'})
 const voice=app.audio.play(timeline,{lookAhead:${playbackLookAhead(p, sequence)}})
 const state=document.querySelector('select')!
 const layers=${JSON.stringify(p.tracks.map(({ muted, intensity }) => ({ muted, intensity })))}
 state.disabled=false
 state.onchange=()=>layers.forEach((layer,index)=>voice.setTrackMute(index,layer.muted||layer.intensity>state.selectedIndex,{division:'${p.division}',fadeBeats:1}))
 setInterval(()=>{document.querySelector('output')!.value=voice.state+' '+voice.beat.toFixed(2)},100)
}`);

  return zipSync(files, { level: 0 });
};
