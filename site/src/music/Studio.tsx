import './studio.css';

import { TimeSignatureMap } from '@codexo/exojs/audio-fx';
import {
  type CSSProperties,
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { Action, type Anchor, anchor, clamp, field, FileInput, Icon, Item, pick, Popup, shortcut } from './controls';
import { type Slice, slice } from './editing';
import { Inspector } from './Inspector';
import { category, demos, library, preset, project } from './project';
import { colors, Session } from './session';
import { Arrangement, type Menu, Piano, type SharedTimeline, type Show } from './Timeline';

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

const Automation = ({ s }: { s: Session }) => {
  const t = s.track,
    p = s.read();
  const [beat, setBeat] = useState(() => Math.round(s.engine.beat / s.grid) * s.grid);
  const point = t.controls
    .slice()
    .reverse()
    .find(v => v.beat === beat && v.expression !== undefined);
  const tempo = p.tempo
    .slice()
    .reverse()
    .find(v => v.beat <= beat);
  const [value, setValue] = useState(point?.expression ?? 0.8);
  const [transition, setTransition] = useState(point?.transition ?? 0);
  const [bpm, setBpm] = useState(tempo?.bpm ?? p.tempo[0].bpm);

  const choose = (at: number) => {
    setBeat(at);
    const v = t.controls
      .slice()
      .reverse()
      .find(x => x.beat === at && x.expression !== undefined);
    setValue(v?.expression ?? 0.8);
    setTransition(v?.transition ?? 0);
    setBpm(
      p.tempo
        .slice()
        .reverse()
        .find(x => x.beat <= at)?.bpm ?? p.tempo[0].bpm,
    );
  };

  const points = [
    ...new Set([...t.controls.filter(v => v.expression !== undefined).map(v => v.beat), ...p.tempo.map(v => v.beat), beat]),
  ].sort((a, b) => a - b);

  return (
    <>
      <h3>Automation · {t.name}</h3>
      <label>
        Go to point
        <select aria-label="Automation point" value={beat} onChange={e => choose(Number(e.target.value))}>
          {points.map(x => (
            <option key={x} value={x}>
              {x} beats
            </option>
          ))}
        </select>
      </label>
      {field('At beat', beat, choose, 0, 4096, 0.125)}
      <h3>Track expression</h3>
      {field('Target %', Math.round(value * 1000) / 10, n => setValue(n / 100), 0, 100, 0.1)}
      {field('Ramp beats', transition, setTransition, 0, 4096, 0.125)}
      <Item icon="wave" label="Set expression" run={() => s.run({ name: 'set_expression', track: s.index, beat, value, transition })} />
      {point && <Item icon="remove" label="Remove expression" run={() => s.run({ name: 'remove_expression', track: s.index, beat })} />}
      <h3>Project tempo</h3>
      {field('Tempo BPM', bpm, setBpm, 1, 1000, 0.1)}
      <Item icon="click" label="Set tempo point" run={() => s.run({ name: 'set_tempo_point', beat, bpm })} />
      {beat > 0 && tempo?.beat === beat && (
        <Item icon="remove" label="Remove tempo point" run={() => s.run({ name: 'remove_tempo_point', beat })} />
      )}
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

  const run = (fn: () => void) => () => {
    close();
    fn();
  };

  const selected = s.focus;
  const r = s.range;
  const common = (
    <>
      <Item icon="copy" label="Copy" shortcut="Ctrl C" disabled={selected.kind === 'none'} run={run(() => s.editSelection('copy'))} />
      <Item icon="remove" label="Cut" shortcut="Ctrl X" disabled={selected.kind === 'none'} run={run(() => s.editSelection('cut'))} />
      <Item icon="roll" label="Paste at cursor" shortcut="Ctrl V" disabled={!s.clipboard} run={run(() => s.editSelection('paste'))} />
      <Item
        icon="time"
        label={r ? 'Split at range edges' : 'Split at cursor'}
        shortcut="Ctrl E"
        run={run(() => s.editSelection('split'))}
      />
    </>
  );
  const first = c.notes[s.selection[0]];
  const edit = (
    <>
      <Item icon="copy" label="Copy notes" shortcut="Ctrl C" disabled={!first} run={run(() => s.editSelection('copy'))} />
      <Item icon="roll" label="Paste notes" shortcut="Ctrl V" disabled={!s.clipboard} run={run(() => s.editSelection('paste'))} />
      <Item icon="copy" label="Duplicate notes" shortcut="Ctrl D" disabled={!first} run={run(() => s.editSelection('duplicate'))} />
      <Item icon="time" label="Connect to next attack" disabled={!first} run={run(() => s.editSelection('legato'))} />
      <Item icon="time" label="Halve note length" disabled={!first} run={run(() => s.editSelection('shorten'))} />
      <Item icon="cursor" label="Select all notes" shortcut="Ctrl A" run={run(() => s.options({ selection: c.notes.map((_, k) => k) }))} />
      <Item icon="quantize" label="Quantize selection" shortcut="Q" disabled={!first} run={run(() => s.quantize())} />
      <Item
        icon="up"
        label="Transpose up"
        disabled={!first}
        run={run(() => {
          s.notes(n => {
            n.note = clamp(n.note + 1, 0, 127);
          });

          if (first) {
            void s.engine.pulseNoteAudition(s.read(), s.track, clamp(first.note + 1, 0, 127), first.velocity).catch(s.report);
          }
        })}
      />
      <Item
        icon="down"
        label="Transpose down"
        disabled={!first}
        run={run(() => {
          s.notes(n => {
            n.note = clamp(n.note - 1, 0, 127);
          });

          if (first) {
            void s.engine.pulseNoteAudition(s.read(), s.track, clamp(first.note - 1, 0, 127), first.velocity).catch(s.report);
          }
        })}
      />
      <Item icon="remove" label="Delete notes" shortcut="Del" disabled={!first} run={run(() => s.editSelection('delete'))} />
    </>
  );

  switch (name) {
    case 'Automation':
      return <Automation s={s} />;
    case 'Selection':
      return (
        <>
          <h3>{r ? `Audition · ${r.tracks.length} ${r.tracks.length === 1 ? 'track' : 'tracks'}` : 'Selection'}</h3>
          {r ? (
            <>
              {field('From beat', r.start, n => s.applySelection(slice(n, r.end, r.tracks)), 0, r.end - 0.001, 0.125)}
              {field('To beat', r.end, n => s.applySelection(slice(r.start, n, r.tracks)), r.start + 0.001, 4096, 0.125)}
              <Item icon="play" label="Play selection" shortcut="Space" run={run(() => s.toggle())} />
              <Item icon="loop" label={s.repeat ? 'Play once' : 'Repeat selection'} shortcut="Shift L" run={run(() => s.toggleLoop())} />
            </>
          ) : (
            <Item
              icon="time"
              label="Select time from cursor"
              run={run(() => {
                const a = clamp(s.engine.beat, 0, 4096 - s.grid);
                s.applySelection(slice(a, a + s.grid, s.selectedTracks));
              })}
            />
          )}
          {common}
          <Item
            icon="copy"
            label="Duplicate selection"
            shortcut="Ctrl D"
            disabled={selected.kind === 'none'}
            run={run(() => s.editSelection('duplicate'))}
          />
          <Item
            icon="remove"
            label="Delete selection"
            shortcut="Del"
            disabled={selected.kind === 'none'}
            run={run(() => s.editSelection('delete'))}
          />
          <Item
            icon="loop"
            label="Set project loop"
            shortcut="Ctrl L"
            disabled={selected.kind === 'tracks' || selected.kind === 'none'}
            run={run(() => s.editSelection('loop'))}
          />
          <Item icon="close" label="Clear selection" shortcut="Esc" run={run(() => s.editSelection('clear'))} />
        </>
      );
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
          <Item icon="loop" label="Reset project loop" shortcut="Ctrl Shift L" run={run(() => s.editSelection('reset_loop'))} />
          <p>Drag the ruler to loop. Shift-drag to audition. Play from zero for the intro.</p>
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
            shortcut="Ctrl D"
            disabled={p.tracks.length >= 32}
            run={run(() => s.editSelection('duplicate'))}
          />
          <Item icon="up" label="Move track up" disabled={s.selectedTracks.includes(0)} run={run(() => s.move(0, -1))} />
          <Item
            icon="down"
            label="Move track down"
            disabled={s.selectedTracks.includes(p.tracks.length - 1)}
            run={run(() => s.move(0, 1))}
          />
          <Item
            icon="remove"
            label="Delete track"
            disabled={p.tracks.length === s.selectedTracks.length}
            run={run(() => s.editSelection('delete'))}
          />
          {common}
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
          <Item icon="copy" label="Duplicate clip" shortcut="Ctrl D" run={run(() => s.editSelection('duplicate'))} />
          <Item icon="loop" label="Loop this clip" shortcut="Ctrl L" run={run(() => s.editSelection('loop'))} />
          <Item icon="remove" label="Delete clip" run={run(() => s.editSelection('delete'))} />
          {common}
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
            ['Undo / redo', 'Ctrl Z / Ctrl Shift Z'],
            ['Toggle item', 'Ctrl + click'],
            ['Extend selection', 'Shift + click'],
            ['Audition range', 'Shift + ruler'],
            ['Repeat / loop', 'Shift L'],
            ['Loop selection', 'Ctrl L'],
            ['Reset project loop', 'Ctrl Shift L'],
            ['Duplicate / split', 'Ctrl D / E'],
            ['Cut / clear', 'Ctrl X / Esc'],
            ['Box select', 'Shift + drag'],
            ['Move note', 'Arrows'],
            ['Resize note', 'Shift + ↔'],
            ['Quantize', 'Q'],
            ['Copy / paste', 'Ctrl C / V'],
            ['Duplicate clip', 'Alt + drag'],
            ['Zoom timeline', 'Ctrl + scroll / + -'],
            ['Horizontal scroll', 'Shift + scroll'],
            ['Set / move loop', 'Drag ruler / loop'],
            ['Scrub playhead', 'Drag lower ruler'],
            ['Audition', 'A W S E D F …'],
            ['Rename track', 'Double-click'],
            ['Close menu', 'Esc'],
          ].map(([key, v]) => (
            <p className="hint" key={key}>
              {key}
              <kbd>{shortcut(v)}</kbd>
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
    z = s.zoom;
  const rootRef = useRef<HTMLDivElement>(null),
    arrangeRef = useRef<HTMLDivElement>(null),
    rollRef = useRef<HTMLDivElement>(null),
    stripRef = useRef<HTMLDivElement>(null),
    pendingScrollRef = useRef<number | null>(null);
  const [dragLoop, setDragLoop] = useState<number[]>();
  const [dragRange, setDragRange] = useState<Slice>();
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

  const syncScroll = useCallback((left: number) => {
    for (const el of [arrangeRef.current, rollRef.current, stripRef.current]) {
      if (el && Math.abs(el.scrollLeft - left) > 0.5) {
        el.scrollLeft = left;
      }
    }
  }, []);

  const timelineMetrics = useCallback(() => {
    const scroller = arrangeRef.current?.clientWidth ? arrangeRef.current : rollRef.current;

    if (!scroller) {
      return { scroller: null, headWidth: 188, avail: 800 };
    }

    const headWidth = scroller.querySelector<HTMLElement>('.ruler strong')?.offsetWidth ?? 188;

    return { scroller, headWidth, avail: Math.max(120, scroller.clientWidth - headWidth) };
  }, []);

  const zoomTo = useCallback(
    (nextZoom: number, anchorPoint?: { beat: number; viewportX: number }) => {
      const clamped = Math.round(clamp(nextZoom, 6, 240));
      const oldZoom = s.zoom;

      if (clamped === oldZoom) {
        return;
      }

      const { scroller, avail } = timelineMetrics();

      if (scroller) {
        const currentScroll = pendingScrollRef.current ?? scroller.scrollLeft;
        let point = anchorPoint;

        if (!point) {
          const playX = s.engine.beat * oldZoom - currentScroll;
          point =
            playX >= 0 && playX <= avail
              ? { beat: s.engine.beat, viewportX: playX }
              : { beat: (currentScroll + avail / 2) / oldZoom, viewportX: avail / 2 };
        }

        pendingScrollRef.current = Math.max(0, point.beat * clamped - point.viewportX);
      }

      s.options({ manualZoom: clamped });
    },
    [s, timelineMetrics],
  );

  const fitTimeline = useCallback(() => {
    const { avail } = timelineMetrics();
    const fit = Math.floor(clamp(avail / Math.max(8, s.extent), 6, 240));

    if (fit === s.zoom) {
      pendingScrollRef.current = null;
      syncScroll(0);

      return;
    }

    pendingScrollRef.current = 0;
    s.options({ manualZoom: fit });
  }, [s, timelineMetrics, syncScroll]);

  useLayoutEffect(() => {
    if (pendingScrollRef.current !== null) {
      const target = pendingScrollRef.current;
      pendingScrollRef.current = null;
      syncScroll(target);
    }
  }, [z, syncScroll]);

  useLayoutEffect(() => {
    if (!hidden) {
      const left = Math.max(arrangeRef.current?.scrollLeft ?? 0, rollRef.current?.scrollLeft ?? 0);
      syncScroll(left);
    }
  }, [hidden, syncScroll]);

  useEffect(() => {
    s.setZoomHandler(action => {
      if (action === 'fit') {
        fitTimeline();
      } else {
        zoomTo(s.zoom * action);
      }
    });

    return () => {
      s.setZoomHandler(undefined);
    };
  }, [s, zoomTo, fitTimeline]);

  useEffect(() => {
    const nodes = [arrangeRef.current, rollRef.current].filter((el): el is HTMLDivElement => !!el);

    const onWheel = (e: WheelEvent) => {
      const scroller = e.currentTarget as HTMLDivElement;

      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = scroller.getBoundingClientRect();
        const headWidth = scroller.querySelector<HTMLElement>('.ruler strong')?.offsetWidth ?? 188;
        const avail = Math.max(1, scroller.clientWidth - headWidth);
        const viewportX = clamp(e.clientX - rect.left - headWidth, 0, avail);
        const currentScroll = pendingScrollRef.current ?? scroller.scrollLeft;
        const beat = Math.max(0, (currentScroll + viewportX) / s.zoom);
        const factor = Math.exp(-e.deltaY * 0.0025);
        let next = Math.round(clamp(s.zoom * factor, 6, 240));

        if (next === s.zoom && e.deltaY !== 0) {
          next = clamp(s.zoom + (e.deltaY < 0 ? 2 : -2), 6, 240);
        }

        zoomTo(next, { beat, viewportX });
      } else if (e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        syncScroll(Math.max(0, scroller.scrollLeft + e.deltaY));
      }
    };

    for (const node of nodes) {
      node.addEventListener('wheel', onWheel, { passive: false });
    }

    return () => {
      for (const node of nodes) {
        node.removeEventListener('wheel', onWheel);
      }
    };
  }, [s, zoomTo, syncScroll]);

  const shared: SharedTimeline = {
    dragLoop,
    setDragLoop,
    dragRange,
    setDragRange,
    syncScroll,
    zoomTo,
    fitTimeline,
  };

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
      const a = arrangeRef.current?.clientWidth ? arrangeRef.current : rollRef.current;

      if (!a?.clientWidth) {
        return;
      }

      const track = a.querySelector<HTMLElement>('.ruler strong');
      const avail = Math.max(240, a.clientWidth - (track?.offsetWidth ?? 188));
      const fitZoom = clamp(Math.floor(avail / Math.min(20, Math.max(12, s.extent))), 32, 96);

      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => s.options({ fitZoom }));
    });
    resize.observe(viewport);

    return () => {
      resize.disconnect();
      cancelAnimationFrame(pending);
    };
  }, [s.history, s]);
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
      const position = map.beatToPosition(b);
      readout.value = `${String(position.bar + 1).padStart(3, '0')} · ${String((position.beat + 1).toFixed(2))}`;

      if (e.playback?.ended) {
        e.stop(false);
        s.options({ message: 'Ended' });
      }

      const scroller = view.clientWidth ? view : rollRef.current;

      if (scroller && s.follow && e.playback?.state === 'playing') {
        const headWidth = scroller.querySelector<HTMLElement>('.ruler strong')?.offsetWidth ?? 188;
        const avail = Math.max(120, scroller.clientWidth - headWidth);
        const x = b * z;

        if (x > scroller.scrollLeft + avail - 48 || x < scroller.scrollLeft) {
          syncScroll(Math.max(0, x - 48));
        }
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
  }, [s, z, p.meter, s.panel, inspect, syncScroll]);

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
          <Action icon="undo" label="Undo" title={shortcut('Undo (Ctrl Z)')} disabled={!s.history.past.length} onClick={() => s.undo()} />
          <Action
            icon="redo"
            label="Redo"
            title={shortcut('Redo (Ctrl Shift Z)')}
            disabled={!s.history.future.length}
            onClick={() => s.undo(true)}
          />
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
            {field('BPM', p.tempo[0].bpm, n => s.run({ name: 'set_tempo', bpm: n }), 20, 400, 1)}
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
              title={s.range ? 'Repeat selection (Shift L)' : 'Project loop (Shift L)'}
              aria-pressed={s.range ? s.repeat : p.loop}
              onClick={() => s.toggleLoop()}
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
          <Arrangement
            s={s}
            show={show}
            shared={shared}
            arrangeRef={arrangeRef}
            collapsed={hidden === 'arrange'}
            toggle={() => setHidden(hidden === 'arrange' ? '' : 'arrange')}
          />
          <Split name="Resize arrangement" min={20} max={75} value={split} set={setSplit} />
          <Piano
            s={s}
            show={show}
            shared={shared}
            rollRef={rollRef}
            stripRef={stripRef}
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
