import { midiToNoteName, TimeSignatureMap } from '@codexo/exojs/audio-fx';
import { type CSSProperties, type MouseEvent, type PointerEvent, type RefObject, useLayoutEffect, useRef, useState } from 'react';

import { Action, clamp, field, Icon, MuteSolo, range } from './controls';
import { colors, type Session } from './session';

export type Menu = 'Project' | 'Export' | 'Loop' | 'Track' | 'Clip' | 'Notes' | 'Add track' | 'Shortcuts';
export type Show = (name: Menu, e: MouseEvent<HTMLElement>) => void;
type Props = { s: Session; show: Show; collapsed: boolean; toggle: () => void };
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
  vertical = false,
) => {
  const target = e.currentTarget,
    rect = target.getBoundingClientRect();
  const resize = rect.right - e.clientX < Math.min(9, rect.width * 0.36);
  const dx = (x: number) => Math.round(x / zoom / grid) * grid;
  const dy = (y: number) => (vertical ? -Math.round(y / row) : 0);
  gesture(
    e,
    (x, y) => {
      if (resize) {
        target.style.width = x ? `${Math.max(3, rect.width + dx(x) * zoom)}px` : `${rect.width}px`;
      } else {
        target.style.translate = x || y ? `${dx(x) * zoom}px ${-dy(y) * row}px` : '';
      }
    },
    (x, y) => {
      if (dx(x) || dy(y)) {
        done(dx(x), dy(y), resize);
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
  const length = Math.max(p.end, ...p.tracks.map(t => Math.max(...t.clips.map(c => c.start + c.length))));
  const [rename, setRename] = useState(-1);
  const [loop, setLoop] = useState<number[]>();
  const start = loop?.[0] ?? p.start,
    end = loop?.[1] ?? p.end;

  const seek = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) {
      return;
    }

    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const point = (v: number) => clamp(Math.round(v / z / s.grid) * s.grid, 0, 4096);
    const bounds = (dx: number) => [point(Math.min(x, x + dx)), point(Math.max(x, x + dx))];
    gesture(
      e,
      dx => setLoop(dx ? bounds(dx) : undefined),
      dx => {
        const [a, b] = bounds(dx);

        if (Math.abs(dx) >= 5 && b > a) {
          s.run({ name: 'set_loop', enabled: true, start: a, end: b });
        } else {
          s.seek(clamp(x / z, 0, length));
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
              title="Click to seek · Drag to loop · Arrow keys to step"
              onPointerDown={seek}
              onKeyDown={e => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  s.seek(clamp(s.engine.beat + (e.key === 'ArrowLeft' ? -1 : 1) * s.grid, 0, length));
                }
              }}
              onClick={e => {
                if (!e.detail) {
                  s.seek(0);
                }
              }}
            >
              {(p.loop || loop) && <i className="loop-range" style={{ left: start * z, width: (end - start) * z }} />}
              {ticks(s, 0, length, z)}
              {Array.from(p.markers.entries()).map(([i, m]) => (
                <i key={m.name + i} title={m.name} className="marker" style={{ left: m.beat * z }} />
              ))}
            </button>
          </div>
          {Array.from(p.tracks.entries()).map(([i, t]) => (
            <div className="lane" key={i} style={{ '--tone': colors[t.color] } as CSSProperties}>
              <div
                className="head"
                data-current={i === s.index}
                onContextMenu={e => {
                  s.select(i);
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
                    aria-pressed={s.index === i}
                    title={`${t.name} · Double-click to rename`}
                    onClick={() => s.select(i)}
                    onDoubleClick={() => setRename(i)}
                    onKeyDown={e => {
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
                    s.select(i);
                    show('Track', e);
                  }}
                />
              </div>
              <div className="rail" data-current={s.index === i}>
                {Array.from(t.clips.entries()).map(([j, c]) => (
                  <button
                    key={j}
                    className="clip"
                    aria-label={`${t.name} clip ${j + 1}`}
                    aria-pressed={s.index === i && s.ci === j}
                    onKeyDown={e => {
                      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                        e.preventDefault();
                        s.select(i, j);
                        const delta = e.key === 'ArrowRight' ? s.grid : -s.grid;
                        s.change(d => {
                          const clip = d.tracks[i].clips[j];

                          if (e.shiftKey) {
                            clip.length = Math.max(s.grid, c.length + delta);
                          } else {
                            clip.start = Math.max(0, c.start + delta);
                          }
                        });
                      }
                    }}
                    data-muted={t.muted}
                    style={{ left: c.start * z, width: Math.max(5, c.length * z - 2) }}
                    onContextMenu={e => {
                      s.select(i, j);
                      show('Clip', e);
                    }}
                    onClick={e => {
                      if (!e.detail) {
                        s.select(i, j);
                      }
                    }}
                    onPointerDown={e => {
                      if (e.button !== 0) {
                        return;
                      }

                      s.select(i, j);
                      drag(e, z, s.grid, (dx, _, resize) => {
                        s.change(d => {
                          const clip = d.tracks[i].clips[j];

                          if (resize) {
                            clip.length = Math.max(s.grid, c.length + dx);
                          } else if (e.altKey) {
                            d.tracks[i].clips.push({ ...structuredClone(c), start: Math.max(0, c.start + dx) });
                          } else {
                            clip.start = Math.max(0, c.start + dx);
                          }
                        });
                      });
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
  const apply = (dx: number, dy: number, resize: boolean) =>
    s.notes(n => {
      if (resize) {
        n.duration = Math.max(s.grid, n.duration + dx);
      } else {
        n.beat = clamp(n.beat + dx, 0, c.length - 0.001);
        n.note = clamp(n.note + dy, 0, 127);
      }
    });

  const choose = (i: number, add = false) => {
    if (add) {
      s.options({ selection: selected.has(i) ? s.selection.filter(k => k !== i) : [...s.selection, i] });
    } else if (!selected.has(i)) {
      s.options({ selection: [i] });
    }
  };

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

    if (tool === 'cursor' || e.shiftKey) {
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
          s.options({ selection: e.shiftKey ? [...new Set([...s.selection, ...indices])] : indices });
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
        <button className="choice" onClick={e => show('Clip', e)} aria-label="Clip options">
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

                      if (!e.repeat && ['Enter', ' '].includes(e.key)) {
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
                          choose(i, e.shiftKey);
                        }
                      }}
                      onKeyDown={e => {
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
                          choose(i, e.shiftKey);
                          drag(e, zoom, s.grid, apply, true);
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
