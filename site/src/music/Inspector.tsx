import { midiToNoteName, TimeSignatureMap } from '@codexo/exojs/audio-fx';
import { type CSSProperties, useEffect, useRef, useState } from 'react';

import { Action, field, Icon, MuteSolo, pick, Pitch } from './controls';
import { category, library, preset, type Region, type Track } from './project';
import { colors, type Session } from './session';

const Wave = ({ s, sample }: { s: Session; sample: string }) => {
  const ref = useRef<SVGPathElement>(null);
  const data = s.read().samples;
  useEffect(() => {
    let active = true;
    void s.engine
      .sound(s.read(), sample)
      .then(sound => {
        const shape = ref.current;
        const pcm = sound.audioBuffer?.getChannelData(0);

        if (!active || !shape || !pcm) {
          return;
        }

        let path = '';

        for (let i = 0; i < 480; i++) {
          let peak = 0;

          for (let j = Math.floor((i * pcm.length) / 480); j < ((i + 1) * pcm.length) / 480; j++) {
            peak = Math.max(peak, Math.abs(pcm[j]));
          }

          peak = Math.sqrt(peak);
          path += `M${i} ${60 - peak * 58}v${peak * 116 + 1}`;
        }

        shape.setAttribute('d', path);
      })
      .catch(s.report);

    return () => {
      active = false;
    };
  }, [s, sample, data]);

  return (
    <button
      className="wave"
      aria-label="Audition root note"
      title="Hold to audition root note"
      onKeyDown={e => {
        if (!e.repeat && ['Enter', ' '].includes(e.key)) {
          void s.engine.down(s.read(), s.track, s.region.rootNote, s.region.velocityRange[1]).catch(s.report);
        }
      }}
      onKeyUp={() => s.engine.up(s.region.rootNote)}
      onBlur={() => s.engine.up(s.region.rootNote)}
      onPointerDown={e => {
        e.currentTarget.setPointerCapture(e.pointerId);
        void s.engine.down(s.read(), s.track, s.region.rootNote, s.region.velocityRange[1]).catch(s.report);
      }}
      onLostPointerCapture={() => s.engine.up(s.region.rootNote)}
    >
      <svg aria-label="Sample waveform" viewBox="0 0 480 120" preserveAspectRatio="none">
        <path ref={ref} stroke="currentColor" strokeWidth="1.25" />
      </svg>
    </button>
  );
};

const Envelope = ({ region: r, patch }: { region: Region; patch: (data: Partial<Region>) => void }) => {
  const env = r.envelope;
  const scale = 172 / Math.max(0.25, env.attack + env.decay + env.release);
  const a = 10 + env.attack * scale,
    b = a + env.decay * scale,
    h = 65 - env.sustainLevel * 56,
    c = b + 64,
    d = c + env.release * scale;
  const line = `M10 65 L${a} 9 ${b} ${h} ${c} ${h} ${d} 65`;

  return (
    <section>
      <h3>Amplitude envelope</h3>
      <svg className="envelope" aria-label="ADSR envelope" role="img" viewBox="0 0 256 74" preserveAspectRatio="none">
        <path d="M10 9H246M10 37H246M10 65H246" stroke="var(--line)" strokeDasharray="3 3" />
        <path d={`${line}Z`} fill="currentColor" opacity=".12" />
        <path d={line} fill="none" stroke="currentColor" strokeWidth="1.7" />
        {[
          [a, 9],
          [b, h],
          [c, h],
          [d, 65],
        ].map(([x, y], i) => (
          <circle cx={x} cy={y} r={2.7} key={['attack', 'decay', 'sustain', 'release'][i]} fill="currentColor" />
        ))}
      </svg>
      <div className="stages">
        {(['attack', 'decay', 'sustainLevel', 'release'] as const).map((k, i) => {
          const level = i === 2,
            unit = level ? 100 : 1000;

          return (
            <div key={k}>
              {field(
                ['Attack', 'Decay', 'Sustain', 'Release'][i],
                Number((env[k] * unit).toFixed(3)),
                n => patch({ envelope: { ...env, [k]: n / unit } }),
                0,
                level ? 100 : 600000,
                0.1,
              )}
              <small>{level ? '%' : 'ms'}</small>
            </div>
          );
        })}
      </div>
    </section>
  );
};

const Instrument = ({ s }: { s: Session }) => {
  const t = s.track,
    r = s.region;
  const bank = library.includes(t.instrument) && category(t.instrument) !== 'Classic';
  const full = bank ? preset(t.instrument) : [];
  const lite = bank ? preset(t.instrument, true) : [];
  const matches = (regions: Region[]) => regions.length === t.regions.length && regions.every((z, i) => z.sample === t.regions[i].sample);
  const reduced = matches(lite) ? 'Lite' : 'Custom';
  const quality = matches(full) ? 'Full' : reduced;
  const patch = (data: Partial<Region>) => s.change(d => Object.assign(d.tracks[s.index].regions[s.ri], data));
  const update = (data: Partial<Track>) => s.change(d => Object.assign(d.tracks[s.index], data));

  return (
    <>
      <section>
        <div className="identity">
          <Icon name="wave" />
          <div>
            <h3>Instrument</h3>
            <select
              aria-label="Preset"
              value={t.instrument}
              onChange={e => {
                s.options({ ri: 0 });
                s.run({ name: 'assign_instrument', track: s.index, instrument: e.target.value });
              }}
            >
              {!library.includes(t.instrument) && <option>{t.instrument}</option>}
              {Array.from(new Set(library.map(category)), group => (
                <optgroup key={group} label={group}>
                  {library
                    .filter(name => category(name) === group)
                    .map(name => (
                      <option key={name}>{name}</option>
                    ))}
                </optgroup>
              ))}
            </select>
          </div>
          <Action icon="open" label="Import sample or SFZ" onClick={() => pick('Sample / SFZ')} />
        </div>
        {bank && (
          <div className="row">
            <small>
              {category(t.instrument)} · {t.regions.length} samples
            </small>
            <select
              aria-label="Sample quality"
              value={quality}
              onChange={e => {
                if (!window.confirm('Replace current sample mappings with the selected preset quality?')) {
                  return;
                }

                s.options({ ri: 0 });
                update({ regions: preset(t.instrument, e.target.value === 'Lite') });
              }}
            >
              {quality === 'Custom' && <option disabled>Custom</option>}
              <option>Full</option>
              {lite.length < full.length && <option>Lite</option>}
            </select>
          </div>
        )}
        {t.regions.some(z => z.sample.startsWith('grand-')) && (
          <small>
            Salamander Grand Piano v3 · Alexander Holm ·{' '}
            <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">
              CC BY 3.0
            </a>{' '}
            ·{' '}
            <a href="https://sfzinstruments.github.io/pianos/salamander/" target="_blank" rel="noreferrer">
              Source
            </a>{' '}
            · edited samples
          </small>
        )}
        <div className="sample">
          <Wave s={s} sample={r.sample} />
          <span>
            <Icon name="play" />
            {r.sample}
          </span>
        </div>
        <div className="row">
          <select
            aria-label="Region"
            value={s.ri}
            onChange={e => {
              s.options({ ri: Number(e.target.value) });
            }}
          >
            {Array.from(t.regions.entries()).map(([i, v]) => (
              <option key={v.sample + i} value={i}>
                Layer {i + 1} · {midiToNoteName(v.rootNote)} / {v.sample}
              </option>
            ))}
          </select>
          <Action label="Add sample layer" icon="plus" onClick={() => pick('Layer')} />
          <Action
            label="Remove layer"
            icon="remove"
            disabled={t.regions.length === 1}
            onClick={() => update({ regions: t.regions.filter((_, i) => i !== s.ri) })}
          />
        </div>
        <div className="segments">
          {['Sustain', 'One shot', 'Loop'].map((name, i) => (
            <button
              key={name}
              aria-label={i === 2 ? 'Loop sample' : name}
              aria-pressed={(r.loop ? 2 : Number(r.oneShot)) === i}
              onClick={() => patch({ oneShot: i === 1, loop: i === 2 ? (r.loop ?? [0, 0.1]) : undefined })}
            >
              {name}
            </button>
          ))}
        </div>
        {r.loop && (
          <div className="pair">
            {field('Start s', r.loop[0], n => patch({ loop: [n, r.loop![1]] }), 0, 600, 0.001)}
            {field('End s', r.loop[1], n => patch({ loop: [r.loop![0], n] }), 0, 600, 0.001)}
          </div>
        )}
      </section>
      <section>
        <h3>Mapping</h3>
        <div className="pair">
          <Pitch name="Root" value={r.rootNote} set={rootNote => patch({ rootNote })} />
          {field('Cents', r.tune, n => patch({ tune: n }), -1200, 1200, 1)}
          <Pitch name="Low" value={r.keyRange[0]} set={n => patch({ keyRange: [n, r.keyRange[1]] })} />
          <Pitch name="High" value={r.keyRange[1]} set={n => patch({ keyRange: [r.keyRange[0], n] })} />
        </div>
        <div className="keymap" aria-hidden="true">
          {Array.from({ length: 128 }, (_, i) => (
            <i
              key={i}
              data-active={i >= r.keyRange[0] && i <= r.keyRange[1]}
              data-black={[1, 3, 6, 8, 10].includes(i % 12)}
              data-root={i === r.rootNote}
            />
          ))}
        </div>
      </section>
      <Envelope region={r} patch={patch} />
      <details>
        <summary>Voice &amp; tuning</summary>
        <div className="pair">
          {field('Vel min', r.velocityRange[0], n => patch({ velocityRange: [n, r.velocityRange[1]] }))}
          {field('Vel max', r.velocityRange[1], n => patch({ velocityRange: [r.velocityRange[0], n] }))}
          {field('Gain', r.gain, n => patch({ gain: n }))}
          {field('Pan', r.pan, n => patch({ pan: n }), -1)}
          {field('Pitch', r.transpose, n => patch({ transpose: n }), -127, 127, 1)}
          {field('Voices', t.maxVoices, n => update({ maxVoices: n }), 1, 128, 1)}
        </div>
      </details>
      <details>
        <summary>MIDI settings</summary>
        <div className="pair">
          {field('Channel', t.channel + 1, n => update({ channel: n - 1 }), 1, 16, 1)}
          {field('Program', t.program, n => update({ program: n }), 0, 127, 1)}
        </div>
      </details>
    </>
  );
};

const Mixer = ({ s }: { s: Session }) => {
  const p = s.read();

  return (
    <>
      <section className="master">
        <h3>Master output</h3>
        <canvas width={220} height={90} aria-label="Master spectrum" className="spectrum" />
        <div className="row">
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
          <b>{Math.round(p.master * 100)}%</b>
        </div>
        <div className="row">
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
          <b>{Math.round(p.pan * 100)}</b>
        </div>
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
      </section>
      <section>
        <h3>Channels</h3>
        <div className="channels">
          {Array.from(p.tracks.entries()).map(([i, t]) => (
            <div className="channel" key={i} style={{ '--tone': colors[t.color] } as CSSProperties}>
              <button title={t.name} aria-pressed={i === s.index} onClick={() => s.select(i)}>
                {t.name}
              </button>
              <div className="row">
                <MuteSolo s={s} index={i} />
              </div>
              <input
                aria-label={`${t.name} pan`}
                title={`Pan ${Math.round(t.pan * 100)}`}
                type="range"
                min={-1}
                max={1}
                step={0.01}
                value={t.pan}
                onChange={e =>
                  s.change(d => {
                    d.tracks[i].pan = e.target.valueAsNumber;
                  })
                }
              />
              <small>{t.pan === 0 ? 'Center' : (t.pan < 0 ? 'L ' : 'R ') + Math.round(Math.abs(t.pan) * 100)}</small>
              <input
                className="fader"
                aria-label={`${t.name} volume`}
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={t.volume}
                onChange={e =>
                  s.change(d => {
                    d.tracks[i].volume = e.target.valueAsNumber;
                  }, 'mix')
                }
              />
              <b>{Math.round(t.volume * 100)}%</b>
            </div>
          ))}
        </div>
      </section>
    </>
  );
};

const Game = ({ s }: { s: Session }) => {
  const p = s.read(),
    states = ['Exploration', 'Combat', 'Boss'],
    map = new TimeSignatureMap(p.meter);
  const [marker, setMarker] = useState('');

  return (
    <>
      <section>
        <h3>Adaptive preview</h3>
        <label>
          Transition
          <select
            aria-label="Transition"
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
        <p>Play, then cue a state. Layers fade over one beat.</p>
        {states.map((name, i) => (
          <button
            className="state"
            aria-label={name}
            key={name}
            disabled={s.engine.playback?.state !== 'playing'}
            onClick={() => {
              p.tracks.forEach((v, j) =>
                s.engine.playback?.setTrackMute(j, v.muted || v.intensity > i, { division: p.division, fadeBeats: 1 }),
              );
              s.options({ message: `${name} · next ${p.division}` });
            }}
          >
            <Icon name="play" />
            {name}
            <span>
              {Array.from(p.tracks.entries()).map(([j, v]) => (
                <i key={j} title={v.name} style={{ background: v.muted || v.intensity > i ? 'var(--line)' : colors[v.color] }} />
              ))}
            </span>
          </button>
        ))}
      </section>
      <section>
        <h3>Layer enters at</h3>
        {Array.from(p.tracks.entries()).map(([i, v]) => (
          <label className="threshold" key={i}>
            <span>{v.name}</span>
            <select
              aria-label={`${v.name} intensity`}
              value={v.intensity}
              onChange={e =>
                s.change(d => {
                  d.tracks[i].intensity = Number(e.target.value);
                }, 'record')
              }
            >
              {states.map((name, j) => (
                <option key={name} value={j}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
      </section>
      <section>
        <h3>Sections</h3>
        {Array.from(p.markers.entries()).map(([i, m]) => (
          <button className="item" key={m.name + i} onClick={() => s.seek(m.beat)}>
            <Icon name="marker" />
            {m.name}
            <kbd>Bar {String(map.barAt(m.beat) + 1)}</kbd>
          </button>
        ))}
        <form
          className="row"
          onSubmit={e => {
            e.preventDefault();

            if (marker.trim()) {
              s.change(d => d.markers.push({ name: marker.trim(), beat: s.engine.beat }), 'record');
              setMarker('');
            }
          }}
        >
          <input
            aria-label="Section name"
            maxLength={128}
            value={marker}
            onChange={e => setMarker(e.target.value)}
            placeholder="Section at playhead"
          />
          <Action type="submit" icon="plus" label="Add section" />
        </form>
      </section>
      <section>
        <button className="item" onClick={() => void s.export('Native').catch(s.report)}>
          <Icon name="export" />
          Export ExoJS + TypeScript
        </button>
      </section>
    </>
  );
};

export const Inspector = ({ s, toggle, wide, expand }: { s: Session; toggle: () => void; wide: boolean; expand: () => void }) => (
  <aside aria-label="Inspector">
    <div className="tabs">
      {['Instrument', 'Mixer', 'Game'].map((name, i) => (
        <button
          key={name}
          aria-pressed={s.panel === name}
          onClick={() => {
            s.options({ panel: name });
          }}
        >
          <Icon name={(['wave', 'mix', 'game'] as const)[i]} />
          {name}
        </button>
      ))}
      <Action
        className="widen"
        label={wide ? 'Restore inspector' : 'Expand inspector'}
        icon={wide ? 'shrink' : 'expand'}
        onClick={expand}
      />
      <Action className="dismiss" icon="close" label="Close inspector" onClick={toggle} />
    </div>
    <div className="details" key={s.panel}>
      {s.panel === 'Mixer' && <Mixer s={s} />}
      {s.panel === 'Game' && <Game s={s} />}
      {s.panel === 'Instrument' && <Instrument s={s} />}
    </div>
  </aside>
);
