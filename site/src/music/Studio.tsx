import './studio.css';

import { midiToNoteName, TimeSignatureMap } from '@codexo/exojs/audio-fx';
import { type CSSProperties, type PointerEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { library, project, type Region, type Track } from './project';
import { colors, Session } from './session';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

const field = (label: string, value: number, set: (n: number) => void, min = 0, max = 1, step = 0.01, slider = false) => (
  <label>
    {label}
    <input
      type={slider ? 'range' : 'number'}
      key={slider ? 'slider' : value}
      value={slider ? value : undefined}
      defaultValue={slider ? undefined : value}
      min={min}
      max={max}
      step={step}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        }
      }}
      onBlur={e => {
        if (!slider) {
          const n = e.target.valueAsNumber;
          e.target.value = String(value);

          if (Number.isFinite(n) && n >= min && n <= max && n !== value) {
            set(n);
          }
        }
      }}
      onChange={e => {
        if (slider && e.target.validity.valid) {
          set(e.target.valueAsNumber);
        }
      }}
    />
  </label>
);

const drag = (e: PointerEvent<HTMLButtonElement>, zoom: number, grid: number, done: (dx: number, dy: number, resize: boolean) => void) => {
  const target = e.currentTarget;
  const resize = target.getBoundingClientRect().right - e.clientX < 8;
  target.setPointerCapture(e.pointerId);

  const finish = (up: globalThis.PointerEvent) => {
    const dx = Math.round((up.clientX - e.clientX) / zoom / grid) * grid;
    const dy = Math.round((e.clientY - up.clientY) / 20);

    if (dx || dy) {
      done(dx, dy, resize);
    }

    target.removeEventListener('pointerup', finish);
    target.removeEventListener('pointercancel', cancel);
  };

  const cancel = () => {
    target.removeEventListener('pointerup', finish);
  };

  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', cancel, { once: true });
};

const FileButton = ({ label, s }: { label: string; s: Session }) => (
  <label className="file">
    {label}
    <input
      type="file"
      multiple={label !== 'Open'}
      accept={label === 'Open' ? '.json,.mid,.midi' : 'audio/*,.sfz'}
      onChange={e => {
        void s.open(Array.from(e.target.files ?? []), label).catch(s.report);
        e.target.value = '';
      }}
    />
  </label>
);

const inspector = (s: Session) => {
  const t = s.track,
    r = s.region,
    p = s.read();
  const patch = (data: Partial<Region>) => s.change(d => Object.assign(d.tracks[s.index].regions[s.ri], data));
  const update = (data: Partial<Track>, mode = 'edit') => s.change(d => Object.assign(d.tracks[s.index], data), mode);

  return (
    <aside>
      <div className="tabs">
        {['Instrument', 'Mixer', 'Game'].map(name => (
          <button
            key={name}
            aria-pressed={s.panel === name}
            onClick={() => {
              s.panel = name;
              s.refresh();
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="details">
        <strong style={{ color: s.color }}>
          {String(s.index + 1).padStart(2, '0')} &nbsp; {t.name}
        </strong>
        {s.panel === 'Instrument' && (
          <>
            <label>
              Preset
              <select value={t.instrument} onChange={e => s.run({ name: 'assign_instrument', track: s.index, instrument: e.target.value })}>
                {[...new Set([...library, t.instrument])].map(name => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
            <div className="row">
              <FileButton s={s} label="Sample / SFZ" />
              <FileButton s={s} label="Layer" />
              <button disabled={t.regions.length === 1} onClick={() => update({ regions: t.regions.filter((_, i) => i !== s.ri) })}>
                Remove
              </button>
            </div>
            <label>
              Region
              <select
                value={s.ri}
                onChange={e => {
                  s.ri = Number(e.target.value);
                  s.refresh();
                }}
              >
                {Array.from(t.regions.entries()).map(([i, v]) => (
                  <option key={v.sample + i} value={i}>
                    {i + 1} · {midiToNoteName(v.rootNote)} / {v.sample}
                  </option>
                ))}
              </select>
            </label>
            <Wave s={s} sample={r.sample} />
            <div className="pairs">
              {field('Root', r.rootNote, n => patch({ rootNote: n }), 0, 127, 1)}
              {field('Cents', r.tune, n => patch({ tune: n }), -1200, 1200, 1)}
              {field('Low', r.keyRange[0], n => patch({ keyRange: [n, r.keyRange[1]] }), 0, 127, 1)}
              {field('High', r.keyRange[1], n => patch({ keyRange: [r.keyRange[0], n] }), 0, 127, 1)}
              {field('Vel min', r.velocityRange[0], n => patch({ velocityRange: [n, r.velocityRange[1]] }))}
              {field('Vel max', r.velocityRange[1], n => patch({ velocityRange: [r.velocityRange[0], n] }))}
              {field('Gain', r.gain, n => patch({ gain: n }))}
              {field('Pan', r.pan, n => patch({ pan: n }), -1)}
              {field('Pitch', r.transpose, n => patch({ transpose: n }), -127, 127, 1)}
              {field('Voices', t.maxVoices, n => update({ maxVoices: n }), 1, 128, 1)}
            </div>
            <h3>Envelope · seconds</h3>
            {(['attack', 'decay', 'sustainLevel', 'release'] as const).map(k => (
              <div key={k}>
                {field(
                  k === 'sustainLevel' ? 'sustain' : k,
                  r.envelope[k],
                  n => patch({ envelope: { ...r.envelope, [k]: n } }),
                  0,
                  k === 'sustainLevel' ? 1 : 4,
                  0.001,
                  true,
                )}
                <small>{r.envelope[k]}</small>
              </div>
            ))}
            <div className="row">
              <button aria-pressed={r.oneShot} onClick={() => patch({ oneShot: !r.oneShot, loop: undefined })}>
                One shot
              </button>
              <button aria-pressed={!!r.loop} onClick={() => patch({ oneShot: false, loop: r.loop ? undefined : [0, 0.1] })}>
                Loop sample
              </button>
            </div>
            {r.loop && (
              <>
                {field('Start s', r.loop[0], n => patch({ loop: [n, r.loop![1]] }), 0, 600, 0.001)}
                {field('End s', r.loop[1], n => patch({ loop: [r.loop![0], n] }), 0, 600, 0.001)}
              </>
            )}
          </>
        )}
        {s.panel === 'Mixer' && (
          <>
            {field('Track gain', t.volume, n => update({ volume: n }, 'mix'), 0, 1, 0.01, true)}
            {field('Track pan', t.pan, n => update({ pan: n }), -1, 1, 0.01, true)}
            {field('MIDI channel', t.channel + 1, n => update({ channel: n - 1 }), 1, 16, 1)}
            {field('Program', t.program, n => update({ program: n }), 0, 127, 1)}
            <h3>Master bus</h3>
            {field(
              'Gain',
              p.master,
              n =>
                s.change(d => {
                  d.master = n;
                }, 'mix'),
              0,
              1,
              0.01,
              true,
            )}
            {field(
              'Pan',
              p.pan,
              n =>
                s.change(d => {
                  d.pan = n;
                }, 'mix'),
              -1,
              1,
              0.01,
              true,
            )}
            {field(
              'Low pass Hz',
              p.cutoff,
              n =>
                s.change(d => {
                  d.cutoff = n;
                }, 'mix'),
              20,
              20000,
              1,
            )}
            <canvas aria-label="Master spectrum" width="220" height="90" className="spectrum" />
          </>
        )}
        {s.panel === 'Game' && (
          <>
            <h3>Adaptive preview</h3>
            {field('Minimum intensity', t.intensity, n => update({ intensity: n }), 0, 2, 1)}
            <label>
              Transition
              <select
                value={p.division}
                onChange={e =>
                  s.change(d => {
                    d.division = e.target.value === 'beat' ? 'beat' : 'bar';
                  }, 'record')
                }
              >
                <option value="bar">Next bar</option>
                <option value="beat">Next beat</option>
              </select>
            </label>
            <p>Start playback, then choose a state.</p>
            {['Exploration', 'Combat', 'Boss'].map((state, i) => (
              <button
                key={state}
                disabled={s.engine.playback?.state !== 'playing'}
                onClick={() => {
                  p.tracks.forEach((v, j) =>
                    s.engine.playback?.setTrackMute(j, v.muted || v.intensity > i, { division: p.division, fadeBeats: 1 }),
                  );
                  s.message = `${state} · next ${p.division}`;
                  s.refresh();
                }}
              >
                {i} · {state}
              </button>
            ))}
            <h3>Sections</h3>
            {Array.from(p.markers.entries()).map(([i, m]) => (
              <button key={m.name + i} onClick={() => s.seek(m.beat)}>
                {m.name} · {m.beat}
              </button>
            ))}
            <button
              onClick={() => {
                const name = window.prompt('Section name');

                if (name) {
                  s.change(d => d.markers.push({ name, beat: s.engine.beat }), 'record');
                }
              }}
            >
              + Marker here
            </button>
          </>
        )}
      </div>
    </aside>
  );
};

const Wave = ({ s, sample }: { s: Session; sample: string }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const data = s.read().samples;
  useEffect(() => {
    let active = true;
    void s.engine
      .sound(s.read(), sample)
      .then(sound => {
        const ctx = ref.current?.getContext('2d');
        const pcm = sound.audioBuffer?.getChannelData(0);

        if (!active || !ctx || !pcm) {
          return;
        }

        ctx.clearRect(0, 0, 480, 120);
        ctx.fillStyle = '#73ddce';

        for (let i = 0; i < 480; i++) {
          let peak = 0;

          for (let j = Math.floor((i * pcm.length) / 480); j < ((i + 1) * pcm.length) / 480; j++) {
            peak = Math.max(peak, Math.abs(pcm[j]));
          }

          peak = Math.sqrt(peak);
          ctx.fillRect(i, 60 - peak * 58, 1, peak * 116 + 1);
        }
      })
      .catch(s.report);

    return () => {
      active = false;
    };
  }, [s, sample, data]);

  return (
    <button
      className="wave"
      title="Audition root note"
      onKeyDown={e => {
        if (!e.repeat && ['Enter', ' '].includes(e.key)) {
          void s.engine.down(s.read(), s.track, s.region.rootNote).catch(s.report);
        }
      }}
      onKeyUp={() => s.engine.up(s.region.rootNote)}
      onBlur={() => s.engine.up(s.region.rootNote)}
      onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId);
        void s.engine.down(s.read(), s.track, s.region.rootNote).catch(s.report);
      }}
      onLostPointerCapture={() => s.engine.up(s.region.rootNote)}
    >
      <canvas ref={ref} width="480" height="120" aria-label="Sample waveform" />
    </button>
  );
};

export default function Studio() {
  const [s] = useState(() => new Session());
  useSyncExternalStore(s.subscribe, s.snapshot);
  const rootRef = useRef<HTMLDivElement>(null);
  const p = s.read(),
    t = s.track,
    c = s.clip,
    z = s.zoom;
  const rz = Math.max(z, Math.min(220, 920 / c.length));
  const meterMap = new TimeSignatureMap(p.meter);
  const bar = (4 * p.meter[0].numerator) / p.meter[0].denominator;
  const length = Math.max(p.end, ...p.tracks.flatMap(v => v.clips.map(a => a.start + a.length)));
  const rollRef = useRef<HTMLDivElement>(null);
  useEffect(() => s.mount(), [s]);
  useEffect(() => {
    if (rollRef.current) {
      rollRef.current.scrollTop = (127 - (s.clip.notes[0]?.note ?? 60)) * 20 - rollRef.current.clientHeight / 2;
    }
  }, [s, s.index, s.ci, p.title]);
  useEffect(() => {
    const map = new TimeSignatureMap(p.meter);
    const el = rootRef.current!;
    const meter = el.querySelector('meter')!;
    const readout = el.querySelector('output')!;
    const view = el.querySelector<HTMLElement>('.arrange')!;
    const scope = el.querySelector<HTMLCanvasElement>('.spectrum')?.getContext('2d');
    const bins = new Uint8Array(512),
      wave = new Float32Array(1024);
    let id = 0;

    const frame = () => {
      const e = s.engine,
        b = e.beat;
      el.style.setProperty('--pos', `${b * z}px`);
      el.style.setProperty('--local', `${(b - c.start) * rz}px`);
      const position = map.beatToPosition(b);
      readout.value = `${String(position.bar + 1).padStart(3, '0')} · ${String((position.beat + 1).toFixed(2))}`;

      if (e.playback?.state === 'ended') {
        e.stop();
        s.options({ message: 'Ended' });
      }

      if (s.follow && e.playback?.state === 'playing' && (b * z > view.scrollLeft + view.clientWidth - 210 || b * z < view.scrollLeft)) {
        view.scrollLeft = Math.max(0, b * z - 60);
      }

      const local = (b - c.start) * rz;
      const roll = rollRef.current;

      if (
        roll &&
        s.follow &&
        e.playback?.state === 'playing' &&
        local >= 0 &&
        (local > roll.scrollLeft + roll.clientWidth - 74 || local < roll.scrollLeft)
      ) {
        roll.scrollLeft = Math.max(0, local - 40);
      }

      if (!e.audio.locked) {
        e.meter.getWaveformFloat(wave);
        let peak = 0;

        for (const x of wave) {
          peak = Math.max(peak, Math.abs(x));
        }

        meter.value = peak;
        meter.title = peak >= 1 ? 'Clipping' : `${(20 * Math.log10(Math.max(0.00001, peak))).toFixed(1)} dBFS`;

        if (scope) {
          e.meter.getSpectrum(bins);
          scope.clearRect(0, 0, 220, 90);
          scope.fillStyle = '#65e1cb';

          for (let i = 0; i < 73; i++) {
            scope.fillRect(i * 3, 90, 2, -bins[i * 2] / 3);
          }
        }
      }

      id = requestAnimationFrame(frame);
    };

    frame();

    return () => cancelAnimationFrame(id);
  }, [s, z, rz, p.meter, c.start, s.panel]);

  const reorder = (delta: number) => {
    const i = s.index;
    s.change(d => {
      const [v] = d.tracks.splice(i, 1);
      d.tracks.splice(i + delta, 0, v);
    });
    s.select(i + delta);
  };

  const move = (dx: number, dy: number, resize: boolean) =>
    s.notes(n => {
      if (resize) {
        n.duration = Math.max(s.grid, n.duration + dx);
      } else {
        n.beat = Math.max(0, Math.min(c.length - 0.001, n.beat + dx));
        n.note += dy;
      }
    });
  const editClip = (fn: (clip: typeof c) => void) => s.change(d => fn(d.tracks[s.index].clips[s.ci]));
  const style = { '--ink': s.color, '--beat': `${z}px`, '--bar': `${bar * z}px`, '--step': `${s.grid * z}px` } as CSSProperties;
  const first = s.clip.notes[s.selection[0]];

  return (
    <div className="studio" style={style} ref={rootRef}>
      <div className="strip top">
        <b>Music Studio</b>
        <button
          title="Rename project"
          onClick={() => {
            const name = window.prompt('Project name', p.title);

            if (name) {
              s.change(d => {
                d.title = name;
              }, 'record');
            }
          }}
        >
          Rename
        </button>
        <select aria-label="Project" value="" onChange={e => s.replace(project(Number(e.target.value)))}>
          <option value="" disabled>
            {p.title}
          </option>
          <option value="-1">New project</option>
          <option value="0">Glass canopy · orchestral</option>
          <option value="1">Signal lights · electronic</option>
          <option value="2">Last crossing · game</option>
        </select>
        <FileButton s={s} label="Open" />
        <button onClick={() => void s.local(true).catch(s.report)}>Save</button>
        <button onClick={() => void s.local(false).catch(s.report)}>Reopen</button>
        <button onClick={() => void s.local(false, true).catch(s.report)}>Recover</button>
        <select aria-label="Export" value="" onChange={e => void s.export(e.target.value).catch(s.report)}>
          <option value="" disabled>
            Export
          </option>
          <option value="JSON">Portable JSON</option>
          <option>MIDI</option>
          {p.sourceMidi && <option>Original MIDI</option>}
          <option value="Native">ExoJS + TypeScript</option>
        </select>
        <button disabled={!s.history.past.length} onClick={() => s.undo()}>
          Undo
        </button>
        <button disabled={!s.history.future.length} onClick={() => s.undo(true)}>
          Redo
        </button>
        <span role="status">{s.message}</span>
      </div>
      <div className="strip transport">
        <button className="play" disabled={s.message === 'Preparing samples'} onClick={() => s.toggle()}>
          {s.engine.playback?.state === 'playing' ? 'Ⅱ Pause' : '▶ Play'}
        </button>
        <button onClick={() => s.run({ name: 'playback_control', action: 'stop' })}>■ Stop</button>
        <output />
        {field(
          'BPM',
          p.tempo[0].bpm,
          n =>
            s.change(d => {
              d.tempo = [{ beat: 0, bpm: n }];
            }, 'tempo'),
          20,
          400,
          1,
        )}
        <select
          aria-label="Meter"
          value={`${p.meter[0].numerator}/${p.meter[0].denominator}`}
          onChange={e => {
            if (p.meter.length > 1 && !window.confirm('Replace all meter changes?')) {
              return;
            }

            const [numerator, denominator] = e.target.value.split('/').map(Number);
            s.change(d => {
              d.meter = [{ beat: 0, numerator, denominator }];
            });
          }}
        >
          {['2/4', '3/4', '4/4', '5/4', '6/8', '7/8'].map(m => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <button aria-pressed={p.loop} onClick={() => s.run({ name: 'set_loop', enabled: !p.loop, start: p.start, end: p.end })}>
          ↻ Loop
        </button>
        {field(
          'In',
          p.start,
          n =>
            s.change(d => {
              d.start = n;
            }),
          0,
          4096,
          0.125,
        )}
        {field(
          'Out',
          p.end,
          n =>
            s.change(d => {
              d.end = n;
            }),
          0,
          4096,
          0.125,
        )}
        <button
          aria-pressed={s.engine.click}
          onClick={() => {
            s.metronome();
          }}
        >
          Click
        </button>
        <button
          aria-pressed={!!s.engine.input}
          onClick={() => {
            if (s.engine.input) {
              s.disconnect();
              s.options({ message: 'MIDI off' });
            } else {
              void s.connect().catch(s.report);
            }
          }}
        >
          MIDI
        </button>
        <button
          aria-pressed={s.recording}
          disabled={!s.engine.input}
          onClick={() => {
            s.clearKeys();
            s.options({ recording: !s.recording });
          }}
        >
          ● Rec
        </button>
        <meter min={0} max={1} low={0.8} high={0.98} optimum={0.5} aria-label="Master peak" />
      </div>
      <div className="work">
        <main>
          <div className="strip">
            <h3>Tracks</h3>
            <button onClick={() => s.run({ name: 'create_track', instrument: 'Upright' })}>+ Track</button>
            <button
              onClick={() => {
                const name = window.prompt('Track name', t.name);

                if (name) {
                  s.change(d => {
                    d.tracks[s.index].name = name;
                  });
                }
              }}
            >
              Name
            </button>
            <button
              onClick={() =>
                s.change(d =>
                  d.tracks.push({ ...structuredClone(t), channel: d.tracks.length % 16, color: d.tracks.length % colors.length }),
                )
              }
            >
              Duplicate
            </button>
            <button disabled={p.tracks.length === 1} onClick={() => s.change(d => d.tracks.splice(s.index, 1))}>
              Delete
            </button>
            <button aria-label="Move up" disabled={!s.index} onClick={() => reorder(-1)}>
              ↑
            </button>
            <button aria-label="Move down" disabled={s.index === p.tracks.length - 1} onClick={() => reorder(1)}>
              ↓
            </button>
            <button
              aria-pressed={s.follow}
              onClick={() => {
                s.options({ follow: !s.follow });
              }}
            >
              Follow
            </button>
            {field(
              'Zoom',
              z,
              n => {
                s.options({ zoom: n });
              },
              12,
              160,
              2,
              true,
            )}
          </div>
          <div className="arrange">
            <div style={{ width: 184 + length * z }} className="lanes">
              <div className="lane ruler">
                <strong>ARRANGEMENT</strong>
                <button aria-label="Seek" onClick={e => s.seek((e.clientX - e.currentTarget.getBoundingClientRect().left) / z)}>
                  {range(meterMap.barAt(length) + 1).map(i => (
                    <span key={i} style={{ left: meterMap.positionToBeat({ bar: i, beat: 0 }) * z }}>
                      {i + 1}
                    </span>
                  ))}
                </button>
              </div>
              {Array.from(p.tracks.entries()).map(([i, v]) => (
                <div className="lane" key={v.name + i} style={{ '--tone': colors[v.color] } as CSSProperties}>
                  <div className="head" data-current={i === s.index}>
                    <button onClick={() => s.select(i)}>
                      {i + 1} &nbsp; {v.name}
                    </button>
                    {(['muted', 'solo'] as const).map(k => (
                      <button
                        key={k}
                        aria-label={`${k} ${v.name}`}
                        aria-pressed={v[k]}
                        onClick={() =>
                          s.change(d => {
                            d.tracks[i][k] = !v[k];
                          }, 'mix')
                        }
                      >
                        {k === 'muted' ? 'M' : 'S'}
                      </button>
                    ))}
                  </div>
                  <div className="rail">
                    {Array.from(v.clips.entries()).map(([j, a]) => (
                      <button
                        key={`${a.start}:${j}`}
                        className="clip"
                        aria-pressed={s.index === i && s.ci === j}
                        style={{ left: a.start * z, width: Math.max(5, a.length * z - 2) }}
                        onPointerDown={e => {
                          s.select(i, j);
                          drag(e, z, s.grid, (dx, _, resize) =>
                            s.change(d => {
                              const clip = d.tracks[i].clips[j];

                              if (resize) {
                                clip.length = Math.max(s.grid, a.length + dx);
                              } else {
                                clip.start = Math.max(0, a.start + dx);
                              }
                            }),
                          );
                        }}
                        onClick={() => s.select(i, j)}
                      >
                        {v.instrument} · {j + 1}
                        <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
                          {Array.from(a.notes.slice(0, 600).entries()).map(([k, n]) => (
                            <rect
                              key={`${n.beat}:${k}`}
                              x={(n.beat / a.length) * 100}
                              y={Math.max(0, Math.min(28, 14 + (a.notes[0].note - n.note) * 1.5))}
                              width={(n.duration / a.length) * 100}
                              height="2"
                            />
                          ))}
                        </svg>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <i className="cursor" />
            </div>
          </div>
          <div className="strip">
            <h3 style={{ color: s.color }}>Clip {s.ci + 1}</h3>
            <button onClick={() => s.run({ name: 'create_clip', track: s.index, start: c.start + c.length, length: bar })}>+ Clip</button>
            <button onClick={() => s.change(d => d.tracks[s.index].clips.push({ ...structuredClone(c), start: c.start + c.length }))}>
              Copy clip
            </button>
            <button disabled={t.clips.length === 1} onClick={() => s.change(d => d.tracks[s.index].clips.splice(s.ci, 1))}>
              Delete clip
            </button>
            {field(
              'Start',
              c.start,
              n =>
                editClip(a => {
                  a.start = n;
                }),
              0,
              4096,
              0.125,
            )}
            {field(
              'Length',
              c.length,
              n =>
                editClip(a => {
                  a.length = n;
                }),
              0.125,
              4096,
              0.125,
            )}
          </div>
          <div className="strip">
            <h3>Piano roll</h3>
            <select
              aria-label="Grid"
              value={s.grid}
              onChange={e => {
                s.options({ grid: Number(e.target.value) });
              }}
            >
              {[1, 0.5, 0.25, 0.125].map(n => (
                <option key={n} value={n}>
                  1/{4 / n}
                </option>
              ))}
            </select>
            <button
              onClick={() =>
                s.notes(n => {
                  n.beat = Math.min(Math.max(0, c.length - s.grid), Math.round(n.beat / s.grid) * s.grid);
                })
              }
            >
              Quantize
            </button>
            <button onClick={() => s.notes(n => n.note--)}>−1</button>
            <button onClick={() => s.notes(n => n.note++)}>+1</button>
            <button onClick={() => s.copy()}>Copy</button>
            <button onClick={() => s.paste()}>Paste</button>
            <button onClick={() => s.remove()}>Erase</button>
            {first &&
              field(
                'Velocity',
                first.velocity,
                n =>
                  s.notes(a => {
                    a.velocity = n;
                  }),
                0.01,
                1,
                0.01,
                true,
              )}
          </div>
          <div className="roll" ref={rollRef}>
            <div
              className="sheet"
              style={
                { width: 64 + c.length * rz, '--step': `${s.grid * rz}px`, '--beat': `${rz}px`, '--bar': `${bar * rz}px` } as CSSProperties
              }
            >
              <div className="keys">
                {range(128).map(i => (
                  <button
                    onKeyDown={e => {
                      if (!e.repeat && ['Enter', ' '].includes(e.key)) {
                        void s.engine.down(p, t, 127 - i).catch(s.report);
                      }
                    }}
                    onKeyUp={() => s.engine.up(127 - i)}
                    onBlur={() => s.engine.up(127 - i)}
                    className={[1, 3, 6, 8, 10].includes((127 - i) % 12) ? 'black' : ''}
                    key={i}
                    onPointerDown={e => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      void s.engine.down(p, t, 127 - i).catch(s.report);
                    }}
                    onLostPointerCapture={() => s.engine.up(127 - i)}
                  >
                    {midiToNoteName(127 - i)}
                  </button>
                ))}
              </div>
              <button
                className="paper"
                aria-label="Draw note"
                onClick={e => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const beat = Math.floor((e.clientX - rect.left) / rz / s.grid) * s.grid;
                  const note = 127 - Math.floor((e.clientY - rect.top) / 20);
                  s.run({ name: 'add_note', track: s.index, clip: s.ci, beat, note, duration: s.grid, velocity: 0.8 });
                }}
              />
              {Array.from(c.notes.entries()).map(
                ([i, n]) =>
                  n.beat < c.length && (
                    <button
                      className="note"
                      onClick={e => {
                        if (!e.detail) {
                          s.options({ selection: [i] });
                        }
                      }}
                      key={`${n.beat}:${i}`}
                      title={`${String(midiToNoteName(n.note))} · ${n.velocity}`}
                      aria-label={`Note ${n.note}`}
                      aria-pressed={s.selection.includes(i)}
                      style={{
                        left: 64 + n.beat * rz,
                        width: Math.max(4, Math.min(n.duration, c.length - n.beat) * rz - 1),
                        top: (127 - n.note) * 20,
                        opacity: 0.6 + 0.4 * n.velocity,
                      }}
                      onContextMenu={e => {
                        e.preventDefault();
                        s.options({ selection: [i] });
                        s.remove();
                      }}
                      onPointerDown={e => {
                        if (e.shiftKey) {
                          s.options({ selection: s.selection.includes(i) ? s.selection.filter(k => k !== i) : [...s.selection, i] });
                        } else if (!s.selection.includes(i)) {
                          s.options({ selection: [i] });
                        }

                        s.refresh();
                        drag(e, rz, s.grid, move);
                      }}
                    />
                  ),
              )}
              <i className="cursor" />
            </div>
          </div>
          <footer>Click to draw · Shift selects multiple · Drag right edge to resize · Right-click erases · A W S E D F to play</footer>
        </main>
        {inspector(s)}
      </div>
    </div>
  );
}
