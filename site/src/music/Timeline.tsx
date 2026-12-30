import { midiToNoteName, TempoMap } from '@codexo/exojs/audio/music';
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

import { Action, clamp, field, MuteSolo, range, shortcut } from './controls';
import {
  barAlignedClipBounds,
  buildRulerTicks,
  canSplit,
  clampClipResize,
  clipExpressionSegments,
  clipsIn,
  expressionCurve,
  indices,
  type NoteRef,
  type Ref,
  resolveClipAtBeat,
  resolveClipGroupMove,
  same,
  sameNote,
  slice,
  snapValue,
  trackOnlyExpressionPoints,
} from './editing';
import { gainToDbLabel } from './gm';
import type { Clip, Project } from './project';
import { colors, type Session } from './session';

export type Menu =
  | 'File'
  | 'Edit'
  | 'View'
  | 'Export'
  | 'Loop'
  | 'MIDI'
  | 'Track'
  | 'Clip'
  | 'Notes'
  | 'Add track'
  | 'Shortcuts'
  | 'Automation';
export type Show = (name: Menu, e: MouseEvent<HTMLElement>) => void;

export type SharedTimeline = {
  dragLoop?: number[];
  setDragLoop: (loop?: number[]) => void;
  syncScroll: (left: number, source?: HTMLElement | null, manual?: boolean) => void;
  onPaneScroll: (el: HTMLElement) => void;
  zoomTo: (zoom: number) => void;
  fitTimeline: () => void;
  requestPitchFit: () => void;
  pitchFitNonce: number;
  requestCenterC4: () => void;
  centerC4Nonce: number;
  velocityOpen: boolean;
  setVelocityOpen: (open: boolean) => void;
};

type Props = { s: Session; show: Show; shared: SharedTimeline };

const mode = (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
  if (e.shiftKey) {
    return 'extend';
  }

  return e.ctrlKey || e.metaKey ? 'toggle' : 'replace';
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

const clipsPitchRange = (p: Project, refs: Ref[]): [number, number] => {
  let low = 127;
  let high = 0;
  let found = false;

  for (const ref of refs) {
    const c = p.tracks[ref.track]?.clips[ref.clip];

    if (!c) {
      continue;
    }

    for (const n of c.notes) {
      if (n.beat < c.length) {
        found = true;

        if (n.note < low) {
          low = n.note;
        }

        if (n.note > high) {
          high = n.note;
        }
      }
    }
  }

  if (found) {
    return [low, high];
  }

  // Fallback to sibling clips on the first target track if displayed clips are empty
  const firstTrack = p.tracks[refs[0]?.track ?? 0];

  if (firstTrack) {
    for (const c of firstTrack.clips) {
      for (const n of c.notes) {
        if (n.beat < c.length) {
          found = true;
          low = Math.min(low, n.note);
          high = Math.max(high, n.note);
        }
      }
    }
  }

  return found ? [low, high] : [56, 68];
};

const readStoredNumber = (key: string, fallback: number, min: number, max: number) => {
  try {
    const v = Number(localStorage.getItem(key));

    return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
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
  e.preventDefault();
  const target = e.currentTarget;

  if (target.matches('button')) {
    target.focus({ preventScroll: true });
  }

  target.setPointerCapture(e.pointerId);
  let finished = false;
  const move = (ev: globalThis.PointerEvent) => preview(ev.clientX - e.clientX, ev.clientY - e.clientY);

  const onKeyDown = (ev: globalThis.KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      abort();
    }
  };

  const cleanup = () => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', finish);
    target.removeEventListener('pointercancel', abort);
    target.removeEventListener('lostpointercapture', abort);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('blur', abort);

    if (target.hasPointerCapture?.(e.pointerId)) {
      try {
        target.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if capture was already released.
      }
    }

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
  target.addEventListener('pointercancel', abort);
  target.addEventListener('lostpointercapture', abort);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('blur', abort);
};

type ResizeEdge = 'none' | 'start' | 'end';

const dragItem = (
  e: PointerEvent<HTMLElement>,
  zoom: number,
  grid: number,
  snap: boolean,
  done: (dx: number, dy: number, edge: ResizeEdge) => void,
  stepY = 0,
  click?: () => void,
  options?: {
    allowStartResize?: boolean;
    allowAltFree?: boolean;
    origStart?: number;
    origLength?: number;
    groupSelector?: string;
    clampMove?: (dx: number, dy: number, edge: ResizeEdge) => [number, number];
    onStep?: (dx: number, dy: number, edge: ResizeEdge) => void;
    onEnd?: () => void;
  },
) => {
  const target = e.currentTarget;
  const rect = target.getBoundingClientRect();
  let edge: ResizeEdge = 'none';

  if (rect.right - e.clientX < Math.min(9, rect.width * 0.42)) {
    edge = 'end';
  } else if (options?.allowStartResize && rect.width >= 14 && e.clientX - rect.left < Math.min(7, rect.width * 0.28)) {
    edge = 'start';
  }

  const free = (edge !== 'none' || (options?.allowAltFree ?? true)) && e.altKey;
  const origStart = options?.origStart ?? 0;
  const origLength = options?.origLength ?? 0;
  const origEnd = origStart + origLength;

  const computeDelta = (x: number, y: number): [number, number] => {
    const rawBeats = x / zoom;
    let dx: number;

    if (edge === 'end') {
      // Snap only the dragged right edge so start stays 100% invariant.
      const nextEnd = snapValue(origEnd + rawBeats, grid, snap, free);
      dx = nextEnd - origEnd;
    } else if (edge === 'start') {
      // Snap only the dragged left edge so end stays 100% invariant.
      const nextStart = snapValue(origStart + rawBeats, grid, snap, free);
      dx = nextStart - origStart;
    } else {
      const nextStart = snapValue(origStart + rawBeats, grid, snap, free);
      dx = nextStart - origStart;
    }

    let dy = 0;

    if (edge === 'none' && stepY) {
      dy = -Math.round(y / stepY);
    }

    return options?.clampMove ? options.clampMove(dx, dy, edge) : [dx, dy];
  };

  const isTargetSelected = target.getAttribute('aria-pressed') === 'true';
  const peers =
    options?.groupSelector && isTargetSelected
      ? Array.from(
          new Set([
            ...Array.from(target.closest('.lanes, .sheet-body')?.querySelectorAll<HTMLElement>(options.groupSelector) ?? []),
            target,
          ]),
        )
      : [target];

  const savedWidth = target.style.width;

  const resetVisuals = () => {
    target.style.translate = '';

    for (const el of peers) {
      el.style.translate = '';
    }

    if (edge === 'start' || edge === 'end') {
      target.style.width = savedWidth;
    }
  };

  gesture(
    e,
    (x, y) => {
      if (!x && !y) {
        resetVisuals();

        return;
      }

      const [dx, dy] = computeDelta(x, y);
      options?.onStep?.(dx, dy, edge);

      if (edge === 'end') {
        target.style.width = `${Math.max(4, rect.width + dx * zoom)}px`;
      } else if (edge === 'start') {
        const clampedPx = Math.min(rect.width - 4, dx * zoom);
        target.style.translate = `${clampedPx}px 0px`;
        target.style.width = `${Math.max(4, rect.width - clampedPx)}px`;
      } else {
        for (const el of peers) {
          el.style.translate = `${dx * zoom}px ${-dy * stepY}px`;
        }
      }
    },
    (x, y) => {
      resetVisuals();
      options?.onEnd?.();
      const [dx, dy] = computeDelta(x, y);

      if (Math.abs(x) >= 3 || Math.abs(y) >= 3) {
        if (dx || dy) {
          done(dx, dy, edge);
        }
      } else {
        click?.();
      }
    },
    () => {
      resetVisuals();
      options?.onEnd?.();
    },
  );
};

const GridLines = ({ p, length, zoom }: { p: Project; length: number; zoom: number }) => {
  const ticks = buildRulerTicks(p.meter, length, zoom);

  return (
    <>
      {ticks.map(tick =>
        tick.beat > 0 && tick.beat < length && tick.kind !== 'sub' ? (
          <i
            className={tick.kind === 'bar' ? 'bar-line' : 'beat-line'}
            key={`${tick.kind}:${tick.beat}`}
            style={{ left: tick.beat * zoom }}
          />
        ) : null,
      )}
    </>
  );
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
  const [cursor, setCursor] = useState<'pointer' | 'ew-resize' | 'grab' | 'col-resize'>('pointer');
  const start = shared.dragLoop?.[0] ?? p.start;
  const end = shared.dragLoop?.[1] ?? p.end;
  const showLoop = p.loop || !!shared.dragLoop || s.hasAuthoredLoop || p.start > 0 || p.end < s.extent;
  const active = p.loop || !!shared.dragLoop;
  const suspended = p.loop && !shared.dragLoop && s.engine.loopSuspended;
  const ticks = buildRulerTicks(p.meter, length, z, primary ? p.tempo : undefined);
  const snapPos = (px: number, free = false) => clamp(snapValue(px / z, s.grid, s.snap, free), 0, 4096);

  const hitZone = (x: number) => {
    if (!primary) {
      return 'scrub' as const;
    }

    if (showLoop && end > start) {
      const mid = ((start + end) * z) / 2;

      if (x <= mid && Math.abs(x - start * z) <= 10) {
        return 'loop-start' as const;
      }

      if (Math.abs(x - end * z) <= 10) {
        return 'loop-end' as const;
      }

      if (p.loop && x > start * z + 10 && x < end * z - 10) {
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
    const zone = hitZone(e.clientX - rect.left);
    const cursors = {
      'loop-start': 'ew-resize',
      'loop-end': 'ew-resize',
      'loop-move': 'grab',
      scrub: 'pointer',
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
    const zone = hitZone(x);

    if (zone === 'scrub') {
      setCursor('col-resize');
      let moved = false;
      const initialBeat = Math.min(snapPos(x, free), length);
      s.seekFromRuler(initialBeat);
      gesture(
        e,
        dx => {
          if (Math.abs(dx) >= 3) {
            moved = true;
            s.seek(Math.min(snapPos(x + dx, free), length));
          }
        },
        dx => {
          setCursor('pointer');

          if (moved && dx) {
            s.seek(Math.min(snapPos(x + dx, free), length));
          }
        },
        () => setCursor('pointer'),
      );

      return;
    }

    const minSpan = s.snap && !free ? s.grid : 0.05;
    const loopLen = p.end - p.start;

    const boundsFor = (dx: number): [number, number] => {
      if (zone === 'loop-start') {
        // Dragging start edge never alters p.end.
        return [Math.max(0, Math.min(snapPos(x + dx, free), p.end - minSpan)), p.end];
      }

      if (zone === 'loop-end') {
        // Dragging end edge never alters p.start.
        return [p.start, Math.min(4096, Math.max(snapPos(x + dx, free), p.start + minSpan))];
      }

      if (zone === 'loop-move') {
        const delta = snapPos(x + dx, free) - snapPos(x, free);
        const nextStart = clamp(p.start + delta, 0, Math.max(0, 4096 - loopLen));

        return [nextStart, nextStart + loopLen];
      }

      return [snapPos(Math.min(x, x + dx), free), snapPos(Math.max(x, x + dx), free)];
    };

    const dragThreshold = zone === 'loop-create' ? 9 : 5;

    gesture(
      e,
      dx => {
        const [a, b] = boundsFor(dx);
        shared.setDragLoop(Math.abs(dx) >= dragThreshold && b > a ? [a, b] : undefined);
      },
      dx => {
        const [a, b] = boundsFor(dx);

        if (Math.abs(dx) >= dragThreshold && b > a) {
          s.commitLoop(a, b);
        } else {
          s.seekFromRuler(Math.min(snapPos(x, free), length));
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
          ? 'Click to seek · Drag to define, move, or resize loop · Double-click loop to toggle'
          : 'Click or drag to seek · Loop is edited in the Arrangement ruler'
      }
      onPointerMove={onMove}
      onPointerDown={onDown}
      onDoubleClick={e => {
        if (!primary) {
          return;
        }

        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;

        if (showLoop && x >= start * z && x <= end * z) {
          s.toggleLoop();
        }
      }}
      onKeyDown={e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const step = s.snap ? s.grid : 0.25;
          const delta = (e.key === 'ArrowLeft' ? -1 : 1) * step;
          s.seek(clamp(s.engine.beat + delta, 0, length));
        }
      }}
      onClick={e => {
        if (!e.detail) {
          s.seekFromRuler(0);
        }
      }}
    >
      {showLoop && end > start && (
        <span
          className={primary ? 'loop-range' : 'loop-band'}
          data-active={active}
          data-suspended={suspended}
          style={{ left: start * z, width: Math.max(4, (end - start) * z) }}
        >
          {primary && (
            <>
              <i className="loop-handle start" data-loop-handle="start" aria-hidden="true" />
              <i className="loop-handle end" data-loop-handle="end" aria-hidden="true" />
            </>
          )}
        </span>
      )}
      {ticks.map(tick => (
        <span className={`tick ${tick.kind}`} key={`${tick.kind}:${tick.beat}`} style={{ left: tick.beat * z }}>
          {tick.label}
          {tick.timeLabel && <em className="tick-time">{tick.timeLabel}</em>}
        </span>
      ))}
      {p.tempo.slice(1).map(point => (
        <i key={point.beat} className="tempo-flag" title={`${point.bpm} BPM`} style={{ left: point.beat * z }} />
      ))}
      <i className="playhead-cap" aria-hidden="true" />
    </button>
  );
};

export const Arrangement = ({ s, show, shared, arrangeRef }: { arrangeRef: RefObject<HTMLDivElement | null> } & Props) => {
  const p = s.read();
  const z = s.zoom;
  const length = s.navExtent;
  const [rename, setRename] = useState(-1);
  const [marquee, setMarquee] = useState<CSSProperties>();
  const lanesRef = useRef<HTMLDivElement>(null);
  const sel = s.focus;
  const tempo = new TempoMap(p.tempo);
  const marked = new Set(sel.kind === 'clips' ? sel.items.map(x => x.track * 512 + x.clip) : []);
  const loopStart = shared.dragLoop?.[0] ?? p.start;
  const loopEnd = shared.dragLoop?.[1] ?? p.end;
  const showLoop = p.loop || !!shared.dragLoop || s.hasAuthoredLoop || p.start > 0 || p.end < s.extent;
  const loopActive = p.loop || !!shared.dragLoop;
  const loopSuspended = p.loop && !shared.dragLoop && s.engine.loopSuspended;
  const splitAllowed = canSplit(p, sel, s.engine.beat);
  const signature = `${String(p.meter[0].numerator)}/${String(p.meter[0].denominator)}`;

  const startClipMarquee = (e: PointerEvent<HTMLDivElement>, trackIndex: number) => {
    if (e.button !== 0 || (e.target instanceof Element && e.target.closest('.clip, .head'))) {
      return;
    }

    const lanesEl = lanesRef.current;

    if (!lanesEl) {
      return;
    }

    const lanesRect = lanesEl.getBoundingClientRect();
    const headEl = lanesEl.querySelector<HTMLElement>('.ruler strong');
    const headWidth = headEl?.offsetWidth ?? 168;
    const rulerHeight = lanesEl.querySelector<HTMLElement>('.ruler')?.offsetHeight ?? 28;
    const railRect = e.currentTarget.getBoundingClientRect();
    const rowHeight = Math.max(40, railRect.height + 1);
    const startX = e.clientX - lanesRect.left - headWidth;
    const startY = e.clientY - lanesRect.top - rulerHeight;
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const existingClips = additive && sel.kind === 'clips' ? sel.items : [];

    const boxFor = (dx: number, dy: number) => {
      const left = Math.max(0, Math.min(startX, startX + dx));
      const right = Math.max(0, Math.max(startX, startX + dx));
      const top = Math.max(0, Math.min(startY, startY + dy));
      const bottom = Math.max(0, Math.max(startY, startY + dy));

      return { left, top, width: right - left, height: bottom - top, right, bottom };
    };

    gesture(
      e,
      (dx, dy) => {
        if (Math.abs(dx) < 4 && Math.abs(dy) < 4) {
          setMarquee(undefined);

          return;
        }

        const b = boxFor(dx, dy);
        setMarquee({ left: headWidth + b.left, top: rulerHeight + b.top, width: b.width, height: b.height });
      },
      (dx, dy) => {
        setMarquee(undefined);

        if (Math.abs(dx) < 4 && Math.abs(dy) < 4) {
          s.select(trackIndex);

          return;
        }

        const b = boxFor(dx, dy);
        const startBeat = clamp(b.left / z, 0, 4095.998);
        const endBeat = clamp(Math.max(startBeat + 0.002, b.right / z), startBeat + 0.002, 4096);
        const firstTrack = clamp(Math.floor(b.top / rowHeight), 0, p.tracks.length - 1);
        const lastTrack = clamp(Math.floor(Math.max(b.top, b.bottom - 1) / rowHeight), 0, p.tracks.length - 1);
        const hit = clipsIn(p, slice(startBeat, endBeat, indices(firstTrack, lastTrack)));
        const merged = [...existingClips];

        for (const ref of hit) {
          if (!merged.some(other => same(other, ref))) {
            merged.push(ref);
          }
        }

        if (merged.length) {
          s.applySelection({ kind: 'clips', items: merged });
        } else if (!additive) {
          s.editSelection('clear');
        }
      },
      () => setMarquee(undefined),
    );
  };

  return (
    <div className="top-pane" onPointerDownCapture={() => s.setActivePane('arrange')} onFocusCapture={() => s.setActivePane('arrange')}>
      <div className="pane-bar arrange-bar">
        <h2>Arrangement</h2>
        <Action disabled={s.bridge?.enabled} label="Add track" icon="plus" onClick={e => show('Add track', e)} />
        <div className="meter-group" inert={s.bridge?.enabled}>
          {field('BPM', p.tempo[0].bpm, n => s.run({ name: 'set_tempo', bpm: n }), 20, 400, 1)}
          <select
            aria-label="Meter"
            title="Time signature"
            value={signature}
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
        <div className="snap-group">
          <Action
            icon="magnet"
            label="Snap"
            title={s.snap ? 'Snap to grid (on) · Hold Alt for temporary free drag' : 'Snap to grid (off) · Free editing'}
            aria-pressed={s.snap}
            onClick={() => s.options({ snap: !s.snap })}
          />
          <select
            aria-label="Grid"
            title="Shared snap resolution"
            value={s.grid}
            onChange={e => s.options({ grid: Number(e.target.value) })}
          >
            {[1, 0.5, 0.25, 0.125].map(n => (
              <option key={n} value={n}>
                1/{4 / n}
              </option>
            ))}
          </select>
        </div>
        <Action
          label="Split at cursor"
          title={splitAllowed ? shortcut('Split at cursor (Ctrl E)') : 'Select a clip or note covering the playhead to split'}
          icon="split"
          disabled={s.bridge?.enabled === true || !splitAllowed}
          onClick={() => s.editSelection('split')}
        />
        <Action
          disabled={s.bridge?.enabled}
          label="Expression and tempo"
          title="Edit expression and tempo at the cursor"
          icon="wave"
          onClick={e => show('Automation', e)}
        />
        <div className="grow" />
        <Action label="Follow playhead" aria-pressed={s.follow} icon="follow" onClick={() => s.options({ follow: !s.follow })} />
        <div className="zoom-controls">
          <Action label="Zoom out" title="Zoom out (-)" icon="minus" onClick={() => shared.zoomTo(z * 0.8)} />
          {field(
            'Timeline zoom',
            Number(z.toFixed(4)),
            n => shared.zoomTo(n),
            s.minZoom,
            Math.max(240, Math.ceil(s.minZoom * 2)),
            'any',
            true,
          )}
          <Action label="Zoom in" title="Zoom in (+)" icon="plus" onClick={() => shared.zoomTo(z * 1.25)} />
          <button
            type="button"
            className="fit-btn"
            aria-label="Fit timeline"
            aria-pressed={s.manualZoom === undefined}
            title="Fit arrangement to view"
            onClick={shared.fitTimeline}
          >
            Fit
          </button>
        </div>
      </div>
      <div className="arrange" ref={arrangeRef} onScroll={e => shared.onPaneScroll(e.currentTarget)}>
        <div className="lanes" ref={lanesRef} style={{ '--width': `${length * z}px`, '--beat': `${z}px` } as CSSProperties}>
          <div className="lane ruler">
            <strong>
              Tracks <span>{p.tracks.length}</span>
            </strong>
            <Ruler s={s} length={length} z={z} label="Seek" primary shared={shared} />
          </div>
          {Array.from(p.tracks.entries()).map(([i, t]) => {
            const trackCurve = t.controls.some(v => v.expression !== undefined) ? expressionCurve(t, tempo) : [];
            const trackOnlyPts = trackOnlyExpressionPoints(t);

            return (
              <div
                className="lane"
                key={i}
                style={{ '--tone': colors[t.color] } as CSSProperties}
                onPointerDown={e => startClipMarquee(e, i)}
              >
                <div
                  className="head"
                  data-current={s.selectedTracks.includes(i)}
                  onContextMenu={e => {
                    s.run({ name: 'select_track', track: i, mode: 'keep' });
                    show('Track', e);
                  }}
                >
                  <div className="head-main">
                    <div className="row head-top">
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
                            s.run({ name: 'select_track', track: i, mode: mode(e) });
                            shared.requestPitchFit();
                          }}
                          onDoubleClick={() => setRename(i)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              s.run({ name: 'select_track', track: i, mode: mode(e) });
                              shared.requestPitchFit();
                            }

                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                              e.preventDefault();
                              s.run({ name: 'select_track', track: i, mode: 'keep' });
                              s.move(0, e.key === 'ArrowDown' ? 1 : -1);
                            }

                            if (e.key === 'F2') {
                              if (!s.bridge?.enabled) {
                                setRename(i);
                              }
                            }
                          }}
                        >
                          <b>{t.name}</b>
                        </button>
                      )}
                      <div className="row head-actions">
                        <MuteSolo s={s} index={i} />
                        <Action
                          disabled={s.bridge?.enabled}
                          label={`Track options ${i + 1}`}
                          icon="more"
                          onClick={e => {
                            s.run({ name: 'select_track', track: i, mode: 'keep' });
                            show('Track', e);
                          }}
                        />
                      </div>
                    </div>
                    <div className="row head-bottom">
                      <small title={`${t.instrument} · Ch ${t.channel + 1}`}>
                        {t.instrument} · Ch {t.channel + 1}
                      </small>
                      <input
                        type="range"
                        className="head-vol"
                        aria-label={`${t.name} track volume`}
                        title={`${t.name} volume (${gainToDbLabel(t.volume)})`}
                        min={0}
                        max={1}
                        step={0.01}
                        disabled={s.bridge?.enabled}
                        value={t.volume}
                        onPointerDown={e => e.stopPropagation()}
                        onChange={e =>
                          s.change(d => {
                            d.tracks[i].volume = e.target.valueAsNumber;
                          }, 'mix')
                        }
                      />
                    </div>
                  </div>
                </div>
                <div className="rail" data-current={s.selectedTracks.includes(i)}>
                  <GridLines p={p} length={length} zoom={z} />
                  {s.bridge?.range?.tracks.includes(i) && (
                    <i
                      className="agent-range"
                      aria-hidden="true"
                      style={{ left: s.bridge.range.start * z, width: (s.bridge.range.end - s.bridge.range.start) * z }}
                    />
                  )}
                  {Array.from(t.clips.entries()).map(([j, c]) => (
                    <button
                      key={j}
                      className="clip"
                      data-changed={s.bridge?.changes?.clips.has(c)}
                      aria-label={`${t.name} clip ${j + 1}`}
                      aria-pressed={marked.has(i * 512 + j)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          s.run({ name: 'select_clip', track: i, clip: j, mode: mode(e) });
                        }

                        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                          e.preventDefault();
                          s.run({ name: 'select_clip', track: i, clip: j, mode: 'keep' });
                          s.move(0, e.key === 'ArrowDown' ? 1 : -1);
                        }

                        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                          e.preventDefault();
                          const step = s.snap ? s.grid : 0.25;
                          s.run({ name: 'select_clip', track: i, clip: j, mode: 'keep' });
                          s.move(e.key === 'ArrowRight' ? step : -step, 0, e.shiftKey);
                        }
                      }}
                      data-muted={t.muted}
                      style={{ left: c.start * z, width: Math.max(5, c.length * z - 2) }}
                      onContextMenu={e => {
                        s.run({ name: 'select_clip', track: i, clip: j, mode: 'keep' });
                        show('Clip', e);
                      }}
                      onClick={e => {
                        if (!e.detail) {
                          s.run({ name: 'select_clip', track: i, clip: j, mode: mode(e) });
                        }
                      }}
                      onPointerDown={e => {
                        if (e.button !== 0) {
                          return;
                        }

                        e.stopPropagation();
                        const choice = mode(e);
                        s.run({ name: 'select_clip', track: i, clip: j, mode: choice === 'replace' ? 'keep' : choice });

                        if (s.bridge?.enabled || choice !== 'replace') {
                          return;
                        }

                        const selectedClips =
                          s.focus.kind === 'clips' && s.focus.items.some(ref => same(ref, { track: i, clip: j }))
                            ? s.focus.items
                            : [{ track: i, clip: j }];
                        const minDur = s.snap && !e.altKey ? s.grid : 0.05;

                        dragItem(
                          e,
                          z,
                          s.grid,
                          s.snap,
                          (dx, dy, edge) => {
                            if (e.altKey && edge === 'none') {
                              s.cloneClips(dx, -dy);
                            } else {
                              s.move(dx, -dy, edge !== 'none');
                            }
                          },
                          e.currentTarget.parentElement!.clientHeight + 1,
                          () => {
                            s.run({ name: 'select_clip', track: i, clip: j, mode: 'replace' });
                          },
                          {
                            allowAltFree: false,
                            origStart: c.start,
                            origLength: c.length,
                            groupSelector: '.clip[aria-pressed="true"]',
                            clampMove: (dx, dy, edge) => {
                              if (edge === 'end') {
                                return [clampClipResize(p, selectedClips, dx, minDur), 0];
                              }

                              const resolved = resolveClipGroupMove(p, selectedClips, dx, -dy, { clone: e.altKey });

                              return [resolved.dx, -resolved.rowDelta];
                            },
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
                      {(() => {
                        const segs = clipExpressionSegments(t, c, trackCurve);

                        if (!segs.length) {
                          return null;
                        }

                        return (
                          <svg className="clip-dynamics" viewBox="0 0 100 16" preserveAspectRatio="none" aria-hidden="true">
                            <polyline
                              points={segs
                                .map(v =>
                                  [
                                    `${(v.beat / c.length) * 100},${15 - v.from * 13}`,
                                    `${(v.end / c.length) * 100},${15 - v.to * 13}`,
                                  ].join(' '),
                                )
                                .join(' ')}
                            />
                          </svg>
                        );
                      })()}
                    </button>
                  ))}
                  {trackOnlyPts.length > 0 && (
                    <svg className="dynamics-track" width={length * z} height="16" aria-hidden="true">
                      {trackCurve
                        .filter(seg => !t.clips.some(cl => seg.beat >= cl.start - 1e-6 && seg.end <= cl.start + cl.length + 1e-6))
                        .map(v => (
                          <line
                            key={`seg:${v.beat}:${v.end}:${v.from}:${v.to}`}
                            x1={v.beat * z}
                            y1={15 - v.from * 13}
                            x2={v.end * z}
                            y2={15 - v.to * 13}
                          />
                        ))}
                      {trackOnlyPts.map(pt => (
                        <circle
                          key={`pt:${pt.beat}:${pt.expression}:${pt.transition}`}
                          cx={(pt.beat + pt.transition) * z}
                          cy={15 - pt.expression * 13}
                          r="2.2"
                        />
                      ))}
                    </svg>
                  )}
                </div>
              </div>
            );
          })}
          {showLoop && loopEnd > loopStart && (
            <>
              <i
                className="loop-guide"
                data-active={loopActive}
                data-suspended={loopSuspended}
                style={{ left: `calc(var(--head) + ${loopStart * z}px)` }}
                aria-hidden="true"
              />
              <i
                className="loop-guide"
                data-active={loopActive}
                data-suspended={loopSuspended}
                style={{ left: `calc(var(--head) + ${loopEnd * z}px)` }}
                aria-hidden="true"
              />
            </>
          )}
          {marquee && <i className="marquee" style={marquee} />}
          <i className="cursor" />
        </div>
      </div>
    </div>
  );
};

export const Piano = ({
  s,
  show,
  shared,
  rollRef,
  stripRef,
}: {
  rollRef: RefObject<HTMLDivElement | null>;
  stripRef: RefObject<HTMLDivElement | null>;
} & Props) => {
  const p = s.read();
  const c = s.clip;
  const t = s.track;
  const zoom = s.zoom;
  const length = s.navExtent;
  const displayedClips = s.pianoClips;
  const [tool, setTool] = useState<'pencil' | 'cursor' | 'erase'>('pencil');
  const [velHeight, setVelHeight] = useState(() => readStoredNumber('studio-vel-height', 68, 44, 220));
  const [box, setBox] = useState<CSSProperties>();
  const [activeKeys, setActiveKeys] = useState<number[]>([]);
  const pointerKeysRef = useRef(new Map<number, number>());
  const lastViewRef = useRef({ trackKey: '', history: s.history, nonce: -1 });
  const lastCenterRef = useRef(0);
  const skipRecenterRef = useRef(false);
  const selectedNotes = s.selectedNotes;
  const selectedKeySet = new Set(selectedNotes.map(ref => `${ref.track}:${ref.clip}:${ref.index}`));
  const hasSelected = selectedNotes.length > 0;
  const loopStart = shared.dragLoop?.[0] ?? p.start;
  const loopEnd = shared.dragLoop?.[1] ?? p.end;
  const showLoop = p.loop || !!shared.dragLoop || s.hasAuthoredLoop || p.start > 0 || p.end < s.extent;
  const loopActive = p.loop || !!shared.dragLoop;
  const loopSuspended = p.loop && !shared.dragLoop && s.engine.loopSuspended;
  const [lowPitch, highPitch] = clipsPitchRange(p, displayedClips);
  const velocity = shared.velocityOpen;
  // Keyed by displayed track set + active track so switching sibling clips on the same track never jumps scroll axes!
  const trackViewKey = `${[...new Set(displayedClips.map(r => r.track))].join(',')}@${s.index}`;
  const hasTrackOverlap = t.clips.some((a, ai) =>
    t.clips.some((b, bi) => bi > ai && a.start < b.start + b.length && b.start < a.start + a.length),
  );

  useEffect(() => {
    try {
      localStorage.setItem('studio-vel-height', String(velHeight));
    } catch {
      return;
    }
  }, [velHeight]);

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
      const proj = s.read();
      const [lo, hi] = clipsPitchRange(proj, s.pianoClips);
      const rulerHeight = el.querySelector<HTMLElement>('.ruler')?.offsetHeight ?? 28;
      const visibleHeight = Math.max(80, el.clientHeight - rulerHeight);

      let targetLo = lo;
      let targetHi = hi;

      // When the full track pitch span exceeds the visible viewport (e.g. Viola across all 3 clips with Velocity open),
      // frame the active clip's notes (or median/visible-window pitches) instead of pinning to a distant high peak.
      if ((hi - lo + 4) * row > visibleHeight) {
        const activeClipObj = proj.tracks[s.index]?.clips[s.ci];
        const activePitches = activeClipObj ? activeClipObj.notes.filter(n => n.beat < activeClipObj.length).map(n => n.note) : [];

        if (activePitches.length) {
          targetLo = Math.min(...activePitches);
          targetHi = Math.max(...activePitches);
        } else {
          const allPitches: number[] = [];

          for (const ref of s.pianoClips) {
            const cl = proj.tracks[ref.track]?.clips[ref.clip];

            if (!cl) {
              continue;
            }

            for (const n of cl.notes) {
              if (n.beat < cl.length) {
                allPitches.push(n.note);
              }
            }
          }

          if (allPitches.length) {
            allPitches.sort((a, b) => a - b);
            const q1 = allPitches[Math.floor(allPitches.length * 0.25)];
            const q3 = allPitches[Math.floor(allPitches.length * 0.75)];
            targetLo = q1;
            targetHi = q3;
          }
        }
      }

      const mid = (targetLo + targetHi) / 2;
      const centered = (127 - mid) * row - visibleHeight / 2 + row / 2;
      const topPadding = (127 - Math.min(127, targetHi + 1)) * row;
      const target = (targetHi - targetLo + 2) * row > visibleHeight ? topPadding : centered;
      el.scrollTop = clamp(Math.round(target), 0, Math.max(0, 128 * row - visibleHeight));
    },
    [s],
  );

  const jumpFullRange = useCallback(() => {
    const el = rollRef.current;

    if (!el) {
      return;
    }

    const rulerHeight = el.querySelector<HTMLElement>('.ruler')?.offsetHeight ?? 28;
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
    const switchedTrack = prev.trackKey !== trackViewKey || prev.history !== s.history;
    const requested = prev.nonce !== shared.pitchFitNonce;

    if (el && (switchedTrack || requested)) {
      lastViewRef.current = { trackKey: trackViewKey, history: s.history, nonce: shared.pitchFitNonce };

      if (skipRecenterRef.current) {
        skipRecenterRef.current = false;

        return;
      }

      fitPitchViewport(el);
    }
  }, [s, trackViewKey, rollRef, shared.pitchFitNonce, fitPitchViewport]);

  // All displayed notes across all active Arrangement-selected clips, ordered deterministically.
  const displayedNotes: Array<{ ref: NoteRef; clip: Clip; tone: string }> = [];

  for (const clipRef of displayedClips) {
    const trackObj = p.tracks[clipRef.track];
    const clipObj = trackObj?.clips[clipRef.clip];

    if (!trackObj || !clipObj) {
      continue;
    }

    const tone = colors[trackObj.color];

    clipObj.notes.forEach((n, index) => {
      if (n.beat < clipObj.length) {
        displayedNotes.push({ ref: { track: clipRef.track, clip: clipRef.clip, index }, clip: clipObj, tone });
      }
    });
  }

  const selectNoteRef = (ref: NoteRef, selectionMode: 'replace' | 'toggle' | 'extend' | 'keep') => {
    const current = s.selectedNotes;
    const exists = current.some(item => sameNote(item, ref));

    if (selectionMode === 'keep' && exists) {
      return;
    }

    if (selectionMode === 'toggle') {
      const next = exists ? current.filter(item => !sameNote(item, ref)) : [...current, ref];
      s.setSelectedNotes(next);

      return;
    }

    if (selectionMode === 'extend' && current.length) {
      const anchor = current[0];
      const anchorClip = p.tracks[anchor.track]?.clips[anchor.clip];
      const targetClip = p.tracks[ref.track]?.clips[ref.clip];

      if (anchorClip && targetClip && anchorClip.notes[anchor.index] && targetClip.notes[ref.index]) {
        const aBeat = anchorClip.start + anchorClip.notes[anchor.index].beat;
        const bBeat = targetClip.start + targetClip.notes[ref.index].beat;
        const lo = Math.min(aBeat, bBeat);
        const hi = Math.max(aBeat, bBeat);
        const span = displayedNotes
          .filter(entry => {
            const abs = entry.clip.start + entry.clip.notes[entry.ref.index].beat;

            return abs >= lo - 1e-6 && abs <= hi + 1e-6;
          })
          .map(entry => entry.ref);
        s.setSelectedNotes([anchor, ...span.filter(item => !sameNote(item, anchor))]);

        return;
      }
    }

    s.setSelectedNotes([ref]);
  };

  const resolveDrawClip = (rawBeat: number): Ref | undefined => {
    // Track-centric hybrid rule: resolve strictly on the active draw-target track; never fall back to another track!
    const resolved = resolveClipAtBeat(t, rawBeat, s.ci);

    if (resolved.kind === 'clip') {
      return { track: s.index, clip: resolved.clip };
    }

    return undefined;
  };

  const draw = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) {
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (tool === 'erase') {
      return;
    }

    if (tool === 'cursor' || e.shiftKey || e.ctrlKey || e.metaKey) {
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      const prior = additive ? s.selectedNotes : [];

      const boxFor = (dx: number, dy: number) => ({
        left: Math.min(x, x + dx),
        top: Math.min(y, y + dy),
        width: Math.abs(dx),
        height: Math.abs(dy),
      });

      gesture(
        e,
        (dx, dy) => setBox(dx || dy ? boxFor(dx, dy) : undefined),
        (dx, dy) => {
          setBox(undefined);

          if (Math.abs(dx) < 3 && Math.abs(dy) < 3) {
            if (!additive) {
              s.editSelection('clear');
            }

            return;
          }

          const b = boxFor(dx, dy);
          const found: NoteRef[] = [];

          for (const entry of displayedNotes) {
            const n = entry.clip.notes[entry.ref.index];
            const nLeft = (entry.clip.start + n.beat) * zoom;
            const nRight = (entry.clip.start + n.beat + n.duration) * zoom;
            const nTop = (127 - n.note) * row;
            const nBottom = (128 - n.note) * row;

            if (nLeft < b.left + b.width && nRight > b.left && nTop < b.top + b.height && nBottom > b.top) {
              found.push(entry.ref);
            }
          }

          s.setSelectedNotes([...prior, ...found]);
        },
        () => setBox(undefined),
      );

      return;
    }

    const rawBeat = x / zoom;
    const targetRef = resolveDrawClip(rawBeat);
    const free = e.altKey;
    const note = clamp(127 - Math.floor(y / row), 0, 127);

    if (!targetRef) {
      // Auto-create a bar-aligned clip on the active draw-target track without overlapping neighboring clips.
      const createdBounds = barAlignedClipBounds(p, s.index, rawBeat, s.snap && !free ? s.grid : 0.25);

      if (!createdBounds) {
        return;
      }

      const rawLocal = rawBeat - createdBounds.start;
      const localBeat =
        s.snap && !free
          ? clamp(Math.floor(rawLocal / s.grid) * s.grid, 0, Math.max(0, createdBounds.length - 0.02))
          : clamp(snapValue(rawLocal, s.grid, false, true), 0, Math.max(0, createdBounds.length - 0.02));
      const minDur = s.snap && !free ? s.grid : Math.min(0.25, s.grid);
      const maxDuration = Math.max(0.02, createdBounds.length - localBeat);

      const durationForNew = (dx: number) => {
        if (Math.abs(dx) < 4) {
          return clamp(s.grid, 0.02, maxDuration);
        }

        const rawDur = dx / zoom;
        const dur =
          s.snap && !free ? Math.max(s.grid, Math.round(rawDur / s.grid) * s.grid) : Math.max(0.02, snapValue(rawDur, s.grid, false, true));

        return clamp(Math.max(s.snap && !free ? minDur : 0.02, dur), 0.02, maxDuration);
      };

      setBox({
        left: (createdBounds.start + localBeat) * zoom,
        top: (127 - note) * row,
        width: clamp(s.grid, 0.02, maxDuration) * zoom,
        height: row,
      });

      if (s.auditionNotes) {
        void s.engine.startNoteAudition(p, t, note, 0.8).catch(s.report);
      }

      gesture(
        e,
        dx =>
          setBox({
            left: (createdBounds.start + localBeat) * zoom,
            top: (127 - note) * row,
            width: durationForNew(dx) * zoom,
            height: row,
          }),
        dx => {
          setBox(undefined);

          if (s.auditionNotes) {
            s.engine.stopNoteAudition(0.16);
          }

          const duration = durationForNew(dx);
          skipRecenterRef.current = true;
          s.createClipAndAddNote(s.index, createdBounds.start, createdBounds.length, localBeat, note, duration, 0.8);
        },
        () => {
          setBox(undefined);

          if (s.auditionNotes) {
            s.engine.stopNoteAudition(0.16);
          }
        },
      );

      return;
    }

    const targetTrack = p.tracks[targetRef.track];
    const targetClip = targetTrack.clips[targetRef.clip];

    if (targetRef.track !== s.index || targetRef.clip !== s.ci) {
      skipRecenterRef.current = true;
      s.setDrawTarget(targetRef);
    }

    const rawLocal = rawBeat - targetClip.start;
    const localBeat =
      s.snap && !free
        ? Math.floor(rawLocal / s.grid) * s.grid
        : clamp(snapValue(rawLocal, s.grid, false, true), 0, Math.max(0, targetClip.length - 0.02));

    if (localBeat < 0 || localBeat >= targetClip.length) {
      return;
    }

    // Click-on-existing-note protection: never silently stack an accidental duplicate on an existing note at the clicked beat & pitch.
    const existingIdx = targetClip.notes.findIndex(
      existing =>
        existing.note === note &&
        existing.beat <= rawLocal + 1e-6 &&
        existing.beat + Math.min(existing.duration, targetClip.length - existing.beat) > rawLocal + 1e-6,
    );

    if (existingIdx >= 0 && !free) {
      const existingRef: NoteRef = { track: targetRef.track, clip: targetRef.clip, index: existingIdx };
      selectNoteRef(existingRef, 'replace');

      if (s.auditionNotes) {
        void s.engine.pulseNoteAudition(p, targetTrack, note, targetClip.notes[existingIdx].velocity).catch(s.report);
      }

      return;
    }

    // Bounded auto-extend ceiling: allow dragging note duration beyond clip edge up to next sibling clip on same track.
    let rightLimit = 4096;

    for (const other of targetTrack.clips) {
      if (other !== targetClip && other.start >= targetClip.start + targetClip.length - 1e-6 && other.start < rightLimit) {
        rightLimit = other.start;
      }
    }

    const remaining = rightLimit - (targetClip.start + localBeat);

    if (remaining <= 0) {
      return;
    }

    const minFloor = Math.min(0.02, remaining);
    const minDur = s.snap && !free ? Math.min(s.grid, remaining) : Math.min(0.25, s.grid, remaining);
    const maxDuration = remaining;

    const durationFor = (dx: number) => {
      if (Math.abs(dx) < 4) {
        return clamp(s.grid, minFloor, maxDuration);
      }

      const rawDur = dx / zoom;
      const dur =
        s.snap && !free
          ? Math.max(minDur, Math.round(rawDur / s.grid) * s.grid)
          : Math.max(minFloor, snapValue(rawDur, s.grid, false, true));

      return clamp(Math.max(s.snap && !free ? minDur : minFloor, dur), minFloor, maxDuration);
    };

    setBox({
      left: (targetClip.start + localBeat) * zoom,
      top: (127 - note) * row,
      width: clamp(s.grid, minFloor, maxDuration) * zoom,
      height: row,
    });

    if (s.auditionNotes) {
      void s.engine.startNoteAudition(p, targetTrack, note, 0.8).catch(s.report);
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
          s.engine.stopNoteAudition(0.16);
        }

        const duration = durationFor(dx);
        const absEnd = targetClip.start + localBeat + duration;

        if (absEnd > targetClip.start + targetClip.length) {
          // Single undoable transaction: extend clip within valid bounds + insert note.
          const beforeCount = s.read().tracks[targetRef.track].clips[targetRef.clip].notes.length;
          s.change(d => {
            const cl = d.tracks[targetRef.track].clips[targetRef.clip];
            cl.length = Math.min(rightLimit - cl.start, Math.max(cl.length, localBeat + duration));
            cl.notes.push({ beat: localBeat, note, duration, velocity: 0.8 });
          });

          if (s.read().tracks[targetRef.track].clips[targetRef.clip].notes.length > beforeCount) {
            s.setSelectedNotes([{ track: targetRef.track, clip: targetRef.clip, index: beforeCount }]);
            s.syncHistoryAfter();
          }

          return;
        }

        const beforeCount = s.read().tracks[targetRef.track].clips[targetRef.clip].notes.length;
        s.run({ name: 'add_note', track: targetRef.track, clip: targetRef.clip, beat: localBeat, note, duration, velocity: 0.8 });

        if (s.read().tracks[targetRef.track].clips[targetRef.clip].notes.length > beforeCount) {
          s.setSelectedNotes([{ track: targetRef.track, clip: targetRef.clip, index: beforeCount }]);
          s.syncHistoryAfter();
        }
      },
      () => {
        setBox(undefined);

        if (s.auditionNotes) {
          s.engine.stopNoteAudition(0.16);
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

  const activeTargetValue = `${s.index}:${s.ci}`;
  const beatGridCss = zoom >= 8 ? `${zoom}px` : '0px';
  const snapGridCss = zoom * s.grid >= 6 ? `${zoom * s.grid}px` : '0px';

  return (
    <div
      className="lower-pane"
      onPointerDownCapture={() => s.setActivePane('piano')}
      onFocusCapture={() => s.setActivePane('piano')}
      style={{ '--beat': beatGridCss, '--snap': snapGridCss, '--width': `${length * zoom}px` } as CSSProperties}
    >
      <div className="pane-bar tools">
        {displayedClips.length > 1 ? (
          <label className="draw-target-select" title="Active destination track and clip for newly drawn notes">
            <i className="target-dot" style={{ background: colors[t.color] }} aria-hidden="true" />
            <select
              aria-label="Draw target"
              value={activeTargetValue}
              onChange={e => {
                const [tr, cl] = e.target.value.split(':').map(Number);
                s.setDrawTarget({ track: tr, clip: cl });
              }}
            >
              {displayedClips.map(ref => (
                <option key={`${ref.track}:${ref.clip}`} value={`${ref.track}:${ref.clip}`}>
                  {p.tracks[ref.track].name} {String(ref.clip + 1).padStart(2, '0')}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="draw-target-pill" title="Active destination clip for drawing notes">
            <i className="target-dot" style={{ background: colors[t.color] }} aria-hidden="true" />
            <span>
              {t.name} {String(s.ci + 1).padStart(2, '0')}
            </span>
          </span>
        )}
        <div className="segments">
          {(['pencil', 'cursor', 'erase'] as const).map((k, i) => (
            <Action
              key={k}
              label={['Draw', 'Select notes', 'Erase notes'][i]}
              icon={k}
              disabled={s.bridge?.enabled && k !== 'cursor'}
              aria-pressed={s.bridge?.enabled ? k === 'cursor' : tool === k}
              onClick={() => setTool(k)}
            />
          ))}
        </div>
        <Action
          icon="sound"
          label="Audition notes"
          title="Audition notes while holding, drawing, or changing pitch"
          aria-pressed={s.auditionNotes}
          onClick={() => s.options({ auditionNotes: !s.auditionNotes })}
        />
        <Action
          icon="quantize"
          label="Quantize"
          title="Quantize selected notes (Q)"
          disabled={s.bridge?.enabled === true || !hasSelected}
          onClick={() => s.quantize()}
        />
        <Action icon="velocity" label="Velocity lane" aria-pressed={velocity} onClick={() => shared.setVelocityOpen(!velocity)} />
        <Action label="Note actions" icon="more" onClick={e => show('Notes', e)} />
        {hasTrackOverlap && (
          <small className="overlap-pill" title="Overlapping clips exist on this track; new notes target the selected Draw target">
            Overlap → {String(s.ci + 1).padStart(2, '0')}
          </small>
        )}
        <div className="grow" />
        <small className="notes-summary" data-notes-summary>
          {hasSelected ? `${selectedNotes.length} selected · ${displayedNotes.length} notes` : `${displayedNotes.length} notes`}
        </small>
      </div>
      <div className="roll" ref={rollRef} onScroll={e => shared.onPaneScroll(e.currentTarget)}>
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
                disabled={s.bridge?.enabled}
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
              <i className="clip-active-band" style={{ left: c.start * zoom, width: c.length * zoom }} aria-hidden="true" />
              {displayedClips.map(ref => {
                const clipObj = p.tracks[ref.track].clips[ref.clip];
                const tone = colors[p.tracks[ref.track].color];
                const isTarget = ref.track === s.index && ref.clip === s.ci;

                return (
                  <span key={`bounds:${ref.track}:${ref.clip}`} style={{ '--tone': tone } as CSSProperties}>
                    <i className="clip-bound" data-active={isTarget} style={{ left: clipObj.start * zoom }} aria-hidden="true" />
                    <i
                      className="clip-bound"
                      data-active={isTarget}
                      style={{ left: (clipObj.start + clipObj.length) * zoom }}
                      aria-hidden="true"
                    />
                  </span>
                );
              })}
              <GridLines p={p} length={length} zoom={zoom} />
              {s.bridge?.range && displayedClips.some(ref => s.bridge?.range?.tracks.includes(ref.track)) && (
                <i
                  className="agent-range"
                  aria-hidden="true"
                  style={{ left: s.bridge.range.start * zoom, width: (s.bridge.range.end - s.bridge.range.start) * zoom }}
                />
              )}
              {displayedNotes.map(({ ref, clip: noteClip, tone }) => {
                const n = noteClip.notes[ref.index];
                const keyStr = `${ref.track}:${ref.clip}:${ref.index}`;
                const isSelected = selectedKeySet.has(keyStr);
                const noteTrack = p.tracks[ref.track];
                const effectiveDur = Math.min(n.duration, noteClip.length - n.beat);
                const isTrimmed = n.duration - effectiveDur > 1e-6;
                const trimmedTailW = isTrimmed ? Math.max(2, (n.duration - effectiveDur) * zoom) : 0;

                return (
                  <span key={keyStr}>
                    {isTrimmed && (
                      <i
                        className="note-trimmed-tail"
                        style={
                          {
                            '--note-tone': tone,
                            left: (noteClip.start + n.beat + effectiveDur) * zoom,
                            width: trimmedTailW,
                            top: (127 - n.note) * row,
                          } as CSSProperties
                        }
                        aria-hidden="true"
                      />
                    )}
                    <button
                      className="note"
                      data-changed={s.bridge?.changes?.notes.has(n)}
                      data-track={ref.track}
                      data-clip={ref.clip}
                      data-trimmed={isTrimmed}
                      aria-label={`Note ${n.note}`}
                      aria-pressed={isSelected}
                      title={
                        isTrimmed
                          ? `${noteTrack.name} · ${String(midiToNoteName(n.note))} · vel ${Math.round(n.velocity * 127)} · plays ${Number(effectiveDur.toFixed(3))} of ${Number(n.duration.toFixed(3))} beats (trimmed at clip end)`
                          : `${noteTrack.name} · ${String(midiToNoteName(n.note))} · vel ${Math.round(n.velocity * 127)}`
                      }
                      style={
                        {
                          '--note-tone': tone,
                          left: (noteClip.start + n.beat) * zoom,
                          width: Math.max(4, effectiveDur * zoom - 1),
                          top: (127 - n.note) * row,
                          opacity: isSelected ? 1 : 0.72 + 0.28 * n.velocity,
                        } as CSSProperties
                      }
                      onContextMenu={e => {
                        selectNoteRef(ref, 'keep');
                        show('Notes', e);
                      }}
                      onClick={e => {
                        if (!e.detail) {
                          selectNoteRef(ref, mode(e));
                        }
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          selectNoteRef(ref, mode(e));
                        }

                        if (s.bridge?.enabled || !e.key.startsWith('Arrow')) {
                          return;
                        }

                        e.preventDefault();
                        selectNoteRef(ref, 'keep');
                        const step = s.snap ? s.grid : 0.25;
                        const dx = (Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft')) * step;
                        const dy = Number(e.key === 'ArrowUp') - Number(e.key === 'ArrowDown');

                        if (dy && (n.note + dy < 0 || n.note + dy > 127)) {
                          return;
                        }

                        s.move(dx, dy, e.shiftKey);

                        if (dy && !e.shiftKey && s.auditionNotes) {
                          void s.engine.pulseNoteAudition(p, noteTrack, clamp(n.note + dy, 0, 127), n.velocity).catch(s.report);
                        }
                      }}
                      onPointerDown={e => {
                        if (e.button !== 0) {
                          return;
                        }

                        if (s.bridge?.enabled) {
                          selectNoteRef(ref, mode(e));

                          return;
                        }

                        if (tool === 'erase') {
                          s.removeNotes([ref]);

                          return;
                        }

                        const choice = mode(e);

                        if (ref.track !== s.index) {
                          skipRecenterRef.current = true;
                        }

                        selectNoteRef(ref, choice === 'replace' ? 'keep' : choice);

                        if (choice !== 'replace') {
                          return;
                        }

                        // Update active draw target to the clicked note's clip so subsequent drawing aligns naturally.
                        if (ref.track !== s.index || ref.clip !== s.ci) {
                          skipRecenterRef.current = true;
                          s.setDrawTarget({ track: ref.track, clip: ref.clip });
                        }

                        // Hold-to-audition existing notes identically to newly drawn notes: start on pointerdown, release on pointerup/cancel!
                        let auditionActive = false;

                        if (s.auditionNotes) {
                          auditionActive = true;
                          void s.engine.startNoteAudition(p, noteTrack, n.note, n.velocity).catch(s.report);
                        }

                        const activeGroup = s.selectedNotes.length ? s.selectedNotes : [ref];
                        const minPitch = Math.min(...activeGroup.map(item => p.tracks[item.track].clips[item.clip].notes[item.index].note));
                        const maxPitch = Math.max(...activeGroup.map(item => p.tracks[item.track].clips[item.clip].notes[item.index].note));
                        const minDur = Math.min(
                          ...activeGroup.map(item => p.tracks[item.track].clips[item.clip].notes[item.index].duration),
                        );
                        const minEdgeDur = s.snap && !e.altKey ? Math.min(s.grid, minDur) : 0.02;
                        let lastPreviewStep = 0;

                        dragItem(
                          e,
                          zoom,
                          s.grid,
                          s.snap,
                          (dx, dy, edge) => {
                            if (edge === 'start') {
                              s.move(dx, 0, true, 'start');
                            } else if (edge === 'end') {
                              s.move(dx, 0, true, 'end');
                            } else {
                              s.move(dx, dy, false);
                            }
                          },
                          row,
                          () => {
                            selectNoteRef(ref, 'replace');
                          },
                          {
                            allowStartResize: true,
                            origStart: noteClip.start + n.beat,
                            origLength: n.duration,
                            groupSelector: '.note[aria-pressed="true"]',
                            clampMove: (dx, dy, edge) => {
                              if (edge === 'end') {
                                return [Math.max(dx, minEdgeDur - minDur), 0];
                              }

                              if (edge === 'start') {
                                const minLocalBeat = Math.min(
                                  ...activeGroup.map(item => p.tracks[item.track].clips[item.clip].notes[item.index].beat),
                                );

                                return [clamp(dx, -minLocalBeat, minDur - minEdgeDur), 0];
                              }

                              // Clamp horizontal movement across valid timeline bounds (allowing cross-clip relocation and bounded auto-extend).
                              let minAllowedDx = -Infinity;
                              let maxAllowedDx = Infinity;

                              for (const item of activeGroup) {
                                const trObj = p.tracks[item.track];
                                const clObj = trObj.clips[item.clip];
                                const noteObj = clObj.notes[item.index];
                                const absBeat = clObj.start + noteObj.beat;
                                minAllowedDx = Math.max(minAllowedDx, -absBeat);
                                maxAllowedDx = Math.min(maxAllowedDx, 4096 - 0.02 - absBeat);
                              }

                              return [clamp(dx, minAllowedDx, maxAllowedDx), clamp(dy, -minPitch, 127 - maxPitch)];
                            },
                            onStep: (_dx, dy, edge) => {
                              if (edge === 'none' && dy !== lastPreviewStep && s.auditionNotes) {
                                lastPreviewStep = dy;
                                auditionActive = true;
                                void s.engine.startNoteAudition(p, noteTrack, clamp(n.note + dy, 0, 127), n.velocity).catch(s.report);
                              }
                            },
                            onEnd: () => {
                              if (auditionActive) {
                                s.engine.stopNoteAudition(0.16);
                              }
                            },
                          },
                        );
                      }}
                    >
                      {effectiveDur * zoom >= 28 && midiToNoteName(n.note)}
                    </button>
                  </span>
                );
              })}
              {showLoop && loopEnd > loopStart && (
                <>
                  <i
                    className="loop-guide"
                    data-active={loopActive}
                    data-suspended={loopSuspended}
                    style={{ left: loopStart * zoom }}
                    aria-hidden="true"
                  />
                  <i
                    className="loop-guide"
                    data-active={loopActive}
                    data-suspended={loopSuspended}
                    style={{ left: loopEnd * zoom }}
                    aria-hidden="true"
                  />
                </>
              )}
              {box && <i className="marquee" style={box} />}
              <i className="cursor" />
            </div>
          </div>
        </div>
      </div>
      {velocity && (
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
                <Action icon="down" label="Hide velocity lane" onClick={() => shared.setVelocityOpen(false)} />
              </strong>
              <div className="vbars">
                {displayedNotes.map(({ ref, clip: noteClip, tone }, flatIdx) => {
                  const n = noteClip.notes[ref.index];
                  const keyStr = `${ref.track}:${ref.clip}:${ref.index}`;
                  const isSelected = selectedKeySet.has(keyStr);

                  return (
                    <button
                      key={keyStr}
                      aria-pressed={isSelected}
                      aria-label={`Velocity ${flatIdx + 1}`}
                      onKeyDown={e => {
                        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                          e.preventDefault();
                          selectNoteRef(ref, 'keep');
                          s.notes(v => {
                            v.velocity = clamp(v.velocity + (e.key === 'ArrowUp' ? 1 : -1) / 127, 1 / 127, 1);
                          });
                        }
                      }}
                      title={`Velocity ${Math.round(n.velocity * 127)}`}
                      style={
                        { '--note-tone': tone, left: (noteClip.start + n.beat) * zoom, height: `${n.velocity * 80}%` } as CSSProperties
                      }
                      onClick={() => selectNoteRef(ref, 'keep')}
                      onPointerDown={e => {
                        const target = e.currentTarget;
                        selectNoteRef(ref, 'keep');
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
                  );
                })}
                <i className="cursor" />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
