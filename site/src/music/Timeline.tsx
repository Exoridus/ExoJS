import { midiToNoteName, TempoMap, TimeSignatureMap } from '@codexo/exojs/audio-fx';
import { type CSSProperties, type MouseEvent, type PointerEvent, type RefObject, useLayoutEffect, useRef, useState } from 'react';

import { Action, clamp, field, Icon, MuteSolo, range } from './controls';
import { clipsIn, expressionCurve, indices, type Slice, slice } from './editing';
import { colors, type Session } from './session';

export type Menu = 'Project' | 'Export' | 'Loop' | 'Track' | 'Clip' | 'Notes' | 'Add track' | 'Shortcuts' | 'Selection' | 'Automation';
export type Show = (name: Menu, e: MouseEvent<HTMLElement>) => void;
type Props = { s: Session; show: Show; collapsed: boolean; toggle: () => void };

const mode = (s: Session, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
  if (e.shiftKey) {
    return 'extend';
  }

  return e.ctrlKey || e.metaKey || s.additive ? 'toggle' : 'replace';
};

const row = 20;
const black = (n: number) => [1, 3, 6, 8, 10].includes(n % 12);

const gesture = (e: PointerEvent<HTMLElement>, preview: (x: number, y: number) => void, commit: (x: number, y: number) => void) => {
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  const move = (ev: globalThis.PointerEvent) => preview(ev.clientX - e.clientX, ev.clientY - e.clientY);

  const cleanup = () => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', finish);
    target.removeEventListener('lostpointercapture', cleanup);
    preview(0, 0);
  };

  const finish = (ev: globalThis.PointerEvent) => {
    cleanup();
    commit(ev.clientX - e.clientX, ev.clientY - e.clientY);
  };

  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', finish);
  target.addEventListener('lostpointercapture', cleanup);
};

const drag = (
  e: PointerEvent<HTMLElement>,
  zoom: number,
  grid: number,
  done: (dx: number, dy: number, resize: boolean) => void,
  stepY = 0,
  click?: () => void,
) => {
  const target = e.currentTarget,
    rect = target.getBoundingClientRect();
  const resize = rect.right - e.clientX < Math.min(9, rect.width * 0.36);
  const dx = (x: number) => Math.round(x / zoom / grid) * grid;
  const dy = (y: number) => (stepY ? -Math.round(y / stepY) : 0);
  gesture(
    e,
    (x, y) => {
      if (resize) {
        target.style.width = x ? `${Math.max(3, rect.width + dx(x) * zoom)}px` : `${rect.width}px`;
      } else {
        target.style.translate = x || y ? `${dx(x) * zoom}px ${-dy(y) * stepY}px` : '';
      }
    },
    (x, y) => {
      if (dx(x) || dy(y)) {
        done(dx(x), resize ? 0 : dy(y), resize);
      } else {
        click?.();
      }
    },
  );
};

const ticks = (s: Session, start: number, length: number, zoom: number, lines = false) => {
  const map = new TimeSignatureMap(s.read().meter);
  const first = map.barAt(start);
  const count = map.barAt(start + length) - first + 1;
  const stride = Math.max(1, Math.ceil((count * 32) / (length * zoom)));

  return range(Math.ceil(count / stride)).map(i => {
    const bar = first + i * stride,
      beat = map.positionToBeat({ bar, beat: 0 }) - start;

    if (lines) {
      return beat > 0 && beat < length ? <i className="bar-line" key={bar} style={{ left: beat * zoom }} /> : null;
    }

    return beat >= 0 && beat < length ? (
      <span key={bar} style={{ left: beat * zoom }}>
        {bar + 1}
      </span>
    ) : null;
  });
};

export const Arrangement = ({ s, show, collapsed, toggle }: Props) => {
  const p = s.read(),
    z = s.zoom;
  const length = s.extent;
  const [rename, setRename] = useState(-1);
  const [dragRange, setDragRange] = useState<Slice>();
  const r = dragRange ?? s.range;
  const sel = s.focus;
  const tempo = new TempoMap(p.tempo);
  const marked = new Set(sel.kind === 'clips' ? sel.items.map(x => x.track * 512 + x.clip) : []);
  const selectionLabel =
    sel.kind === 'none' || sel.kind === 'time'
      ? 'Edit'
      : `${sel.items.length} ${sel.items.length === 1 ? sel.kind.slice(0, -1) : sel.kind}`;
  const snap = (x: number) => clamp(Math.round(x / z / s.grid) * s.grid, 0, 4096);
  const position = (start: number, end: number) => ({ left: start * z, width: (end - start) * z });

  const selectTime = (e: PointerEvent<HTMLButtonElement>, i: number) => {
    if (e.button !== 0) {
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left,
      y = e.clientY - rect.top;

    const at = (dx: number, dy: number) => {
      const start = snap(Math.min(x, x + dx)),
        end = snap(Math.max(x, x + dx));
      const last = clamp(i + Math.floor((y + dy) / (rect.height + 1)), 0, p.tracks.length - 1);

      return end > start ? slice(start, end, indices(i, last)) : undefined;
    };

    gesture(
      e,
      (dx, dy) => setDragRange(at(dx, dy)),
      (dx, dy) => {
        const range = at(dx, dy);

        if (!range) {
          s.select(i);
          s.seek(snap(x));
        } else if (e.shiftKey) {
          s.applySelection({ kind: 'clips', items: clipsIn(p, range) });
        } else {
          s.applySelection(range);
        }
      },
    );
  };

  const [loop, setLoop] = useState<number[]>();
  const start = loop?.[0] ?? p.start,
    end = loop?.[1] ?? p.end;

  const seek = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) {
      return;
    }

    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const time = e.shiftKey || s.timeTool;
    const left = !time && p.loop && x <= ((p.start + p.end) * z) / 2 && Math.abs(x - p.start * z) < 8;
    const right = !time && p.loop && Math.abs(x - p.end * z) < 8;

    const bounds = (dx: number) => {
      if (left) {
        return [Math.max(0, Math.min(snap(x + dx), p.end - s.grid)), p.end];
      }

      if (right) {
        return [p.start, Math.min(4096, Math.max(snap(x + dx), p.start + s.grid))];
      }

      return [snap(Math.min(x, x + dx)), snap(Math.max(x, x + dx))];
    };

    const tracks = s.focus.kind === 'tracks' ? s.selectedTracks : indices(0, p.tracks.length - 1);
    gesture(
      e,
      dx => {
        const [a, b] = bounds(dx);

        if (time) {
          setDragRange(dx && b > a ? slice(a, b, tracks) : undefined);
        } else {
          setLoop(dx ? bounds(dx) : undefined);
        }
      },
      dx => {
        const [a, b] = bounds(dx);

        if (Math.abs(dx) >= 5 && b > a) {
          if (time) {
            s.applySelection(slice(a, b, tracks));
          } else {
            s.run({ name: 'set_loop', enabled: true, start: a, end: b });
          }
        } else {
          s.seek(Math.min(snap(x), length));
        }
      },
    );
  };

  return (
    <div className="top-pane">
      <div className="pane-bar">
        <Action label={collapsed ? 'Show arrangement' : 'Collapse arrangement'} icon={collapsed ? 'down' : 'up'} onClick={toggle} />
        <h2>Arrangement</h2>
        <Action label="Add track" icon="plus" onClick={e => show('Add track', e)} />
        <div className="segments">
          <Action
            label="Select time"
            title="Drag across tracks · Shift-drag for clips"
            icon="time"
            aria-pressed={s.timeTool}
            onClick={() => s.options({ timeTool: !s.timeTool })}
          />
          <Action
            label="Add to selection"
            title="Toggle several items · Ctrl or Cmd + click"
            icon="cursor"
            aria-pressed={s.additive}
            onClick={() => s.options({ additive: !s.additive, timeTool: false })}
          />
        </div>
        <button className="choice edit-scope" aria-label="Selection actions" onClick={e => show('Selection', e)}>
          <span>{r ? `${(s.repeat ? 'Repeat ' : 'Hear ') + r.start} – ${r.end}` : selectionLabel}</span>
          <Icon name="down" />
        </button>
        <Action
          label="Expression and tempo"
          title="Edit expression and tempo at the cursor"
          icon="wave"
          onClick={e => show('Automation', e)}
        />
        <div className="grow" />
        <Action label="Follow playhead" aria-pressed={s.follow} icon="follow" onClick={() => s.options({ follow: !s.follow })} />
        <Icon name="minus" />
        {field('Arrangement zoom', z, n => s.options({ manualZoom: n }), 12, 180, 2, true)}
        <Icon name="plus" />
      </div>
      <div className="arrange" hidden={collapsed}>
        <div className="lanes" style={{ '--width': `${length * z}px`, '--beat': `${z}px` } as CSSProperties}>
          <div className="lane ruler">
            <strong>
              Tracks <span>{p.tracks.length}</span>
            </strong>
            <button
              aria-label="Seek"
              title="Click to seek · Drag to loop · Shift-drag to audition · Drag loop edges to resize"
              onPointerDown={seek}
              onKeyDown={e => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const delta = (e.key === 'ArrowLeft' ? -1 : 1) * s.grid;

                  if (e.shiftKey) {
                    const start = s.range?.start ?? s.engine.beat,
                      end = clamp((s.range?.end ?? start) + delta, 0, length);

                    if (start !== end) {
                      s.applySelection(slice(Math.min(start, end), Math.max(start, end), s.range?.tracks ?? s.selectedTracks));
                    }
                  } else {
                    s.seek(clamp(s.engine.beat + delta, 0, length));
                  }
                }
              }}
              onClick={e => {
                if (!e.detail) {
                  s.seek(0);
                }
              }}
            >
              {(p.loop || loop) && <i className="loop-range" style={{ left: start * z, width: (end - start) * z }} />}
              {r && <i className="time-band" style={position(r.start, r.end)} />}
              {ticks(s, 0, length, z)}
              {p.tempo.slice(1).map(point => (
                <i key={point.beat} className="tempo-flag" title={`${point.bpm} BPM`} style={{ left: point.beat * z }} />
              ))}
              {Array.from(p.markers.entries()).map(([i, m]) => (
                <i key={m.name + i} title={m.name} className="marker" style={{ left: m.beat * z }} />
              ))}
            </button>
          </div>
          {Array.from(p.tracks.entries()).map(([i, t]) => (
            <div className="lane" key={i} style={{ '--tone': colors[t.color] } as CSSProperties}>
              <div
                className="head"
                data-current={s.selectedTracks.includes(i)}
                onContextMenu={e => {
                  s.run({ name: 'select_track', track: i, mode: 'keep' });
                  show('Track', e);
                }}
              >
                {rename === i ? (
                  <input
                    aria-label="Track name"
                    maxLength={128}
                    defaultValue={t.name}
                    ref={el => {
                      el?.focus();
                      el?.select();
                    }}
                    onBlur={e => {
                      const name = e.target.value.trim();

                      if (name && name !== t.name) {
                        s.change(d => {
                          d.tracks[i].name = name;
                        });
                      }

                      setRename(-1);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Escape') {
                        e.currentTarget.value = t.name;
                        e.currentTarget.blur();
                      } else if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                  />
                ) : (
                  <button
                    className="track-name"
                    aria-pressed={sel.kind === 'tracks' && sel.items.includes(i)}
                    title={`${t.name} · Double-click to rename`}
                    onClick={e => s.run({ name: 'select_track', track: i, mode: mode(s, e) })}
                    onDoubleClick={() => setRename(i)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        s.run({ name: 'select_track', track: i, mode: mode(s, e) });
                      }

                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        s.run({ name: 'select_track', track: i, mode: 'keep' });
                        s.move(0, e.key === 'ArrowDown' ? 1 : -1);
                      }

                      if (e.key === 'F2') {
                        setRename(i);
                      }
                    }}
                  >
                    <b>{t.name}</b>
                    <small>
                      {t.instrument} · Ch {t.channel + 1}
                    </small>
                  </button>
                )}
                <MuteSolo s={s} index={i} />
                <Action
                  label={`Track options ${i + 1}`}
                  icon="more"
                  onClick={e => {
                    s.run({ name: 'select_track', track: i, mode: 'keep' });
                    show('Track', e);
                  }}
                />
              </div>
              <div className="rail" data-current={s.selectedTracks.includes(i)}>
                <button
                  className="time-tool"
                  data-front={s.timeTool}
                  aria-label={`Select time on ${t.name}`}
                  title="Drag to audition · Shift-drag to select clips"
                  onPointerDown={e => selectTime(e, i)}
                  onClick={e => {
                    if (!e.detail) {
                      s.run({ name: 'select_time', first: i, last: i, start: s.engine.beat, end: s.engine.beat + s.grid });
                    }
                  }}
                  onContextMenu={e => show('Selection', e)}
                />
                {r?.tracks.includes(i) && <i className="time-band" style={position(r.start, r.end)} />}

                {Array.from(t.clips.entries()).map(([j, c]) => (
                  <button
                    key={j}
                    className="clip"
                    aria-label={`${t.name} clip ${j + 1}`}
                    aria-pressed={marked.has(i * 512 + j)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        s.run({ name: 'select_clip', track: i, clip: j, mode: mode(s, e) });
                      }

                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        s.run({ name: 'select_clip', track: i, clip: j, mode: 'keep' });
                        s.move(0, e.key === 'ArrowDown' ? 1 : -1);
                      }

                      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                        e.preventDefault();
                        s.run({ name: 'select_clip', track: i, clip: j, mode: 'keep' });
                        s.move(e.key === 'ArrowRight' ? s.grid : -s.grid, 0, e.shiftKey);
                      }
                    }}
                    data-muted={t.muted}
                    style={{ left: c.start * z, width: Math.max(5, c.length * z - 2) }}
                    onContextMenu={e => {
                      if (s.range?.tracks.includes(i)) {
                        show('Selection', e);
                      } else {
                        s.run({ name: 'select_clip', track: i, clip: j, mode: 'keep' });
                        show('Clip', e);
                      }
                    }}
                    onClick={e => {
                      if (!e.detail) {
                        s.run({ name: 'select_clip', track: i, clip: j, mode: mode(s, e) });
                      }
                    }}
                    onPointerDown={e => {
                      if (e.button !== 0) {
                        return;
                      }

                      const choice = mode(s, e);
                      s.run({ name: 'select_clip', track: i, clip: j, mode: choice === 'replace' ? 'keep' : choice });

                      if (choice !== 'replace') {
                        return;
                      }

                      drag(
                        e,
                        z,
                        s.grid,
                        (dx, dy, resize) => {
                          if (e.altKey && !resize) {
                            s.cloneClips(dx, -dy);
                          } else {
                            s.move(dx, -dy, resize);
                          }
                        },
                        e.currentTarget.parentElement!.clientHeight + 1,
                        () => s.run({ name: 'select_clip', track: i, clip: j, mode: 'replace' }),
                      );
                    }}
                  >
                    <span>
                      {t.name} {String(j + 1).padStart(2, '0')}
                    </span>
                    <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
                      {Array.from(c.notes.slice(0, 600).entries()).map(([k, n]) => (
                        <rect
                          key={`${n.beat}:${k}`}
                          x={(n.beat / c.length) * 100}
                          y={clamp(15 + (c.notes[0].note - n.note) * 1.45, 0, 27)}
                          width={(n.duration / c.length) * 100}
                          height="2.5"
                        />
                      ))}
                    </svg>
                  </button>
                ))}
                {t.controls.some(v => v.expression !== undefined) && (
                  <svg className="dynamics" width={length * z} height="16" aria-hidden="true">
                    <polyline
                      points={expressionCurve(t, tempo)
                        .map(v => [`${v.beat * z},${15 - v.from * 13}`, `${v.end * z},${15 - v.to * 13}`].join(' '))
                        .join(' ')}
                    />
                  </svg>
                )}
              </div>
            </div>
          ))}
          <i className="cursor" />
        </div>
      </div>
    </div>
  );
};

export const Piano = ({ s, show, toggle, collapsed, rollRef }: { rollRef: RefObject<HTMLDivElement | null> } & Props) => {
  const c = s.clip,
    t = s.track,
    p = s.read(),
    zoom = s.rollZoom;
  const [tool, setTool] = useState<'pencil' | 'cursor' | 'erase'>('pencil');
  const [velocity, setVelocity] = useState(true);
  const [box, setBox] = useState<CSSProperties>();
  const stripRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (velocity && stripRef.current && rollRef.current) {
      stripRef.current.scrollLeft = rollRef.current.scrollLeft;
    }
  }, [velocity, rollRef]);
  const selected = new Set(s.selection);
  const first = c.notes[s.selection[0]];

  useLayoutEffect(() => {
    const el = rollRef.current;

    if (el && !collapsed) {
      el.scrollTop = (127 - (s.clip.notes[0]?.note ?? 60)) * row - el.clientHeight / 2 + row;
      el.scrollLeft = 0;
    }
  }, [s, s.index, s.ci, s.history, collapsed, rollRef]);
  const apply = (dx: number, dy: number, resize: boolean) => s.move(dx, dy, resize);
  const choose = (i: number, selectionMode = 'keep') => s.run({ name: 'select_note', ...s.ref, index: i, mode: selectionMode });

  const draw = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) {
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect(),
      x = e.clientX - rect.left,
      y = e.clientY - rect.top;

    if (tool === 'erase') {
      return;
    }

    if (tool === 'cursor' || e.shiftKey || e.ctrlKey || e.metaKey) {
      const bounds = (dx: number, dy: number) => ({
        left: Math.min(x, x + dx),
        top: Math.min(y, y + dy),
        width: Math.abs(dx),
        height: Math.abs(dy),
      });
      gesture(
        e,
        (dx, dy) => setBox(dx || dy ? bounds(dx, dy) : undefined),
        (dx, dy) => {
          const b = bounds(dx, dy);
          const indices = c.notes.flatMap((n, i) =>
            n.beat * zoom < b.left + b.width &&
            (n.beat + n.duration) * zoom > b.left &&
            (127 - n.note) * row < b.top + b.height &&
            (128 - n.note) * row > b.top
              ? [i]
              : [],
          );
          s.options({ selection: e.shiftKey || e.ctrlKey || e.metaKey ? [...new Set([...s.selection, ...indices])] : indices });
        },
      );

      return;
    }

    const beat = Math.floor(x / zoom / s.grid) * s.grid,
      note = 127 - Math.floor(y / row);
    gesture(
      e,
      dx => setBox(dx ? { left: beat * zoom, top: (127 - note) * row, width: Math.max(s.grid * zoom, dx), height: row } : undefined),
      dx => {
        if (beat >= c.length) {
          return;
        }

        const duration = Math.max(s.grid, Math.round(dx / zoom / s.grid) * s.grid);
        s.run({ name: 'add_note', track: s.index, clip: s.ci, beat, note, duration, velocity: 0.8 });

        if (s.clip.notes.length > c.notes.length) {
          s.options({ selection: [c.notes.length] });
        }
      },
    );
  };

  return (
    <div
      className="lower-pane"
      style={{ '--beat': `${zoom}px`, '--snap': `${zoom * s.grid}px`, '--width': `${c.length * zoom}px` } as CSSProperties}
    >
      <div className="pane-bar tools">
        <Action label={collapsed ? 'Show piano roll' : 'Collapse piano roll'} icon={collapsed ? 'up' : 'down'} onClick={toggle} />
        <h2>Piano roll</h2>
        <button
          className="choice"
          onClick={e => {
            s.run({ name: 'select_clip', ...s.ref, mode: 'keep' });
            show('Clip', e);
          }}
          aria-label="Clip options"
        >
          <span>
            {t.name} {String(s.ci + 1).padStart(2, '0')}
          </span>
          <Icon name="down" />
        </button>
        <div className="segments">
          {(['pencil', 'cursor', 'erase'] as const).map((k, i) => (
            <Action
              key={k}
              label={['Draw', 'Select notes', 'Erase notes'][i]}
              icon={k}
              aria-pressed={tool === k}
              onClick={() => setTool(k)}
            />
          ))}
        </div>
        <select aria-label="Grid" title="Snap grid" value={s.grid} onChange={e => s.options({ grid: Number(e.target.value) })}>
          {[1, 0.5, 0.25, 0.125].map(n => (
            <option key={n} value={n}>
              1/{4 / n}
            </option>
          ))}
        </select>
        <Action icon="quantize" label="Quantize" title="Quantize (Q)" disabled={!first} onClick={() => s.quantize()} />
        <Action icon="velocity" label="Velocity lane" aria-pressed={velocity} onClick={() => setVelocity(!velocity)} />
        <Action label="Note actions" icon="more" onClick={e => show('Notes', e)} />
        <div className="grow" />
        <Icon name="minus" />
        {field('Piano zoom', zoom, n => s.options({ manualRoll: n }), 24, 260, 2, true)}
        <Icon name="plus" />
      </div>
      <div
        className="roll"
        hidden={collapsed}
        ref={rollRef}
        onScroll={e => {
          if (stripRef.current) {
            stripRef.current.scrollLeft = e.currentTarget.scrollLeft;
          }
        }}
      >
        <div className="score">
          <div className="lane ruler">
            <strong>
              <Icon name="key" />
            </strong>
            <button
              title="Seek within clip"
              aria-label="Seek within clip"
              onClick={e =>
                s.seek(c.start + (e.detail ? clamp((e.clientX - e.currentTarget.getBoundingClientRect().left) / zoom, 0, c.length) : 0))
              }
            >
              {s.range?.tracks.includes(s.index) && (
                <i className="time-band" style={{ left: (s.range.start - c.start) * zoom, width: (s.range.end - s.range.start) * zoom }} />
              )}
              {ticks(s, c.start, c.length, zoom)}
            </button>
          </div>
          <div className="sheet">
            <div className="keys">
              {range(128).map(i => {
                const key = 127 - i,
                  name = String(midiToNoteName(key));

                return (
                  <button
                    key={key}
                    tabIndex={key === (s.clip.notes[0]?.note ?? 60) ? 0 : -1}
                    aria-label={`Play ${name}`}
                    title={name}
                    className={black(key) ? 'black' : 'white'}
                    data-octave={key % 12 === 0}
                    onKeyDown={e => {
                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        const node = e.key === 'ArrowUp' ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling;

                        if (node instanceof HTMLElement) {
                          node.focus();
                        }
                      }

                      if (!e.repeat && e.key === 'Enter') {
                        void s.engine.down(p, t, key).catch(s.report);
                      }
                    }}
                    onKeyUp={() => s.engine.up(key)}
                    onBlur={() => s.engine.up(key)}
                    onPointerDown={e => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      void s.engine.down(p, t, key).catch(s.report);
                    }}
                    onLostPointerCapture={() => s.engine.up(key)}
                  >
                    {name}
                  </button>
                );
              })}
            </div>
            <div className="sheet-body">
              <button
                className="paper"
                data-tool={tool}
                aria-label="Draw note"
                onPointerDown={draw}
                onClick={e => {
                  if (!e.detail) {
                    s.run({ name: 'add_note', track: s.index, clip: s.ci, beat: 0, note: 60, duration: s.grid, velocity: 0.8 });
                  }
                }}
              >
                {range(128).map(i => (
                  <i key={i} data-black={black(127 - i)} data-c={(127 - i) % 12 === 0} />
                ))}
              </button>
              {ticks(s, c.start, c.length, zoom, true)}
              {Array.from(c.notes.entries()).map(
                ([i, n]) =>
                  n.beat < c.length && (
                    <button
                      className="note"
                      key={i}
                      aria-label={`Note ${n.note}`}
                      aria-pressed={selected.has(i)}
                      title={`${String(midiToNoteName(n.note))} · ${Math.round(n.velocity * 127)}`}
                      style={{
                        left: n.beat * zoom,
                        width: Math.max(4, Math.min(n.duration, c.length - n.beat) * zoom - 1),
                        top: (127 - n.note) * row,
                        opacity: selected.has(i) ? 1 : 0.68 + 0.32 * n.velocity,
                      }}
                      onContextMenu={e => {
                        choose(i);
                        show('Notes', e);
                      }}
                      onClick={e => {
                        if (!e.detail) {
                          choose(i, mode(s, e));
                        }
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          choose(i, mode(s, e));
                        }

                        if (!e.key.startsWith('Arrow')) {
                          return;
                        }

                        e.preventDefault();
                        choose(i);
                        apply(
                          (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * s.grid,
                          Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown'),
                          e.shiftKey,
                        );
                      }}
                      onPointerDown={e => {
                        if (e.button !== 0) {
                          return;
                        }

                        if (tool === 'erase') {
                          s.remove([i]);
                        } else {
                          const choice = mode(s, e);
                          choose(i, choice === 'replace' ? 'keep' : choice);

                          if (choice === 'replace') {
                            drag(e, zoom, s.grid, apply, row, () => choose(i, 'replace'));
                          }
                        }
                      }}
                    >
                      {n.duration * zoom >= 28 && midiToNoteName(n.note)}
                    </button>
                  ),
              )}
              {box && <i className="marquee" style={box} />}
              <i className="cursor" />
            </div>
          </div>
        </div>
      </div>
      {velocity && !collapsed && (
        <div className="velocity" ref={stripRef}>
          <div className="vrow">
            <strong>Velocity</strong>
            <div className="vbars">
              {Array.from(c.notes.entries()).map(
                ([i, n]) =>
                  n.beat < c.length && (
                    <button
                      key={i}
                      aria-pressed={selected.has(i)}
                      aria-label={`Velocity ${i + 1}`}
                      onKeyDown={e => {
                        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                          e.preventDefault();
                          choose(i);
                          s.notes(v => {
                            v.velocity = clamp(v.velocity + (e.key === 'ArrowUp' ? 1 : -1) / 127, 1 / 127, 1);
                          });
                        }
                      }}
                      title={`Velocity ${Math.round(n.velocity * 127)}`}
                      style={{ left: n.beat * zoom, height: `${n.velocity * 80}%` }}
                      onClick={() => choose(i)}
                      onPointerDown={e => {
                        const target = e.currentTarget;
                        choose(i);
                        const h = target.parentElement!.clientHeight * 0.8;
                        const value = (dy: number) => clamp(n.velocity - dy / h, 1 / 127, 1);
                        gesture(
                          e,
                          (_, dy) => {
                            target.style.height = `${value(dy) * 80}%`;
                          },
                          (_, dy) => {
                            if (dy) {
                              s.notes(v => {
                                v.velocity = value(dy);
                              });
                            }
                          },
                        );
                      }}
                    />
                  ),
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
