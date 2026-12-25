import { midiToNoteName, TempoMap, TimeSignatureMap } from '@codexo/exojs/audio-fx';
import {
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { Action, clamp, field, Icon, MuteSolo, range, shortcut } from './controls';
import { canSplit, clipsIn, expressionCurve, indices, type Slice, slice } from './editing';
import type { Clip, Track } from './project';
import { colors, type Session } from './session';

export type Menu =
  | 'Project'
  | 'Export'
  | 'Loop'
  | 'MIDI'
  | 'Track'
  | 'Clip'
  | 'Notes'
  | 'Add track'
  | 'Shortcuts'
  | 'Selection'
  | 'Automation'
  | 'Sections';
export type Show = (name: Menu, e: MouseEvent<HTMLElement>) => void;

export type SharedTimeline = {
  dragLoop?: number[];
  setDragLoop: (loop?: number[]) => void;
  dragRange?: Slice;
  setDragRange: (range?: Slice) => void;
  syncScroll: (left: number, source?: HTMLElement | null, manual?: boolean) => void;
  onPaneScroll: (el: HTMLElement) => void;
  zoomTo: (zoom: number) => void;
  fitTimeline: () => void;
  requestPitchFit: () => void;
  pitchFitNonce: number;
  requestCenterC4: () => void;
  centerC4Nonce: number;
};

type Props = { s: Session; show: Show; collapsed: boolean; toggle: () => void; shared: SharedTimeline };

const mode = (s: Session, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
  if (e.shiftKey) {
    return 'extend';
  }

  return e.ctrlKey || e.metaKey || s.additive ? 'toggle' : 'replace';
};

const row = 20;
const black = (n: number) => [1, 3, 6, 8, 10].includes(n % 12);
const BLACK_RATIO = 0.58;

type KeyGeom = {
  key: number;
  isBlack: boolean;
  top: number;
  height: number;
};

const keyGeometries: KeyGeom[] = range(128).map(i => {
  const key = 127 - i;
  const isBlack = black(key);

  if (isBlack) {
    return { key, isBlack: true, top: i * row, height: row };
  }

  const aboveBlack = key < 127 && black(key + 1);
  const belowBlack = key > 0 && black(key - 1);
  const top = i * row - (aboveBlack ? row / 2 : 0);
  const bottom = (i + 1) * row + (belowBlack ? row / 2 : 0);

  return { key, isBlack: false, top, height: bottom - top };
});

const whiteGeometries = keyGeometries.filter(g => !g.isBlack);
const blackGeometries = keyGeometries.filter(g => g.isBlack);

const keyAtPoint = (x: number, y: number, width: number): number => {
  const clampedY = clamp(y, 0, 128 * row - 0.01);

  if (x <= width * BLACK_RATIO) {
    const semitone = clamp(127 - Math.floor(clampedY / row), 0, 127);

    if (black(semitone)) {
      return semitone;
    }
  }

  for (const g of whiteGeometries) {
    if (clampedY >= g.top && clampedY < g.top + g.height) {
      return g.key;
    }
  }

  return 60;
};

const clipPitchRange = (c: Clip, t: Track): [number, number] => {
  const visible = c.notes.filter(n => n.beat < c.length);
  const source = visible.length ? visible : t.clips.flatMap(clip => clip.notes.filter(n => n.beat < clip.length));

  if (!source.length) {
    return [56, 68];
  }

  let low = 127;
  let high = 0;

  for (const n of source) {
    if (n.note < low) {
      low = n.note;
    }

    if (n.note > high) {
      high = n.note;
    }
  }

  return [low, high];
};

const readStoredNumber = (key: string, fallback: number, min: number, max: number) => {
  try {
    const v = Number(localStorage.getItem(key));

    return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  } catch {
    return fallback;
  }
};

const readStoredBool = (key: string, fallback: boolean) => {
  try {
    const v = localStorage.getItem(key);

    if (v === 'true') {
      return true;
    }

    if (v === 'false') {
      return false;
    }

    return fallback;
  } catch {
    return fallback;
  }
};

const gesture = (
  e: PointerEvent<HTMLElement>,
  preview: (x: number, y: number) => void,
  commit: (x: number, y: number) => void,
  cancel?: () => void,
) => {
  const target = e.currentTarget;
  target.setPointerCapture(e.pointerId);
  let finished = false;
  const move = (ev: globalThis.PointerEvent) => preview(ev.clientX - e.clientX, ev.clientY - e.clientY);

  const cleanup = () => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', finish);
    target.removeEventListener('lostpointercapture', abort);
    preview(0, 0);
  };

  const abort = () => {
    if (finished) {
      return;
    }

    finished = true;
    cleanup();
    cancel?.();
  };

  const finish = (ev: globalThis.PointerEvent) => {
    if (finished) {
      return;
    }

    finished = true;
    cleanup();
    commit(ev.clientX - e.clientX, ev.clientY - e.clientY);
  };

  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', finish);
  target.addEventListener('lostpointercapture', abort);
};

const drag = (
  e: PointerEvent<HTMLElement>,
  zoom: number,
  grid: number,
  done: (dx: number, dy: number, resize: boolean) => void,
  stepY = 0,
  click?: () => void,
  options?: {
    clampMove?: (dx: number, dy: number, resize: boolean) => [number, number];
    onStep?: (dx: number, dy: number, resize: boolean) => void;
    onEnd?: () => void;
  },
) => {
  const target = e.currentTarget,
    rect = target.getBoundingClientRect();
  const resize = rect.right - e.clientX < Math.min(9, rect.width * 0.36);
  const rawDx = (x: number) => Math.round(x / zoom / grid) * grid;
  const rawDy = (y: number) => (stepY ? -Math.round(y / stepY) : 0);

  const compute = (x: number, y: number): [number, number] => {
    const dx = rawDx(x),
      dy = resize ? 0 : rawDy(y);

    return options?.clampMove ? options.clampMove(dx, dy, resize) : [dx, dy];
  };

  gesture(
    e,
    (x, y) => {
      const [dx, dy] = compute(x, y);

      if (x || y) {
        options?.onStep?.(dx, dy, resize);
      }

      if (resize) {
        target.style.width = x ? `${Math.max(4, rect.width + dx * zoom)}px` : `${rect.width}px`;
      } else {
        target.style.translate = x || y ? `${dx * zoom}px ${-dy * stepY}px` : '';
      }
    },
    (x, y) => {
      options?.onEnd?.();
      const [dx, dy] = compute(x, y);

      if (dx || dy) {
        done(dx, dy, resize);
      } else {
        click?.();
      }
    },
    () => options?.onEnd?.(),
  );
};

const ticks = (s: Session, start: number, length: number, zoom: number, lines = false) => {
  const map = new TimeSignatureMap(s.read().meter);
  const first = map.barAt(start);
  const count = map.barAt(start + length) - first + 1;
  const stride = Math.max(1, Math.ceil((count * 36) / Math.max(1, length * zoom)));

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

const Ruler = ({
  s,
  length,
  z,
  label,
  primary,
  shared,
}: {
  s: Session;
  length: number;
  z: number;
  label: string;
  primary: boolean;
  shared: SharedTimeline;
}) => {
  const p = s.read();
  const [cursor, setCursor] = useState<'pointer' | 'crosshair' | 'ew-resize' | 'grab' | 'col-resize'>('pointer');
  const start = shared.dragLoop?.[0] ?? p.start;
  const end = shared.dragLoop?.[1] ?? p.end;
  const suspended = p.loop && !shared.dragLoop && s.engine.loopSuspended;
  const r = shared.dragRange ?? s.range;
  const snap = (px: number, free = false) => clamp(free ? px / z : Math.round(px / z / s.grid) * s.grid, 0, 4096);

  const hitZone = (x: number, shiftKey: boolean) => {
    if (!primary) {
      return 'scrub' as const;
    }

    if (shiftKey || s.timeTool) {
      return 'time' as const;
    }

    if (p.loop) {
      const mid = ((p.start + p.end) * z) / 2;

      if (x <= mid && Math.abs(x - p.start * z) <= 10) {
        return 'loop-start' as const;
      }

      if (Math.abs(x - p.end * z) <= 10) {
        return 'loop-end' as const;
      }

      if (x > p.start * z + 10 && x < p.end * z - 10) {
        return 'loop-move' as const;
      }
    }

    return 'loop-create' as const;
  };

  const onMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.buttons) {
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const zone = hitZone(e.clientX - rect.left, e.shiftKey);
    const cursors = {
      'loop-start': 'ew-resize',
      'loop-end': 'ew-resize',
      'loop-move': 'grab',
      scrub: 'pointer',
      time: 'crosshair',
      'loop-create': 'pointer',
    } as const;
    const next = cursors[zone];

    if (next !== cursor) {
      setCursor(next);
    }
  };

  const onDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) {
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const free = e.altKey;
    const zone = hitZone(x, e.shiftKey);

    if (zone === 'scrub') {
      setCursor('col-resize');
      s.seek(Math.min(snap(x, free), length));
      gesture(
        e,
        dx => {
          if (dx) {
            s.seek(Math.min(snap(x + dx, free), length));
          }
        },
        dx => {
          setCursor('pointer');

          if (dx) {
            s.seek(Math.min(snap(x + dx, free), length));
          }
        },
        () => setCursor('pointer'),
      );

      return;
    }

    const loopLen = p.end - p.start;

    const bounds = (dx: number) => {
      if (zone === 'loop-start') {
        return [Math.max(0, Math.min(snap(x + dx, free), p.end - s.grid)), p.end];
      }

      if (zone === 'loop-end') {
        return [p.start, Math.min(4096, Math.max(snap(x + dx, free), p.start + s.grid))];
      }

      if (zone === 'loop-move') {
        const delta = snap(x + dx, free) - snap(x, free);
        const nextStart = clamp(p.start + delta, 0, Math.max(0, 4096 - loopLen));

        return [nextStart, nextStart + loopLen];
      }

      return [snap(Math.min(x, x + dx), free), snap(Math.max(x, x + dx), free)];
    };

    const tracks = s.focus.kind === 'tracks' ? s.selectedTracks : indices(0, p.tracks.length - 1);
    gesture(
      e,
      dx => {
        const [a, b] = bounds(dx);

        if (zone === 'time') {
          shared.setDragRange(dx && b > a ? slice(a, b, tracks) : undefined);
        } else {
          shared.setDragLoop(Math.abs(dx) >= 5 && b > a ? [a, b] : undefined);
        }
      },
      dx => {
        const [a, b] = bounds(dx);

        if (Math.abs(dx) >= 5 && b > a) {
          if (zone === 'time') {
            s.applySelection(slice(a, b, tracks));
          } else {
            s.run({ name: 'set_loop', enabled: true, start: a, end: b });
          }
        } else {
          s.seek(Math.min(snap(x, free), length));
        }
      },
    );
  };

  return (
    <button
      type="button"
      className="ruler-track"
      data-primary={primary}
      style={{ cursor }}
      aria-label={label}
      title={
        primary
          ? 'Click to seek · Drag to set, move, or resize loop · Shift-drag to audition'
          : 'Click or drag to seek · Loop range is edited in the Arrangement ruler'
      }
      onPointerMove={onMove}
      onPointerDown={onDown}
      onDoubleClick={e => {
        if (!primary) {
          return;
        }

        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;

        if (p.loop && x >= p.start * z && x <= p.end * z) {
          s.run({ name: 'set_loop', enabled: false, start: p.start, end: p.end });
        }
      }}
      onKeyDown={e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const delta = (e.key === 'ArrowLeft' ? -1 : 1) * s.grid;

          if (primary && e.shiftKey) {
            const a = s.range?.start ?? s.engine.beat;
            const b = clamp((s.range?.end ?? a) + delta, 0, length);

            if (a !== b) {
              s.applySelection(slice(Math.min(a, b), Math.max(a, b), s.range?.tracks ?? s.selectedTracks));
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
      {(p.loop || shared.dragLoop) && (
        <i
          className={primary ? 'loop-range' : 'loop-band'}
          data-active={p.loop || !!shared.dragLoop}
          data-suspended={suspended}
          style={{ left: start * z, width: Math.max(4, (end - start) * z) }}
        />
      )}
      {r && <i className="time-band" style={{ left: r.start * z, width: (r.end - r.start) * z }} />}
      {ticks(s, 0, length, z)}
      {p.tempo.slice(1).map(point => (
        <i key={point.beat} className="tempo-flag" title={`${point.bpm} BPM`} style={{ left: point.beat * z }} />
      ))}
      {Array.from(p.markers.entries()).map(([i, m]) => (
        <i key={m.name + i} title={m.name} className="marker" style={{ left: m.beat * z }} />
      ))}
      <i className="playhead-cap" aria-hidden="true" />
    </button>
  );
};

export const Arrangement = ({
  s,
  show,
  collapsed,
  toggle,
  shared,
  arrangeRef,
}: { arrangeRef: RefObject<HTMLDivElement | null> } & Props) => {
  const p = s.read(),
    z = s.zoom;
  const length = s.extent;
  const [rename, setRename] = useState(-1);
  const r = shared.dragRange ?? s.range;
  const sel = s.focus;
  const tempo = new TempoMap(p.tempo);
  const marked = new Set(sel.kind === 'clips' ? sel.items.map(x => x.track * 512 + x.clip) : []);
  const selectionLabel =
    sel.kind === 'none' || sel.kind === 'time'
      ? 'Edit'
      : `${sel.items.length} ${sel.items.length === 1 ? sel.kind.slice(0, -1) : sel.kind}`;
  const snap = (x: number) => clamp(Math.round(x / z / s.grid) * s.grid, 0, 4096);
  const position = (start: number, end: number) => ({ left: start * z, width: (end - start) * z });
  const loopStart = shared.dragLoop?.[0] ?? p.start;
  const loopEnd = shared.dragLoop?.[1] ?? p.end;
  const loopSuspended = p.loop && !shared.dragLoop && s.engine.loopSuspended;
  const splitAllowed = canSplit(p, sel, s.engine.beat);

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
      (dx, dy) => shared.setDragRange(at(dx, dy)),
      (dx, dy) => {
        const range = at(dx, dy);

        if (!range) {
          s.select(i);
          s.seek(snap(x));
          shared.requestPitchFit();
        } else if (e.shiftKey) {
          s.applySelection({ kind: 'clips', items: clipsIn(p, range) });
        } else {
          s.applySelection(range);
        }
      },
    );
  };

  return (
    <div className="top-pane" onPointerDownCapture={() => s.setActivePane('arrange')} onFocusCapture={() => s.setActivePane('arrange')}>
      <div className="pane-bar">
        <Action label={collapsed ? 'Show arrangement' : 'Collapse arrangement'} icon={collapsed ? 'down' : 'up'} onClick={toggle} />
        <h2>Arrangement</h2>
        <Action label="Add track" icon="plus" onClick={e => show('Add track', e)} />
        <div className="segments">
          <Action
            label="Select time"
            title="Select time range · Shift-drag for clips"
            icon="time"
            aria-pressed={s.timeTool}
            onClick={() => s.options({ timeTool: !s.timeTool })}
          />
          <Action
            label="Add to selection"
            title={shortcut('Multi-select (Ctrl + click)')}
            icon="cursor"
            aria-pressed={s.additive}
            onClick={() => s.options({ additive: !s.additive, timeTool: false })}
          />
        </div>
        <Action
          label="Split at cursor"
          title={splitAllowed ? shortcut('Split at cursor (Ctrl E)') : 'Select a clip, note, or time range covering the playhead to split'}
          icon="split"
          disabled={!splitAllowed}
          onClick={() => s.editSelection('split')}
        />
        <Action
          label="Duplicate selection"
          title={shortcut('Duplicate selection (Ctrl D)')}
          icon="copy"
          disabled={sel.kind === 'none'}
          onClick={() => s.editSelection('duplicate')}
        />
        <button
          className="choice edit-scope"
          aria-label="Selection actions"
          title="More selection actions"
          onClick={e => show('Selection', e)}
        >
          <span>{r ? `${(s.repeat ? 'Repeat ' : 'Hear ') + r.start} – ${r.end}` : selectionLabel}</span>
          <Icon name="down" />
        </button>
        <Action
          label="Expression and tempo"
          title="Edit expression and tempo at the cursor"
          icon="wave"
          onClick={e => show('Automation', e)}
        />
        <Action label="Section markers" title="Jump to or add section markers" icon="marker" onClick={e => show('Sections', e)} />
        <div className="grow" />
        <Action label="Follow playhead" aria-pressed={s.follow} icon="follow" onClick={() => s.options({ follow: !s.follow })} />
        <div className="zoom-controls">
          <Action label="Zoom out" title="Zoom out (-)" icon="minus" onClick={() => shared.zoomTo(z * 0.8)} />
          {field('Timeline zoom', z, n => shared.zoomTo(n), 6, 240, 1, true)}
          <Action label="Zoom in" title="Zoom in (+)" icon="plus" onClick={() => shared.zoomTo(z * 1.25)} />
          <button type="button" className="fit-btn" aria-label="Fit timeline" title="Fit arrangement to view" onClick={shared.fitTimeline}>
            Fit
          </button>
        </div>
      </div>
      <div className="arrange" hidden={collapsed} ref={arrangeRef} onScroll={e => shared.onPaneScroll(e.currentTarget)}>
        <div className="lanes" style={{ '--width': `${length * z}px`, '--beat': `${z}px` } as CSSProperties}>
          <div className="lane ruler">
            <strong>
              Tracks <span>{p.tracks.length}</span>
            </strong>
            <Ruler s={s} length={length} z={z} label="Seek" primary shared={shared} />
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
                    onClick={e => {
                      s.run({ name: 'select_track', track: i, mode: mode(s, e) });
                      shared.requestPitchFit();
                    }}
                    onDoubleClick={() => setRename(i)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        s.run({ name: 'select_track', track: i, mode: mode(s, e) });
                        shared.requestPitchFit();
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
                {ticks(s, 0, length, z, true)}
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
                        shared.requestPitchFit();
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
                        shared.requestPitchFit();
                      }
                    }}
                    onPointerDown={e => {
                      if (e.button !== 0) {
                        return;
                      }

                      const choice = mode(s, e);
                      s.run({ name: 'select_clip', track: i, clip: j, mode: choice === 'replace' ? 'keep' : choice });
                      shared.requestPitchFit();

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
                        () => {
                          s.run({ name: 'select_clip', track: i, clip: j, mode: 'replace' });
                          shared.requestPitchFit();
                        },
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
          {(p.loop || shared.dragLoop) && (
            <>
              <i
                className="loop-guide"
                data-suspended={loopSuspended}
                style={{ left: `calc(var(--head) + ${loopStart * z}px)` }}
                aria-hidden="true"
              />
              <i
                className="loop-guide"
                data-suspended={loopSuspended}
                style={{ left: `calc(var(--head) + ${loopEnd * z}px)` }}
                aria-hidden="true"
              />
            </>
          )}
          <i className="cursor" />
        </div>
      </div>
    </div>
  );
};

export const Piano = ({
  s,
  show,
  toggle,
  collapsed,
  shared,
  rollRef,
  stripRef,
}: {
  rollRef: RefObject<HTMLDivElement | null>;
  stripRef: RefObject<HTMLDivElement | null>;
} & Props) => {
  const c = s.clip,
    t = s.track,
    p = s.read(),
    zoom = s.zoom,
    length = s.extent;
  const [tool, setTool] = useState<'pencil' | 'cursor' | 'erase'>('pencil');
  const [velocity, setVelocity] = useState(() => readStoredBool('studio-vel-open', true));
  const [velHeight, setVelHeight] = useState(() => readStoredNumber('studio-vel-height', 68, 44, 220));
  const [box, setBox] = useState<CSSProperties>();
  const [activeKeys, setActiveKeys] = useState<number[]>([]);
  const pointerKeysRef = useRef(new Map<number, number>());
  const lastViewRef = useRef({ index: -1, ci: -1, history: s.history, nonce: -1 });
  const lastCenterRef = useRef(0);
  const skipRecenterRef = useRef(false);
  const selected = new Set(s.selection);
  const first = c.notes[s.selection[0]];
  const loopStart = shared.dragLoop?.[0] ?? p.start;
  const loopEnd = shared.dragLoop?.[1] ?? p.end;
  const loopSuspended = p.loop && !shared.dragLoop && s.engine.loopSuspended;
  const [lowPitch, highPitch] = clipPitchRange(c, t);

  useEffect(() => {
    try {
      localStorage.setItem('studio-vel-open', String(velocity));
      localStorage.setItem('studio-vel-height', String(velHeight));
    } catch {
      return;
    }
  }, [velocity, velHeight]);

  const syncActiveKeys = useCallback(() => {
    setActiveKeys([...new Set(pointerKeysRef.current.values())]);
  }, []);

  const releasePointerKey = useCallback(
    (pointerId: number) => {
      const prev = pointerKeysRef.current.get(pointerId);

      if (prev === undefined) {
        return;
      }

      pointerKeysRef.current.delete(pointerId);
      const stillHeld = [...pointerKeysRef.current.values()].includes(prev);

      if (!stillHeld) {
        s.engine.up(prev);
      }

      syncActiveKeys();
    },
    [s, syncActiveKeys],
  );

  useEffect(() => {
    const onBlur = () => {
      if (pointerKeysRef.current.size) {
        for (const k of new Set(pointerKeysRef.current.values())) {
          s.engine.up(k);
        }

        pointerKeysRef.current.clear();
        setActiveKeys([]);
      }
    };

    window.addEventListener('blur', onBlur);

    return () => window.removeEventListener('blur', onBlur);
  }, [s]);

  const fitPitchViewport = useCallback(
    (el: HTMLElement) => {
      const [lo, hi] = clipPitchRange(s.clip, s.track);
      const rulerHeight = el.querySelector<HTMLElement>('.ruler')?.offsetHeight ?? 32;
      const visibleHeight = Math.max(80, el.clientHeight - rulerHeight);
      const mid = (lo + hi) / 2;
      const topPadding = (127 - Math.min(127, hi + 2)) * row;
      const centered = (127 - mid) * row - visibleHeight / 2 + row / 2;
      // Keep the highest note visible below the sticky ruler even for wide chord voicings.
      const target = (hi - lo + 4) * row > visibleHeight ? topPadding : centered;
      el.scrollTop = clamp(Math.round(target), 0, Math.max(0, 128 * row - visibleHeight));
    },
    [s],
  );

  const jumpFullRange = useCallback(() => {
    const el = rollRef.current;

    if (!el) {
      return;
    }

    const rulerHeight = el.querySelector<HTMLElement>('.ruler')?.offsetHeight ?? 32;
    const visibleHeight = Math.max(80, el.clientHeight - rulerHeight);
    el.scrollTop = clamp(Math.round((127 - 60) * row - visibleHeight / 2), 0, Math.max(0, 128 * row - visibleHeight));
  }, [rollRef]);

  useLayoutEffect(() => {
    if (shared.centerC4Nonce !== lastCenterRef.current) {
      lastCenterRef.current = shared.centerC4Nonce;
      jumpFullRange();
    }
  }, [shared.centerC4Nonce, jumpFullRange]);

  useLayoutEffect(() => {
    if (velocity && stripRef.current && rollRef.current) {
      stripRef.current.scrollLeft = rollRef.current.scrollLeft;
    }
  }, [velocity, rollRef, stripRef]);

  useLayoutEffect(() => {
    const el = rollRef.current;
    const prev = lastViewRef.current;
    const switched = prev.index !== s.index || prev.ci !== s.ci || prev.history !== s.history;
    const requested = prev.nonce !== shared.pitchFitNonce;

    if (el && !collapsed && (switched || requested)) {
      lastViewRef.current = { index: s.index, ci: s.ci, history: s.history, nonce: shared.pitchFitNonce };

      if (skipRecenterRef.current) {
        skipRecenterRef.current = false;

        return;
      }

      fitPitchViewport(el);

      if (switched) {
        // Keep the newly selected clip visible horizontally without discarding zoom/scroll.
        const headWidth = el.querySelector<HTMLElement>('.ruler strong')?.offsetWidth ?? 156;
        const avail = Math.max(120, el.clientWidth - headWidth);
        const clipLeft = c.start * zoom;
        const clipRight = (c.start + c.length) * zoom;

        if (clipRight <= el.scrollLeft + 24 || clipLeft >= el.scrollLeft + avail - 24) {
          shared.syncScroll(Math.max(0, clipLeft - 24));
        }
      }
    }
  }, [s, s.index, s.ci, s.history, c.start, c.length, zoom, collapsed, rollRef, shared, fitPitchViewport]);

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
          const found = c.notes.flatMap((n, i) =>
            (c.start + n.beat) * zoom < b.left + b.width &&
            (c.start + n.beat + n.duration) * zoom > b.left &&
            (127 - n.note) * row < b.top + b.height &&
            (128 - n.note) * row > b.top
              ? [i]
              : [],
          );
          s.options({ selection: e.shiftKey || e.ctrlKey || e.metaKey ? [...new Set([...s.selection, ...found])] : found });
        },
      );

      return;
    }

    const rawBeat = x / zoom;
    let targetClipIndex = s.ci;
    let targetClip = c;

    if (rawBeat < c.start || rawBeat >= c.start + c.length) {
      const sibling = t.clips.findIndex(clip => rawBeat >= clip.start && rawBeat < clip.start + clip.length);

      if (sibling < 0) {
        return;
      }

      targetClipIndex = sibling;
      targetClip = t.clips[sibling];
      skipRecenterRef.current = true;
      s.select(s.index, sibling);
    }

    const localBeat = Math.floor((rawBeat - targetClip.start) / s.grid) * s.grid;

    if (localBeat < 0 || localBeat >= targetClip.length) {
      return;
    }

    const note = clamp(127 - Math.floor(y / row), 0, 127);
    const maxDuration = Math.max(s.grid, targetClip.length - localBeat);
    const durationFor = (dx: number) => clamp(Math.max(s.grid, Math.round(dx / zoom / s.grid) * s.grid), s.grid, maxDuration);

    setBox({ left: (targetClip.start + localBeat) * zoom, top: (127 - note) * row, width: s.grid * zoom, height: row });

    if (s.auditionNotes) {
      void s.engine.startNoteAudition(p, t, note, 0.8).catch(s.report);
    }

    gesture(
      e,
      dx =>
        setBox({
          left: (targetClip.start + localBeat) * zoom,
          top: (127 - note) * row,
          width: durationFor(dx) * zoom,
          height: row,
        }),
      dx => {
        setBox(undefined);

        if (s.auditionNotes) {
          s.engine.stopNoteAudition(0.22);
        }

        const duration = durationFor(dx);
        const beforeCount = s.read().tracks[s.index].clips[targetClipIndex].notes.length;
        s.run({ name: 'add_note', track: s.index, clip: targetClipIndex, beat: localBeat, note, duration, velocity: 0.8 });

        if (s.read().tracks[s.index].clips[targetClipIndex].notes.length > beforeCount) {
          s.options({ selection: [beforeCount] });
        }
      },
      () => {
        setBox(undefined);

        if (s.auditionNotes) {
          s.engine.stopNoteAudition(0.22);
        }
      },
    );
  };

  const handleKeysPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) {
      return;
    }

    const container = e.currentTarget;
    container.setPointerCapture(e.pointerId);
    const rect = container.getBoundingClientRect();
    const key = keyAtPoint(e.clientX - rect.left, e.clientY - rect.top, rect.width);
    pointerKeysRef.current.set(e.pointerId, key);
    syncActiveKeys();
    void s.engine.down(p, t, key).catch(s.report);
  };

  const handleKeysPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!pointerKeysRef.current.has(e.pointerId)) {
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const nextKey = keyAtPoint(e.clientX - rect.left, e.clientY - rect.top, rect.width);
    const prevKey = pointerKeysRef.current.get(e.pointerId);

    if (nextKey === prevKey) {
      return;
    }

    pointerKeysRef.current.set(e.pointerId, nextKey);

    if (prevKey !== undefined && ![...pointerKeysRef.current.values()].includes(prevKey)) {
      s.engine.up(prevKey);
    }

    syncActiveKeys();
    void s.engine.down(p, t, nextKey).catch(s.report);
  };

  const renderKeyButton = (g: KeyGeom) => {
    const key = g.key;
    const name = String(midiToNoteName(key));
    const isOctave = key % 12 === 0;
    const isFocusTarget = key === (s.clip.notes[0]?.note ?? 60);
    const rowOffset = (127 - key) * row - g.top;

    return (
      <button
        key={key}
        type="button"
        tabIndex={isFocusTarget ? 0 : -1}
        aria-label={`Play ${name}`}
        title={name}
        className={g.isBlack ? 'black' : 'white'}
        data-octave={isOctave}
        data-active={activeKeys.includes(key)}
        style={{ top: g.top, height: g.height }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const targetKey = clamp(key + (e.key === 'ArrowUp' ? 1 : -1), 0, 127);
            const targetName = String(midiToNoteName(targetKey));
            e.currentTarget.parentElement?.querySelector<HTMLElement>(`button[aria-label="Play ${targetName}"]`)?.focus();
          }

          if (!e.repeat && e.key === 'Enter') {
            void s.engine.down(p, t, key).catch(s.report);
          }
        }}
        onKeyUp={() => s.engine.up(key)}
        onBlur={() => s.engine.up(key)}
      >
        <span className="key-label" style={g.isBlack ? undefined : { top: rowOffset }}>
          {name}
        </span>
      </button>
    );
  };

  return (
    <div
      className="lower-pane"
      onPointerDownCapture={() => s.setActivePane('piano')}
      onFocusCapture={() => s.setActivePane('piano')}
      style={{ '--beat': `${zoom}px`, '--snap': `${zoom * s.grid}px`, '--width': `${length * zoom}px` } as CSSProperties}
    >
      <div className="pane-bar tools">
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
        <Action
          icon="sound"
          label="Audition notes"
          title="Audition notes when clicking, drawing, or changing pitch"
          aria-pressed={s.auditionNotes}
          onClick={() => s.options({ auditionNotes: !s.auditionNotes })}
        />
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
        <Action
          className="pane-collapse-right"
          label={collapsed ? 'Show piano roll' : 'Collapse piano roll'}
          icon={collapsed ? 'up' : 'down'}
          onClick={toggle}
        />
      </div>
      <div className="roll" hidden={collapsed} ref={rollRef} onScroll={e => shared.onPaneScroll(e.currentTarget)}>
        <div className="score">
          <div className="lane ruler">
            <strong className="roll-corner">
              <span>
                {String(midiToNoteName(lowPitch))}–{String(midiToNoteName(highPitch))}
              </span>
            </strong>
            <Ruler s={s} length={length} z={zoom} label="Seek within clip" primary={false} shared={shared} />
          </div>
          <div className="sheet">
            <div className="keys-column">
              <div
                className="keys"
                onPointerDown={handleKeysPointerDown}
                onPointerMove={handleKeysPointerMove}
                onPointerUp={e => releasePointerKey(e.pointerId)}
                onPointerCancel={e => releasePointerKey(e.pointerId)}
                onLostPointerCapture={e => releasePointerKey(e.pointerId)}
              >
                {whiteGeometries.map(renderKeyButton)}
                {blackGeometries.map(renderKeyButton)}
              </div>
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

                    if (s.auditionNotes) {
                      void s.engine.pulseNoteAudition(p, t, 60, 0.8).catch(s.report);
                    }
                  }
                }}
              >
                {range(128).map(i => (
                  <i key={i} data-black={black(127 - i)} data-c={(127 - i) % 12 === 0} />
                ))}
              </button>
              {c.start > 0 && <i className="clip-mask" style={{ left: 0, width: c.start * zoom }} aria-hidden="true" />}
              {c.start + c.length < length && (
                <i
                  className="clip-mask"
                  style={{ left: (c.start + c.length) * zoom, width: (length - (c.start + c.length)) * zoom }}
                  aria-hidden="true"
                />
              )}
              <i className="clip-bound" style={{ left: c.start * zoom }} aria-hidden="true" />
              <i className="clip-bound" style={{ left: (c.start + c.length) * zoom }} aria-hidden="true" />
              {ticks(s, 0, length, zoom, true)}
              {Array.from(t.clips.entries()).map(
                ([clipIndex, other]) =>
                  clipIndex !== s.ci &&
                  Array.from(other.notes.entries()).map(
                    ([k, n]) =>
                      n.beat < other.length && (
                        <i
                          key={`${clipIndex}:${n.beat}:${k}`}
                          className="ghost-note"
                          aria-hidden="true"
                          style={{
                            left: (other.start + n.beat) * zoom,
                            width: Math.max(4, Math.min(n.duration, other.length - n.beat) * zoom - 1),
                            top: (127 - n.note) * row,
                          }}
                        />
                      ),
                  ),
              )}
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
                        left: (c.start + n.beat) * zoom,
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
                        const dx = (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * s.grid;
                        const dy = Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown');

                        if (dy && (n.note + dy < 0 || n.note + dy > 127)) {
                          return;
                        }

                        apply(dx, dy, e.shiftKey);

                        if (dy && !e.shiftKey && s.auditionNotes) {
                          void s.engine.pulseNoteAudition(p, t, clamp(n.note + dy, 0, 127), n.velocity).catch(s.report);
                        }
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
                            const activeNotes = s.selection.length ? s.selection.map(idx => c.notes[idx]).filter(Boolean) : [n];
                            const minBeat = Math.min(...activeNotes.map(v => v.beat));
                            const maxBeat = Math.max(...activeNotes.map(v => v.beat));
                            const minPitch = Math.min(...activeNotes.map(v => v.note));
                            const maxPitch = Math.max(...activeNotes.map(v => v.note));
                            const minDur = Math.min(...activeNotes.map(v => v.duration));
                            let lastPreviewStep = 0;
                            let auditioned = false;

                            drag(
                              e,
                              zoom,
                              s.grid,
                              apply,
                              row,
                              () => {
                                choose(i, 'replace');

                                if (s.auditionNotes) {
                                  void s.engine.pulseNoteAudition(p, t, n.note, n.velocity).catch(s.report);
                                }
                              },
                              {
                                clampMove: (dx, dy, resize) => {
                                  if (resize) {
                                    const minDelta = Math.min(s.grid, minDur) - minDur;

                                    return [Math.max(dx, minDelta), 0];
                                  }

                                  const maxDx = Math.max(0, c.length - s.grid - maxBeat);

                                  return [clamp(dx, -minBeat, maxDx), clamp(dy, -minPitch, 127 - maxPitch)];
                                },
                                onStep: (_dx, dy, resize) => {
                                  if (!resize && dy !== lastPreviewStep && s.auditionNotes) {
                                    lastPreviewStep = dy;
                                    auditioned = true;
                                    void s.engine.startNoteAudition(p, t, clamp(n.note + dy, 0, 127), n.velocity).catch(s.report);
                                  }
                                },
                                onEnd: () => {
                                  if (auditioned) {
                                    s.engine.stopNoteAudition(0.22);
                                  }
                                },
                              },
                            );
                          }
                        }
                      }}
                    >
                      {n.duration * zoom >= 28 && midiToNoteName(n.note)}
                    </button>
                  ),
              )}
              {(p.loop || shared.dragLoop) && (
                <>
                  <i className="loop-guide" data-suspended={loopSuspended} style={{ left: loopStart * zoom }} aria-hidden="true" />
                  <i className="loop-guide" data-suspended={loopSuspended} style={{ left: loopEnd * zoom }} aria-hidden="true" />
                </>
              )}
              {box && <i className="marquee" style={box} />}
              <i className="cursor" />
            </div>
          </div>
        </div>
      </div>
      {velocity && !collapsed && (
        <>
          <input
            type="range"
            className="split vel-split"
            aria-label="Resize velocity lane"
            title="Drag or use arrow keys to resize velocity lane"
            min={44}
            max={220}
            value={velHeight}
            onChange={e => setVelHeight(e.target.valueAsNumber)}
            onPointerDown={e => {
              e.preventDefault();
              const node = e.currentTarget;
              node.focus();
              node.setPointerCapture(e.pointerId);
              const startHeight = velHeight;
              const startY = e.clientY;
              const move = (ev: globalThis.PointerEvent) => setVelHeight(clamp(Math.round(startHeight + (startY - ev.clientY)), 44, 220));
              node.addEventListener('pointermove', move);
              node.addEventListener('lostpointercapture', () => node.removeEventListener('pointermove', move), { once: true });
            }}
          />
          <div className="velocity" ref={stripRef} style={{ height: `${velHeight}px` }}>
            <div className="vrow">
              <strong>
                <span>Velocity</span>
                <Action icon="down" label="Hide velocity lane" onClick={() => setVelocity(false)} />
              </strong>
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
                        style={{ left: (c.start + n.beat) * zoom, height: `${n.velocity * 80}%` }}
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
                <i className="cursor" />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
