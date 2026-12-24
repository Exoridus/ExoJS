import './studio.css';

import { TimeSignatureMap } from '@codexo/exojs/audio-fx';
import { type CSSProperties, type MouseEvent, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { Action, type Anchor, anchor, clamp, field, FileInput, Icon, Item, pick, Popup } from './controls';
import { Inspector } from './Inspector';
import { category, demos, library, preset, project } from './project';
import { colors, Session } from './session';
import { Arrangement, type Menu, Piano, type Show } from './Timeline';

const dimension = (key: string, fallback: number, min: number, max: number) => {
  try {
    const n = Number(localStorage.getItem(`studio-${key}`));

    return n >= min && n <= max ? n : fallback;
  } catch {
    return fallback;
  }
};

const Split = ({
  name,
  value,
  min,
  max,
  set,
  side = false,
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  set: (v: number) => void;
  side?: boolean;
}) => (
  <input
    type="range"
    className={side ? 'split vertical' : 'split'}
    aria-label={name}
    title={`${name} · Drag or use arrow keys`}
    min={min}
    max={max}
    value={value}
    onChange={e => set(e.target.valueAsNumber)}
    onPointerDown={e => {
      e.preventDefault();
      const node = e.currentTarget;
      node.focus();
      node.setPointerCapture(e.pointerId);
      const height = node.parentElement!.clientHeight;
      const move = (event: globalThis.PointerEvent) =>
        set(clamp(Math.round(value + (side ? e.clientX - event.clientX : (100 * (event.clientY - e.clientY)) / height)), min, max));
      node.addEventListener('pointermove', move);
      node.addEventListener('lostpointercapture', () => node.removeEventListener('pointermove', move), { once: true });
    }}
  />
);

const Title = ({ name, label, set }: { name: string; label: string; set: (v: string) => void }) => (
  <input
    className="title"
    key={name}
    aria-label={label}
    title={`Rename ${label.toLowerCase()}`}
    defaultValue={name}
    maxLength={128}
    onFocus={e => e.target.select()}
    onBlur={e => {
      const v = e.target.value.trim();

      if (v && v !== name) {
        set(v);
      } else {
        e.target.value = name;
      }
    }}
    onKeyDown={e => {
      if (e.key === 'Escape') {
        e.currentTarget.value = name;
        e.currentTarget.blur();
      } else if (e.key === 'Enter') {
        e.currentTarget.blur();
      }
    }}
  />
);

const Browser = ({ s, add }: { s: Session; add: (name: string) => void }) => {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('All');
  const results = library.filter(
    n => (group === 'All' || group === category(n)) && `${n} ${category(n)}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  useEffect(() => () => s.engine.cancelPreview(), [s]);

  return (
    <>
      <h3>New instrument track</h3>
      <div className="row library-filter">
        <input
          type="search"
          aria-label="Find instrument"
          placeholder="Search sounds"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        <select aria-label="Instrument family" value={group} onChange={e => setGroup(e.target.value)}>
          {Array.from(new Set(['All', ...library.map(category)]), n => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </div>
      {!results.length && <p>No matching instruments</p>}
      {results.map(n => {
        const regions = preset(n);
        const r = regions.find(z => z.rootNote >= 60 && z.velocityRange[1] === 1) ?? regions.at(-1)!;

        return (
          <div key={n} className="row library-sound">
            <Action icon="play" label={`Preview ${n}`} onClick={() => void s.engine.audition(s.read(), r).catch(s.report)} />
            <Item icon="plus" label={n} shortcut={category(n) === 'Classic' ? 'Classic' : `${regions.length} samples`} run={() => add(n)} />
          </div>
        );
      })}
    </>
  );
};

const Options = ({ s, name, close }: { s: Session; name: Menu; close: () => void }) => {
  const p = s.read(),
    t = s.track,
    c = s.clip,
    i = s.index,
    j = s.ci;
  const nextStart = Math.max(...t.clips.map(v => v.start + v.length));
  const bar = (p.meter[0].numerator * 4) / p.meter[0].denominator;

  const add = (instrument: string) => {
    s.run({ name: 'create_track', instrument });

    if (s.read().tracks.length > p.tracks.length) {
      s.select(p.tracks.length);
    }
  };

  const reorder = (delta: number) => {
    s.change(d => {
      const [v] = d.tracks.splice(i, 1);
      d.tracks.splice(i + delta, 0, v);
    });
    s.select(i + delta, j);
  };

  const run = (fn: () => void) => () => {
    close();
    fn();
  };

  const first = c.notes[s.selection[0]];
  const edit = (
    <>
      <Item icon="copy" label="Copy notes" shortcut="Ctrl C" disabled={!first} run={run(() => s.copy())} />
      <Item icon="roll" label="Paste notes" shortcut="Ctrl V" disabled={!s.clipboard.length} run={run(() => s.paste())} />
      <Item icon="cursor" label="Select all notes" shortcut="Ctrl A" run={run(() => s.options({ selection: c.notes.map((_, k) => k) }))} />
      <Item icon="quantize" label="Quantize selection" shortcut="Q" disabled={!first} run={run(() => s.quantize())} />
      <Item icon="up" label="Transpose up" disabled={!first} run={run(() => s.notes(n => n.note++))} />
      <Item icon="down" label="Transpose down" disabled={!first} run={run(() => s.notes(n => n.note--))} />
      <Item icon="remove" label="Delete notes" shortcut="Del" disabled={!first} run={run(() => s.remove())} />
    </>
  );

  switch (name) {
    case 'Project':
      return (
        <>
          <h3>Project</h3>
          <Item icon="plus" label="New project" run={run(() => s.replace(project()))} />
          <Item icon="open" label="Open project or MIDI" shortcut="Ctrl O" run={run(() => pick('Open'))} />
          <Item icon="save" label="Save" shortcut="Ctrl S" run={run(() => void s.local(true).catch(s.report))} />
          <Item icon="open" label="Reopen" run={run(() => void s.local(false).catch(s.report))} />
          <Item icon="undo" label="Recover autosave" run={run(() => void s.local(false, true).catch(s.report))} />
          <hr />
          <h3>Reference score</h3>
          {demos.map(({ title, genre }, k) => (
            <Item key={title} icon="note" label={title} shortcut={genre} run={run(() => s.replace(project(k)))} />
          ))}
        </>
      );
    case 'Export':
      return (
        <>
          <h3>Export</h3>
          {['Native', 'JSON', 'MIDI', ...(p.sourceMidi ? ['Original MIDI'] : [])].map((kind, k) => (
            <Item
              key={kind}
              icon={k === 0 ? 'game' : 'export'}
              label={['ExoJS + TypeScript', 'Project JSON', 'MIDI file', 'Original MIDI'][k]}
              run={run(() => void s.export(kind).catch(s.report))}
            />
          ))}
          <p>The ExoJS ZIP includes samples, instruments, sequences and a playable example.</p>
        </>
      );
    case 'Loop':
      return (
        <>
          <h3>Loop in quarter notes</h3>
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
          <p>Drag on the arrangement ruler to set the loop.</p>
        </>
      );
    case 'Add track':
      return <Browser s={s} add={n => run(() => add(n))()} />;
    case 'Track':
      return (
        <>
          <h3>Track name</h3>
          <Title
            name={t.name}
            label="Track name"
            set={v =>
              s.change(d => {
                d.tracks[i].name = v;
              })
            }
          />
          <div className="swatches">
            {colors.map((color, k) => (
              <button
                key={color}
                aria-label={`Color ${k + 1}`}
                aria-pressed={t.color === k}
                style={{ background: color }}
                onClick={() =>
                  s.change(d => {
                    d.tracks[i].color = k;
                  }, 'record')
                }
              />
            ))}
          </div>
          <Item
            icon="plus"
            label="New clip"
            run={run(() => {
              s.run({ name: 'create_clip', track: i, start: nextStart, length: bar });

              if (s.track.clips.length > t.clips.length) {
                s.select(i, t.clips.length);
              }
            })}
          />
          <Item
            icon="copy"
            label="Duplicate track"
            disabled={p.tracks.length >= 32}
            run={run(() => {
              s.change(d =>
                d.tracks.push({ ...structuredClone(t), channel: d.tracks.length % 16, color: d.tracks.length % colors.length }),
              );

              if (s.read().tracks.length > p.tracks.length) {
                s.select(p.tracks.length, j);
              }
            })}
          />
          <Item icon="up" label="Move track up" disabled={!i} run={run(() => reorder(-1))} />
          <Item icon="down" label="Move track down" disabled={i === p.tracks.length - 1} run={run(() => reorder(1))} />
          <Item icon="remove" label="Delete track" disabled={p.tracks.length === 1} run={run(() => s.change(d => d.tracks.splice(i, 1)))} />
        </>
      );
    case 'Clip':
      return (
        <>
          <h3>
            {t.name} · Clip {j + 1}
          </h3>
          {field(
            'Start',
            c.start,
            n =>
              s.change(d => {
                d.tracks[i].clips[j].start = n;
              }),
            0,
            4096,
            0.125,
          )}
          {field(
            'Length',
            c.length,
            n =>
              s.change(d => {
                d.tracks[i].clips[j].length = n;
              }),
            0.001,
            4096,
            0.125,
          )}
          <hr />
          <Item
            icon="plus"
            label="New clip"
            run={run(() => {
              s.run({ name: 'create_clip', track: i, start: nextStart, length: bar });

              if (s.track.clips.length > t.clips.length) {
                s.select(i, t.clips.length);
              }
            })}
          />
          <Item
            icon="copy"
            label="Duplicate clip"
            run={run(() => {
              s.change(d => d.tracks[i].clips.push({ ...structuredClone(c), start: nextStart }));

              if (s.track.clips.length > t.clips.length) {
                s.select(i, t.clips.length);
              }
            })}
          />
          <Item
            icon="loop"
            label="Loop this clip"
            run={run(() => s.run({ name: 'set_loop', start: c.start, end: c.start + c.length, enabled: true }))}
          />
          <Item
            icon="remove"
            label="Delete clip"
            disabled={t.clips.length === 1}
            run={run(() => {
              s.change(d => d.tracks[i].clips.splice(j, 1));

              if (s.track.clips.length < t.clips.length) {
                s.select(i, s.ci);
              }
            })}
          />
        </>
      );
    case 'Notes':
      return (
        <>
          <h3>{s.selection.length} notes selected</h3>
          {first &&
            field(
              'Velocity',
              first.velocity,
              n =>
                s.notes(v => {
                  v.velocity = n;
                }),
              0.000001,
              1,
              0.01,
            )}
          {edit}
        </>
      );
    case 'Shortcuts':
      return (
        <>
          <h3>Keyboard &amp; gestures</h3>
          {[
            ['Play / pause', 'Space'],
            ['Undo / redo', 'Ctrl Z / Ctrl Y'],
            ['Select notes', 'Shift + click'],
            ['Box select', 'Shift + drag'],
            ['Move note', 'Arrows'],
            ['Resize note', 'Shift + ↔'],
            ['Quantize', 'Q'],
            ['Copy / paste', 'Ctrl C / V'],
            ['Duplicate clip', 'Alt + drag'],
            ['Set loop', 'Drag ruler'],
            ['Audition', 'A W S E D F …'],
            ['Rename track', 'Double-click'],
            ['Close menu', 'Esc'],
          ].map(([key, v]) => (
            <p className="hint" key={key}>
              {key}
              <kbd>{v}</kbd>
            </p>
          ))}
        </>
      );
  }
};

export default function Studio() {
  const [s] = useState(() => new Session());
  useSyncExternalStore(s.subscribe, s.snapshot);
  const p = s.read(),
    c = s.clip,
    z = s.zoom,
    rz = s.rollZoom;
  const rootRef = useRef<HTMLDivElement>(null),
    rollRef = useRef<HTMLDivElement>(null);
  const [pop, setPop] = useState<{ name: Menu; at: Anchor }>();
  const [inspect, setInspect] = useState(() => innerWidth > 850);
  const [wide, setWide] = useState(false),
    [focus, setFocus] = useState(false);
  const [split, setSplit] = useState(() => dimension('rows', 40, 20, 75)),
    [width, setWidth] = useState(() => dimension('side', 326, 300, 610));
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem('studio-rows', String(split));
        localStorage.setItem('studio-side', String(width));
      } catch {
        return;
      }
    }, 180);

    return () => clearTimeout(timer);
  }, [split, width]);
  const [hidden, setHidden] = useState('');
  const close = useCallback(() => setPop(undefined), []);

  const show: Show = (name, e: MouseEvent<HTMLElement>) => {
    e.preventDefault();
    const context = e.type === 'contextmenu' && (e.clientX || e.clientY);
    const target = e.currentTarget.matches('.head')
      ? (e.currentTarget.querySelector<HTMLElement>('.track-name') ?? e.currentTarget)
      : e.currentTarget;
    const at = context ? anchor(target, e.clientX, e.clientY) : anchor(target);
    setPop(old => (old?.at.target === at.target && old.name === name && !context ? undefined : { name, at }));
  };

  useEffect(() => s.mount(), [s]);
  useEffect(() => {
    const screen = matchMedia('(max-width: 850px)');

    const adapt = () => {
      setInspect(!screen.matches);
      setWide(false);
    };

    screen.addEventListener('change', adapt);

    return () => screen.removeEventListener('change', adapt);
  }, []);
  useEffect(() => {
    const root = rootRef.current!;
    const viewport = root.querySelector<HTMLElement>('.editors')!;
    let lastWidth = 0;
    let pending = 0;
    const resize = new ResizeObserver(() => {
      if (lastWidth === viewport.clientWidth) {
        return;
      }

      lastWidth = viewport.clientWidth;
      const a = viewport.querySelector<HTMLElement>('.arrange')!;
      const r = rollRef.current!;
      const track = a.querySelector<HTMLElement>('.ruler strong')!;
      const keys = r.querySelector<HTMLElement>('.keys')!;
      const options: Partial<Pick<Session, 'fitZoom' | 'fitRoll'>> = {};

      if (a.clientWidth) {
        options.fitZoom = clamp(Math.floor((a.clientWidth - track.offsetWidth) / Math.max(16, p.end)), 12, 160);
      }

      if (r.clientWidth) {
        options.fitRoll = clamp(Math.floor((r.clientWidth - keys.offsetWidth) / 8), 40, 240);
      }

      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => s.options(options));
    });
    resize.observe(viewport);

    return () => {
      resize.disconnect();
      cancelAnimationFrame(pending);
    };
  }, [p.end, s]);
  useEffect(() => {
    const esc = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }

      if (pop) {
        close();
        pop.at.target.focus({ preventScroll: true });
      } else if (innerWidth <= 850 && inspect) {
        setInspect(false);
      } else if (wide) {
        setWide(false);
      } else {
        setFocus(false);
      }
    };

    window.addEventListener('keydown', esc);

    return () => window.removeEventListener('keydown', esc);
  }, [inspect, wide, pop, close]);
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
      el.style.setProperty('--local', b >= c.start && b <= c.start + c.length ? `${(b - c.start) * rz}px` : '-5px');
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
        meter.dataset.clip = String(peak >= 1);
        meter.title = peak >= 1 ? 'Clipping' : `${(20 * Math.log10(Math.max(0.00001, peak))).toFixed(1)} dBFS`;

        if (scope) {
          e.meter.getSpectrum(bins);
          scope.clearRect(0, 0, 220, 90);
          scope.fillStyle = getComputedStyle(scope.canvas).color;

          for (let i = 0; i < 73; i++) {
            scope.fillRect(i * 3, 90, 2, -bins[i * 2] / 3);
          }
        }
      }

      id = requestAnimationFrame(frame);
    };

    frame();

    return () => cancelAnimationFrame(id);
  }, [s, z, rz, p.meter, c.start, c.length, s.panel, inspect]);

  const toggle = () => setInspect(!inspect);
  const playing = s.engine.playback?.state === 'playing';
  const signature = `${String(p.meter[0].numerator)}/${String(p.meter[0].denominator)}`;

  return (
    <div
      ref={rootRef}
      onPointerDownCapture={e => {
        // Finish the old field before a clip's pointerdown switches the selected track.
        const input = document.activeElement;

        if (input instanceof HTMLInputElement && input.type !== 'range' && input !== e.target && e.currentTarget.contains(input)) {
          input.blur();
        }
      }}
      className="studio"
      data-focus={focus}
      data-inspect={inspect}
      data-wide={wide}
      style={{ '--tone': s.color, '--split': `${split}%`, '--inspector': `${width}px` } as CSSProperties}
    >
      {['Open', 'Layer', 'Sample / SFZ'].map(label => (
        <FileInput s={s} key={label} label={label} />
      ))}
      <div className="transport">
        <div className="project row">
          <button
            className="project-menu"
            aria-label="Project"
            title="Project menu"
            aria-expanded={pop?.name === 'Project'}
            onClick={e => show('Project', e)}
          >
            <Icon name="menu" />
          </button>
          <Title
            name={p.title}
            label="Project name"
            set={v =>
              s.change(d => {
                d.title = v;
              }, 'record')
            }
          />
          <Action icon="undo" label="Undo" title="Undo (Ctrl Z)" disabled={!s.history.past.length} onClick={() => s.undo()} />
          <Action icon="redo" label="Redo" title="Redo (Ctrl Shift Z)" disabled={!s.history.future.length} onClick={() => s.undo(true)} />
        </div>
        <div className="player row">
          <Action icon="stop" label="Stop" onClick={() => s.run({ name: 'playback_control', action: 'stop' })} />
          <Action
            className="play"
            icon={playing ? 'pause' : 'play'}
            label={playing ? 'Pause' : 'Play'}
            title="Play / pause (Space)"
            disabled={s.message === 'Preparing samples'}
            onClick={() => s.toggle()}
          />
          <Action
            className="record"
            icon="rec"
            label="Record"
            aria-pressed={s.recording}
            title={s.engine.input ? 'Arm MIDI recording' : 'Connect MIDI to record'}
            disabled={!s.engine.input}
            onClick={() => {
              s.clearKeys();
              s.options({ recording: !s.recording });
            }}
          />
          <div className="clock">
            <output aria-label="Bar and beat" aria-live="off" />
            {field(
              'BPM',
              p.tempo[0].bpm,
              n =>
                (p.tempo.length === 1 || window.confirm('Replace all tempo changes?')) &&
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
              {[...new Set([signature, '2/4', '3/4', '4/4', '5/4', '6/8', '7/8'])].map(m => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </div>
          <div className="loop-controls">
            <Action
              icon="loop"
              label="Loop"
              aria-pressed={p.loop}
              onClick={() => s.run({ name: 'set_loop', enabled: !p.loop, start: p.start, end: p.end })}
            />
            <Action label="Loop range" icon="down" onClick={e => show('Loop', e)} />
          </div>
          <Action icon="click" aria-pressed={s.engine.click} label="Metronome" onClick={() => s.metronome()} />
        </div>
        <div className="global row">
          <button
            className="midi"
            aria-pressed={!!s.engine.input}
            title={s.engine.input?.name ?? 'Connect a MIDI input'}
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
          <meter min={0} max={1} low={0.8} high={0.98} optimum={0.5} aria-label="Master peak" />
          <button
            className="export"
            title="Export project"
            aria-label="Export"
            aria-expanded={pop?.name === 'Export'}
            onClick={e => show('Export', e)}
          >
            <Icon name="export" />
            <span>Export</span>
          </button>
          <Action icon="panel" label="Inspector" aria-pressed={inspect} onClick={toggle} />
          <Action icon={focus ? 'shrink' : 'expand'} label={focus ? 'Exit focus mode' : 'Focus mode'} onClick={() => setFocus(!focus)} />
        </div>
      </div>
      <div className="work">
        <div className="editors" data-hidden={hidden}>
          <Arrangement s={s} show={show} collapsed={hidden === 'arrange'} toggle={() => setHidden(hidden === 'arrange' ? '' : 'arrange')} />
          <Split name="Resize arrangement" min={20} max={75} value={split} set={setSplit} />
          <Piano
            s={s}
            show={show}
            rollRef={rollRef}
            collapsed={hidden === 'piano'}
            toggle={() => setHidden(hidden === 'piano' ? '' : 'piano')}
          />
        </div>
        {inspect && (
          <>
            <Split
              side
              name="Resize inspector"
              min={300}
              max={610}
              value={width}
              set={n => {
                setWide(false);
                setWidth(n);
              }}
            />
            <Inspector s={s} toggle={toggle} wide={wide} expand={() => setWide(!wide)} />
          </>
        )}
      </div>
      <div className="status">
        <span role="status" data-error={s.message === s.lastError} title={s.message}>
          {s.message}
        </span>
        <div className="grow" />
        <small>{s.saved === p ? 'Saved locally' : !!s.history.past.length && 'Unsaved edits'}</small>
        <span>{s.selection.length ? `${s.selection.length} selected` : `${c.notes.length} notes`}</span>
        <button onClick={e => show('Shortcuts', e)}>
          <Icon name="key" />
          Shortcuts
        </button>
      </div>
      {pop && (
        <Popup at={pop.at} label={pop.name} close={close}>
          <Options
            s={s}
            name={pop.name}
            close={() => {
              close();
              pop.at.target.focus({ preventScroll: true });
            }}
          />
        </Popup>
      )}
    </div>
  );
}
