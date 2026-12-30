import { Time } from '@codexo/exojs';
import { midiToNoteName, noteNameToMidi } from '@codexo/exojs/audio/music';
import { type CSSProperties, type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';

import { Action, clamp, field, Icon, MuteSolo, pick } from './controls';
import { gainToDbLabel } from './gm';
import { category, defaultMixerFx, library, type MixerFx, preset, type Region, type Track } from './project';
import { colors, type Session } from './session';

const parseNoteInput = (raw: string): number | undefined => {
  const trimmed = raw.trim();

  if (!trimmed) {
    return undefined;
  }

  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);

    return n >= 0 && n <= 127 ? n : undefined;
  }

  try {
    const midi = noteNameToMidi(trimmed);

    return Number.isInteger(midi) && midi >= 0 && midi <= 127 ? midi : undefined;
  } catch {
    return undefined;
  }
};

const formatSec = (seconds: number): string => {
  const v = Math.max(0, Number.isFinite(seconds) ? seconds : 0);

  return `${v
    .toFixed(v >= 10 ? 2 : 3)
    .replace(/0+$/, '')
    .replace(/\.$/, '')}s`;
};

const NoteField = ({ name, value, set }: { name: string; value: number; set: (n: number) => void }) => {
  const formatted = String(midiToNoteName(value));
  const [draft, setDraft] = useState(formatted);
  const [prevValue, setPrevValue] = useState(value);
  const skipBlurRef = useRef(false);

  if (value !== prevValue) {
    setPrevValue(value);
    setDraft(formatted);
  }

  return (
    <label className="note-field">
      <span>{name}</span>
      <input
        type="text"
        aria-label={name}
        title={`${name}: enter note name (e.g. C4, F#3) or MIDI 0–127`}
        value={draft}
        data-midi={value}
        placeholder={`${formatted} (${value})`}
        onChange={e => setDraft(e.currentTarget.value)}
        onFocus={e => e.currentTarget.select()}
        onKeyDown={e => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const step = e.shiftKey ? 12 : 1;
            setDraft(formatted);
            set(clamp(value + (e.key === 'ArrowUp' ? step : -step), 0, 127));
          } else if (e.key === 'Escape') {
            skipBlurRef.current = true;
            setDraft(formatted);
            e.currentTarget.blur();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
        onBlur={() => {
          if (skipBlurRef.current) {
            skipBlurRef.current = false;
            setDraft(formatted);

            return;
          }

          const parsed = parseNoteInput(draft);
          setDraft(formatted);

          if (parsed !== undefined && parsed !== value) {
            set(parsed);
          }
        }}
      />
    </label>
  );
};

const WHITE_KEYS: number[] = [];
const WHITE_INDEX_BY_MIDI = new Map<number, number>();
const BLACK_KEYS: Array<{ midi: number; boundary: number }> = [];

for (let midi = 0; midi < 128; midi++) {
  if ([1, 3, 6, 8, 10].includes(midi % 12)) {
    BLACK_KEYS.push({ midi, boundary: WHITE_KEYS.length });
  } else {
    WHITE_INDEX_BY_MIDI.set(midi, WHITE_KEYS.length);
    WHITE_KEYS.push(midi);
  }
}

const WHITE_COUNT = WHITE_KEYS.length;

const midiCenterPct = (midi: number): number => {
  const whiteIdx = WHITE_INDEX_BY_MIDI.get(midi);

  if (whiteIdx !== undefined) {
    return ((whiteIdx + 0.5) / WHITE_COUNT) * 100;
  }

  const blackEntry = BLACK_KEYS.find(b => b.midi === midi);

  return blackEntry ? (blackEntry.boundary / WHITE_COUNT) * 100 : 50;
};

const midiLeftPct = (midi: number): number => {
  const whiteIdx = WHITE_INDEX_BY_MIDI.get(midi);

  if (whiteIdx !== undefined) {
    return (whiteIdx / WHITE_COUNT) * 100;
  }

  const blackEntry = BLACK_KEYS.find(b => b.midi === midi);

  return blackEntry ? ((blackEntry.boundary - 0.36) / WHITE_COUNT) * 100 : 0;
};

const midiRightPct = (midi: number): number => {
  const whiteIdx = WHITE_INDEX_BY_MIDI.get(midi);

  if (whiteIdx !== undefined) {
    return ((whiteIdx + 1) / WHITE_COUNT) * 100;
  }

  const blackEntry = BLACK_KEYS.find(b => b.midi === midi);

  return blackEntry ? ((blackEntry.boundary + 0.36) / WHITE_COUNT) * 100 : 100;
};

const KeyRangeEditor = ({
  region: r,
  patch,
  onAudition,
}: {
  region: Region;
  patch: (data: Partial<Region>) => void;
  onAudition: (note: number) => void;
}) => {
  const [low, high] = r.keyRange;
  const root = r.rootNote;
  const [activeHandle, setActiveHandle] = useState<'low' | 'high' | 'root' | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  const noteFromRect = (clientX: number, rect: DOMRect) => {
    if (rect.width <= 0) {
      return root;
    }

    const pct = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
    let best = 0;
    let bestDist = Infinity;

    for (let midi = 0; midi < 128; midi++) {
      const d = Math.abs(midiCenterPct(midi) - pct);

      if (d < bestDist) {
        bestDist = d;
        best = midi;
      }
    }

    return best;
  };

  const applyHandle = (handle: 'low' | 'high' | 'root', note: number) => {
    if (handle === 'low') {
      patch({ keyRange: [Math.min(note, high), high] });
    } else if (handle === 'high') {
      patch({ keyRange: [low, Math.max(note, low)] });
    } else {
      patch({ rootNote: note });
    }
  };

  const startDrag = (handle: 'low' | 'high' | 'root') => (e: PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setActiveHandle(handle);
    const node = e.currentTarget;
    const container = node.parentElement;
    let lastNote = root;

    if (handle === 'low') {
      lastNote = low;
    } else if (handle === 'high') {
      lastNote = high;
    }

    const move = (ev: globalThis.PointerEvent) => {
      if (!container) {
        return;
      }

      const next = noteFromRect(ev.clientX, container.getBoundingClientRect());

      if (next !== lastNote) {
        lastNote = next;
        applyHandle(handle, next);
      }
    };

    const done = () => {
      setActiveHandle(null);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', done);
      node.removeEventListener('lostpointercapture', done);
    };

    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', done);
    node.addEventListener('lostpointercapture', done);
  };

  const spanLeft = midiLeftPct(low);
  const spanRight = midiRightPct(high);

  return (
    <div className="keymap-editor">
      <div className="row section-head keymap-head">
        <h3>Key mapping</h3>
        <small className="keymap-summary">
          {String(midiToNoteName(low))}–{String(midiToNoteName(high))} · Root <b>{String(midiToNoteName(root))}</b>
        </small>
        <div className="row octave-arrows">
          <button
            type="button"
            className="arrow-step"
            aria-label="Shift root down one octave"
            title="Shift root down 12 semitones"
            disabled={root < 12}
            onClick={() => patch({ rootNote: clamp(root - 12, 0, 127) })}
          >
            ‹
          </button>
          <button
            type="button"
            className="arrow-step"
            aria-label="Shift root up one octave"
            title="Shift root up 12 semitones"
            disabled={root > 115}
            onClick={() => patch({ rootNote: clamp(root + 12, 0, 127) })}
          >
            ›
          </button>
        </div>
      </div>
      <div
        ref={trackRef}
        className="keymap interactive piano-mini"
        role="group"
        aria-label="Key mapping range"
        onPointerDown={e => {
          if (e.button !== 0 || e.target !== e.currentTarget) {
            return;
          }

          onAudition(noteFromRect(e.clientX, e.currentTarget.getBoundingClientRect()));
        }}
      >
        <div className="keymap-span" style={{ left: `${spanLeft}%`, width: `${Math.max(1, spanRight - spanLeft)}%` }} aria-hidden="true" />
        <div className="mini-whites">
          {WHITE_KEYS.map(midi => (
            <i
              key={midi}
              className="mini-white"
              data-midi={midi}
              data-octave={midi % 12 === 0}
              data-active={midi >= low && midi <= high}
              data-root={midi === root}
              title={String(midiToNoteName(midi))}
              onPointerDown={e => {
                if (e.button === 0) {
                  e.stopPropagation();
                  onAudition(midi);
                }
              }}
            />
          ))}
        </div>
        {BLACK_KEYS.map(({ midi, boundary }) => (
          <i
            key={midi}
            className="mini-black"
            data-midi={midi}
            data-active={midi >= low && midi <= high}
            data-root={midi === root}
            title={String(midiToNoteName(midi))}
            style={{ left: `${(boundary / WHITE_COUNT) * 100}%` }}
            onPointerDown={e => {
              if (e.button === 0) {
                e.stopPropagation();
                onAudition(midi);
              }
            }}
          />
        ))}
        <button
          type="button"
          className="keymap-handle low"
          data-dragging={activeHandle === 'low'}
          style={{ left: `${spanLeft}%` }}
          aria-label={`Low key ${String(midiToNoteName(low))}`}
          title={`Drag low bound (${String(midiToNoteName(low))}) · Arrow keys ±1, Shift+Arrow ±12`}
          onPointerDown={startDrag('low')}
          onKeyDown={e => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const step = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 12 : 1);
              applyHandle('low', clamp(low + step, 0, high));
            }
          }}
        />
        <button
          type="button"
          className="keymap-handle high"
          data-dragging={activeHandle === 'high'}
          style={{ left: `${spanRight}%` }}
          aria-label={`High key ${String(midiToNoteName(high))}`}
          title={`Drag high bound (${String(midiToNoteName(high))}) · Arrow keys ±1, Shift+Arrow ±12`}
          onPointerDown={startDrag('high')}
          onKeyDown={e => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const step = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 12 : 1);
              applyHandle('high', clamp(high + step, low, 127));
            }
          }}
        />
        <button
          type="button"
          className="keymap-handle root"
          data-dragging={activeHandle === 'root'}
          style={{ left: `${midiCenterPct(root)}%` }}
          aria-label={`Root key ${String(midiToNoteName(root))}`}
          title={`Drag root note (${String(midiToNoteName(root))}) · Arrow keys ±1, Shift+Arrow ±12`}
          onPointerDown={startDrag('root')}
          onKeyDown={e => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              const step = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 12 : 1);
              applyHandle('root', clamp(root + step, 0, 127));
            }
          }}
        />
      </div>
      <div className="keymap-octaves" aria-hidden="true">
        {[24, 36, 48, 60, 72, 84, 96, 108].map(cNote => (
          <span key={cNote} style={{ left: `${midiCenterPct(cNote)}%` }}>
            {String(midiToNoteName(cNote))}
          </span>
        ))}
      </div>
    </div>
  );
};

const InteractiveWave = ({ s, region: r, patch }: { s: Session; region: Region; patch: (data: Partial<Region>) => void }) => {
  const pathRef = useRef<SVGPathElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const posTextRef = useRef<HTMLSpanElement>(null);
  const heldNoteRef = useRef<number | null>(null);
  const [sampleKey, setSampleKey] = useState<string>(r.sample);
  const [duration, setDuration] = useState<number>(() => s.engine.getSampleDuration(r.sample) ?? 0);
  const [dragLoop, setDragLoop] = useState<[number, number] | null>(null);
  const [auditioning, setAuditioning] = useState(false);
  const data = s.read().samples;

  if (r.sample !== sampleKey) {
    setSampleKey(r.sample);
    setDuration(s.engine.getSampleDuration(r.sample) ?? 0);
  }

  const releaseHeld = useCallback(() => {
    const held = heldNoteRef.current;

    if (held !== null) {
      heldNoteRef.current = null;
      s.engine.up(held);
    }

    setAuditioning(false);
  }, [s]);

  useEffect(() => () => releaseHeld(), [releaseHeld]);

  useEffect(() => {
    const abort = new AbortController();
    void s.engine
      .sound(s.read(), r.sample, abort.signal)
      .then(sound => {
        const shape = pathRef.current;
        const buf = sound.audioBuffer;
        const pcm = buf?.getChannelData(0);

        if (abort.signal.aborted || !shape || !pcm || !buf) {
          return;
        }

        setDuration(buf.duration);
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
      .catch(e => {
        if (!abort.signal.aborted) {
          s.report(e);
        }
      });

    return () => {
      abort.abort();
    };
  }, [s, r.sample, data]);

  // Real audio-clock audition progress indicator (never fabricated when idle).
  useEffect(() => {
    let id = 0;

    const tick = () => {
      const state = s.engine.getSampleAuditionState(r.sample, r);
      const head = headRef.current;
      const posText = posTextRef.current;

      if (head) {
        if (state) {
          head.style.opacity = '1';
          head.style.left = `${clamp(state.ratio * 100, 0, 100)}%`;
        } else {
          head.style.opacity = '0';
        }
      }

      if (posText) {
        if (state) {
          posText.textContent = `${formatSec(state.positionSec)} / ${formatSec(state.durationSec)}`;
        } else {
          posText.textContent = duration ? formatSec(duration) : '';
        }
      }

      id = requestAnimationFrame(tick);
    };

    id = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(id);
  }, [s, r, duration]);

  const effectiveDuration = Math.max(duration, r.loop?.[1] ?? 0, 0.05);
  const loopBounds = dragLoop ?? r.loop;
  const loopStartPct = loopBounds ? clamp((loopBounds[0] / effectiveDuration) * 100, 0, 100) : 0;
  const loopEndPct = loopBounds ? clamp((loopBounds[1] / effectiveDuration) * 100, loopStartPct, 100) : 100;

  const startLoopDrag = (edge: 'start' | 'end') => (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    if (!r.loop) {
      return;
    }

    const node = e.currentTarget;
    const container = wrapRef.current;

    if (!container) {
      return;
    }

    node.setPointerCapture(e.pointerId);
    const [origStart, origEnd] = r.loop;
    const maxSec = Math.max(duration || origEnd, 0.05);
    let latest: [number, number] = [origStart, origEnd];

    const move = (ev: globalThis.PointerEvent) => {
      const rect = container.getBoundingClientRect();
      const sec = Number(clamp(((ev.clientX - rect.left) / Math.max(1, rect.width)) * maxSec, 0, maxSec).toFixed(3));
      latest =
        edge === 'start'
          ? [Math.max(r.start ?? 0, Math.min(sec, origEnd - 0.01)), origEnd]
          : [origStart, Math.min(maxSec, Math.max(sec, origStart + 0.01))];
      setDragLoop(latest);
    };

    const finish = () => {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', finish);
      node.removeEventListener('lostpointercapture', cancel);
      setDragLoop(null);

      if (latest[0] !== origStart || latest[1] !== origEnd) {
        patch({ loop: latest });
      }
    };

    const cancel = () => {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', finish);
      node.removeEventListener('lostpointercapture', cancel);
      setDragLoop(null);
    };

    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', finish);
    node.addEventListener('lostpointercapture', cancel);
  };

  return (
    <div className="sample-stage">
      <div className="sample interactive-sample" ref={wrapRef}>
        <button
          type="button"
          className="wave"
          aria-label="Audition root note"
          aria-pressed={auditioning}
          title={`Hold to audition ${r.sample} (${String(midiToNoteName(r.rootNote))})`}
          onKeyDown={e => {
            if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              releaseHeld();
              heldNoteRef.current = r.rootNote;
              setAuditioning(true);
              void s.engine.down(s.read(), s.track, r.rootNote, clamp(r.velocityRange[1], 0.05, 1)).catch(s.report);
            }
          }}
          onKeyUp={e => {
            if (e.key === 'Enter' || e.key === ' ') {
              releaseHeld();
            }
          }}
          onBlur={releaseHeld}
          onPointerDown={e => {
            if (e.button !== 0) {
              return;
            }

            e.currentTarget.setPointerCapture(e.pointerId);
            releaseHeld();
            heldNoteRef.current = r.rootNote;
            setAuditioning(true);
            void s.engine.down(s.read(), s.track, r.rootNote, clamp(r.velocityRange[1], 0.05, 1)).catch(s.report);
          }}
          onPointerUp={releaseHeld}
          onLostPointerCapture={releaseHeld}
        >
          <svg aria-label="Sample waveform" viewBox="0 0 480 120" preserveAspectRatio="none">
            <path ref={pathRef} stroke="currentColor" strokeWidth="1.25" />
          </svg>
        </button>
        {loopBounds && (
          <>
            <div
              className="wave-loop-band"
              style={{ left: `${loopStartPct}%`, width: `${Math.max(1, loopEndPct - loopStartPct)}%` }}
              aria-hidden="true"
            />
            <button
              type="button"
              className="wave-marker start"
              style={{ left: `${loopStartPct}%` }}
              aria-label="Sample loop start"
              title={`Loop start: ${formatSec(loopBounds[0])} · Drag or use arrow keys`}
              onPointerDown={startLoopDrag('start')}
              onKeyDown={e => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  const step = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 0.1 : 0.01);
                  patch({ loop: [Number(clamp(loopBounds[0] + step, 0, loopBounds[1] - 0.01).toFixed(3)), loopBounds[1]] });
                }
              }}
            />
            <button
              type="button"
              className="wave-marker end"
              style={{ left: `${loopEndPct}%` }}
              aria-label="Sample loop end"
              title={`Loop end: ${formatSec(loopBounds[1])} · Drag or use arrow keys`}
              onPointerDown={startLoopDrag('end')}
              onKeyDown={e => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault();
                  const step = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 0.1 : 0.01);
                  patch({ loop: [loopBounds[0], Number(clamp(loopBounds[1] + step, loopBounds[0] + 0.01, effectiveDuration).toFixed(3))] });
                }
              }}
            />
          </>
        )}
        <div ref={headRef} className="wave-playhead" data-wave-playhead aria-hidden="true" />
        <div className="wave-overlay">
          <span className="wave-name">
            <Icon name="play" />
            {r.sample}
          </span>
          <span className="wave-meta">
            {loopBounds && (
              <span className="wave-loop-readout" title="Active sample loop boundaries">
                {formatSec(loopBounds[0])}–{formatSec(loopBounds[1])}
              </span>
            )}
            <span ref={posTextRef} className="wave-time" data-wave-time />
          </span>
        </div>
      </div>
      <div className="segments compact sample-modes">
        {['Sustain', 'One shot', 'Loop'].map((name, i) => (
          <button
            type="button"
            key={name}
            aria-label={i === 2 ? 'Loop sample' : name}
            aria-pressed={(r.loop ? 2 : Number(r.oneShot)) === i}
            onClick={() => {
              const defEnd = Number(Math.max(0.1, duration ? duration * 0.85 : 0.5).toFixed(3));
              const defStart = Number(Math.min(defEnd - 0.05, duration ? duration * 0.2 : 0).toFixed(3));
              patch({ oneShot: i === 1, loop: i === 2 ? (r.loop ?? [Math.max(0, defStart), defEnd]) : undefined });
            }}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );
};

const Envelope = ({
  s,
  region: r,
  allSame,
  scope,
  setScope,
  applyEnv,
}: {
  s: Session;
  region: Region;
  allSame: boolean;
  scope: 'instrument' | 'sample';
  setScope: (next: 'instrument' | 'sample') => void;
  applyEnv: (next: Region['envelope']) => void;
}) => {
  const env = r.envelope;
  const svgRef = useRef<SVGSVGElement>(null);
  const heldNoteRef = useRef<number | null>(null);
  const [holding, setHolding] = useState(false);

  const releaseHeld = useCallback(() => {
    const held = heldNoteRef.current;

    if (held !== null) {
      heldNoteRef.current = null;
      s.engine.up(held);
    }

    setHolding(false);
  }, [s]);

  useEffect(() => () => releaseHeld(), [releaseHeld]);

  const totalTime = Math.max(0.5, env.attack + env.decay + env.release);
  const timeScale = 180 / totalTime;
  const x0 = 10;
  const ax = clamp(x0 + env.attack * timeScale, 10, 120);
  const dx = clamp(ax + env.decay * timeScale, ax, 178);
  const sy = 65 - env.sustainLevel * 56;
  const sx = dx + 48;
  const rx = clamp(sx + env.release * timeScale, sx, 246);
  const line = `M10 65 L${ax.toFixed(1)} 9 ${dx.toFixed(1)} ${sy.toFixed(1)} ${sx.toFixed(1)} ${sy.toFixed(1)} ${rx.toFixed(1)} 65`;

  const dragPoint = (kind: 'attack' | 'decay' | 'release') => (e: PointerEvent<SVGCircleElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const svg = svgRef.current;

    if (!svg) {
      return;
    }

    const startEnv = { ...env };
    const startScale = timeScale;
    const rect = svg.getBoundingClientRect();
    const startClientX = e.clientX;
    const startClientY = e.clientY;

    const move = (ev: globalThis.PointerEvent) => {
      const dxSvg = ((ev.clientX - startClientX) / Math.max(1, rect.width)) * 256;
      const dySvg = ((ev.clientY - startClientY) / Math.max(1, rect.height)) * 74;

      if (kind === 'attack') {
        const nextAttack = clamp(Number((startEnv.attack + dxSvg / startScale).toFixed(4)), 0, 10);
        applyEnv({ ...startEnv, attack: Time.seconds(nextAttack) });
      } else if (kind === 'decay') {
        const nextDecay = clamp(Number((startEnv.decay + dxSvg / startScale).toFixed(4)), 0, 10);
        const nextSustain = clamp(Number((startEnv.sustainLevel - dySvg / 56).toFixed(3)), 0, 1);
        applyEnv({ ...startEnv, decay: Time.seconds(nextDecay), sustainLevel: nextSustain });
      } else {
        const nextRelease = clamp(Number((startEnv.release + dxSvg / startScale).toFixed(4)), 0, 20);
        applyEnv({ ...startEnv, release: Time.seconds(nextRelease) });
      }
    };

    const done = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', done);
      target.removeEventListener('lostpointercapture', done);
    };

    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', done);
    target.addEventListener('lostpointercapture', done);
  };

  const testNote = r.rootNote;
  const testVelocity = clamp(r.velocityRange[1], 0.05, 1);
  const noteLabel = String(midiToNoteName(testNote));

  return (
    <section className="env-section">
      <div className="row section-head">
        <div className="row env-title-group">
          <h3>Envelope (ADSR)</h3>
          <button
            type="button"
            className="env-hold-btn"
            aria-pressed={holding}
            aria-label="Hold to test envelope"
            title={`Press and hold to audition ${noteLabel} · Changes apply on next note attack/release`}
            onPointerDown={e => {
              if (e.button !== 0) {
                return;
              }

              e.currentTarget.setPointerCapture(e.pointerId);
              releaseHeld();
              heldNoteRef.current = testNote;
              setHolding(true);
              void s.engine.down(s.read(), s.track, testNote, testVelocity).catch(s.report);
            }}
            onPointerUp={releaseHeld}
            onLostPointerCapture={releaseHeld}
            onKeyDown={e => {
              if (!e.repeat && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                releaseHeld();
                heldNoteRef.current = testNote;
                setHolding(true);
                void s.engine.down(s.read(), s.track, testNote, testVelocity).catch(s.report);
              }
            }}
            onKeyUp={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                releaseHeld();
              }
            }}
            onBlur={releaseHeld}
          >
            <Icon name="sound" />
          </button>
        </div>
        <div className="segments compact">
          <button
            type="button"
            aria-pressed={scope === 'instrument'}
            title={
              allSame
                ? 'Apply ADSR edits to all sample layers on this track'
                : 'Layers currently differ; editing here unifies all layers on this track'
            }
            onClick={() => setScope('instrument')}
          >
            All layers
          </button>
          <button
            type="button"
            aria-pressed={scope === 'sample'}
            title="Edit only the selected sample layer"
            onClick={() => setScope('sample')}
          >
            Layer {s.ri + 1}
          </button>
        </div>
      </div>
      <svg
        ref={svgRef}
        className="envelope interactive"
        aria-label="Editable ADSR envelope"
        role="img"
        viewBox="0 0 256 74"
        preserveAspectRatio="none"
      >
        <path d="M10 9H246M10 37H246M10 65H246" stroke="var(--line)" strokeDasharray="3 3" />
        <path d={`${line}Z`} fill="currentColor" opacity=".12" />
        <path d={line} fill="none" stroke="currentColor" strokeWidth="1.7" />
        <circle className="env-point" cx={ax} cy={9} r={4.5} aria-label="Drag attack time" onPointerDown={dragPoint('attack')} />
        <circle className="env-point" cx={dx} cy={sy} r={4.5} aria-label="Drag decay and sustain" onPointerDown={dragPoint('decay')} />
        <circle cx={sx} cy={sy} r={2.5} fill="currentColor" opacity={0.6} />
        <circle className="env-point" cx={rx} cy={65} r={4.5} aria-label="Drag release time" onPointerDown={dragPoint('release')} />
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
                n => applyEnv({ ...env, [k]: n / unit }),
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
  const allEnvSame = t.regions.every(
    z =>
      z.envelope.attack === r.envelope.attack &&
      z.envelope.decay === r.envelope.decay &&
      z.envelope.sustainLevel === r.envelope.sustainLevel &&
      z.envelope.release === r.envelope.release,
  );
  const [envScope, setEnvScope] = useState<'instrument' | 'sample'>(() => (allEnvSame ? 'instrument' : 'sample'));
  const [subView, setSubView] = useState<'sound' | 'details'>('sound');

  const patch = (data: Partial<Region>) => s.change(d => Object.assign(d.tracks[s.index].regions[s.ri], data));
  const update = (data: Partial<Track>) => s.change(d => Object.assign(d.tracks[s.index], data));

  const applyEnv = (nextEnv: Region['envelope']) => {
    if (envScope === 'instrument') {
      s.change(d => {
        for (const z of d.tracks[s.index].regions) {
          z.envelope = { ...nextEnv };
        }
      });
    } else {
      patch({ envelope: nextEnv });
    }
  };

  return (
    <>
      <section className="inst-header">
        <div className="row inst-preset-row">
          <select
            className="preset-select"
            aria-label="Preset"
            disabled={s.bridge?.enabled}
            value={t.instrument}
            onChange={e => s.switchPreset(s.index, e.target.value, false)}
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
          {bank && (
            <select
              className="quality-select"
              disabled={s.bridge?.enabled}
              aria-label="Sample quality"
              title={`${category(t.instrument)} · ${t.regions.length} samples`}
              value={quality}
              onChange={e => s.switchPreset(s.index, t.instrument, e.target.value === 'Lite')}
            >
              {quality === 'Custom' && <option disabled>Custom</option>}
              <option>Full</option>
              {lite.length < full.length && <option>Lite</option>}
            </select>
          )}
          <Action icon="open" disabled={s.bridge?.enabled} label="Import sample or SFZ" onClick={() => pick('Sample / SFZ')} />
        </div>
        <div className="row inst-subbar">
          <div className="row inst-meta-group">
            <small className="inst-meta">
              {category(t.instrument)} · {t.regions.length} {t.regions.length === 1 ? 'sample' : 'samples'}
            </small>
            <span
              className="memory-pill inst-memory"
              data-memory-status
              data-memory-bytes={s.engine.stats().bytes}
              data-memory-cached={s.engine.stats().cachedEntries}
              data-memory-pinned={s.engine.stats().pinnedEntries}
              data-memory-pending={s.engine.stats().pendingCount}
              data-memory-evicted={s.engine.stats().evictedCount}
              title="Decoded sample PCM cache usage (256 MiB cap)"
            >
              {`${(s.engine.stats().bytes / (1024 * 1024)).toFixed(s.engine.stats().bytes >= 10 * 1024 * 1024 ? 0 : 1)} / 256 MiB`}
            </span>
          </div>
          <div className="segments compact" role="tablist" aria-label="Instrument view">
            <button type="button" role="tab" aria-selected={subView === 'sound'} onClick={() => setSubView('sound')}>
              Sound
            </button>
            <button type="button" role="tab" aria-selected={subView === 'details'} onClick={() => setSubView('details')}>
              Details
            </button>
          </div>
        </div>
        {s.instrumentError && (
          <div className="inline-error" role="alert">
            <span>{s.instrumentError}</span>
            <div className="row">
              {bank && lite.length < full.length && (
                <button type="button" className="mini-btn" onClick={() => s.switchPreset(s.index, t.instrument, true)}>
                  Use Lite
                </button>
              )}
              <button type="button" className="mini-btn" onClick={() => s.dismissError()}>
                Dismiss
              </button>
            </div>
          </div>
        )}
        {t.regions.some(z => z.sample.startsWith('grand-')) && (
          <small className="attribution-note">
            Salamander Grand v3 · Alexander Holm ·{' '}
            <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noreferrer">
              CC BY 3.0
            </a>{' '}
            ·{' '}
            <a href="https://sfzinstruments.github.io/pianos/salamander/" target="_blank" rel="noreferrer">
              Source
            </a>
          </small>
        )}
      </section>

      {subView === 'sound' ? (
        <>
          <section className="sample-section">
            <div className="row layer-row">
              <select
                aria-label="Region"
                value={s.ri}
                onChange={e => {
                  s.options({ ri: Number(e.target.value) });
                }}
              >
                {Array.from(t.regions.entries()).map(([i, v]) => (
                  <option key={v.sample + i} value={i}>
                    {i + 1}/{t.regions.length} · {String(midiToNoteName(v.rootNote))} ({v.sample})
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
            <InteractiveWave s={s} region={r} patch={patch} />
          </section>

          <Envelope s={s} region={r} allSame={allEnvSame} scope={envScope} setScope={setEnvScope} applyEnv={applyEnv} />

          <section className="key-mapping-section">
            <KeyRangeEditor
              region={r}
              patch={patch}
              onAudition={note => void s.engine.pulseNoteAudition(s.read(), t, note, r.velocityRange[1]).catch(s.report)}
            />
          </section>
        </>
      ) : (
        <>
          <section>
            <h3>Voice &amp; tuning</h3>
            <div className="pair">
              {field('Max voices', t.maxVoices, n => update({ maxVoices: n }), 1, 128, 1)}
              {field('Cents', r.tune, n => patch({ tune: n }), -1200, 1200, 1)}
              {field('Transpose', r.transpose, n => patch({ transpose: n }), -127, 127, 1)}
              <label className="fx-toggle">
                <input
                  type="checkbox"
                  aria-label="Fixed pitch"
                  checked={r.fixedPitch}
                  onChange={e => patch({ fixedPitch: e.target.checked })}
                />
                <span>Fixed pitch</span>
              </label>
            </div>
          </section>
          <section>
            <h3>Exact key range</h3>
            <div className="pair">
              <NoteField name="Root" value={r.rootNote} set={rootNote => patch({ rootNote })} />
              <NoteField name="Low" value={r.keyRange[0]} set={n => patch({ keyRange: [Math.min(n, r.keyRange[1]), r.keyRange[1]] })} />
              <NoteField name="High" value={r.keyRange[1]} set={n => patch({ keyRange: [r.keyRange[0], Math.max(n, r.keyRange[0])] })} />
            </div>
          </section>
          <section>
            <h3>Layer dynamics &amp; loop</h3>
            {r.loop && (
              <div className="pair">
                {field('Start s', Number(r.loop[0].toFixed(3)), n => patch({ loop: [n, r.loop![1]] }), r.start ?? 0, 600, 0.001)}
                {field('End s', Number(r.loop[1].toFixed(3)), n => patch({ loop: [r.loop![0], n] }), 0, 600, 0.001)}
              </div>
            )}
            <div className="pair">
              {field('Vel min', Number(r.velocityRange[0].toFixed(3)), n => patch({ velocityRange: [n, r.velocityRange[1]] }))}
              {field('Vel max', Number(r.velocityRange[1].toFixed(3)), n => patch({ velocityRange: [r.velocityRange[0], n] }))}
              {field('Layer gain', Number(r.gain.toFixed(3)), n => patch({ gain: n }))}
              {field('Layer pan', Number(r.pan.toFixed(3)), n => patch({ pan: n }), -1)}
            </div>
          </section>
        </>
      )}
    </>
  );
};

const EqDynamics = ({ s }: { s: Session }) => {
  const p = s.read();
  const fx = p.fx ?? defaultMixerFx();

  const patchFx = (mutate: (draft: MixerFx) => void) => {
    s.change(d => {
      const next = d.fx ? structuredClone(d.fx) : defaultMixerFx();
      mutate(next);
      d.fx = next;
    }, 'mix');
  };

  return (
    <>
      <section className="fx-card">
        <div className="row section-head">
          <label className="fx-toggle">
            <input
              type="checkbox"
              aria-label="Enable 3-band EQ"
              checked={fx.eq.enabled}
              onChange={e =>
                patchFx(d => {
                  d.eq.enabled = e.target.checked;
                })
              }
            />
            <h3>3-Band EQ</h3>
          </label>
          <small>250 · 1k · 4k Hz</small>
        </div>
        <div className="fx-sliders" data-disabled={!fx.eq.enabled}>
          {(['low', 'mid', 'high'] as const).map((band, idx) => (
            <div className="row" key={band}>
              {field(
                ['Low dB', 'Mid dB', 'High dB'][idx],
                fx.eq[band],
                n =>
                  patchFx(d => {
                    d.eq[band] = n;
                  }),
                -18,
                18,
                0.5,
                true,
              )}
              <b>
                {fx.eq[band] > 0 ? '+' : ''}
                {fx.eq[band].toFixed(1)}
              </b>
            </div>
          ))}
        </div>
        <div className="eq-cutoff">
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
        </div>
      </section>

      <section className="fx-card">
        <div className="row section-head">
          <label className="fx-toggle">
            <input
              type="checkbox"
              aria-label="Enable compressor"
              checked={fx.compressor.enabled}
              onChange={e =>
                patchFx(d => {
                  d.compressor.enabled = e.target.checked;
                })
              }
            />
            <h3>Compressor</h3>
          </label>
          <span className="gr-readout" data-comp-gr aria-label="Gain reduction">
            GR 0.0 dB
          </span>
        </div>
        <div className="pair" data-disabled={!fx.compressor.enabled}>
          {field(
            'Thresh dB',
            fx.compressor.threshold,
            n =>
              patchFx(d => {
                d.compressor.threshold = n;
              }),
            -60,
            0,
            0.5,
          )}
          {field(
            'Ratio',
            fx.compressor.ratio,
            n =>
              patchFx(d => {
                d.compressor.ratio = n;
              }),
            1,
            20,
            0.5,
          )}
          {field(
            'Attack ms',
            Math.round(fx.compressor.attack * 1000),
            n =>
              patchFx(d => {
                d.compressor.attack = n / 1000;
              }),
            1,
            250,
            1,
          )}
          {field(
            'Release ms',
            Math.round(fx.compressor.release * 1000),
            n =>
              patchFx(d => {
                d.compressor.release = n / 1000;
              }),
            10,
            1000,
            5,
          )}
        </div>
      </section>

      <section className="fx-card">
        <div className="row section-head">
          <label className="fx-toggle">
            <input
              type="checkbox"
              aria-label="Enable peak limiter"
              checked={fx.limiter.enabled}
              onChange={e =>
                patchFx(d => {
                  d.limiter.enabled = e.target.checked;
                })
              }
            />
            <h3>Peak protection</h3>
          </label>
        </div>
        <small className="hint-note">Web Audio DynamicsCompressor peak guard (not a lookahead brick-wall limiter).</small>
        <div className="pair" data-disabled={!fx.limiter.enabled}>
          {field(
            'Ceiling dB',
            fx.limiter.threshold,
            n =>
              patchFx(d => {
                d.limiter.threshold = n;
              }),
            -24,
            0,
            0.5,
          )}
          {field(
            'Lim rel ms',
            Math.round(fx.limiter.release * 1000),
            n =>
              patchFx(d => {
                d.limiter.release = n / 1000;
              }),
            10,
            500,
            5,
          )}
        </div>
      </section>
    </>
  );
};

const Mixer = ({ s }: { s: Session }) => {
  const p = s.read();
  const channelsRef = useRef<HTMLDivElement>(null);
  const channelsTrackRef = useRef<HTMLDivElement>(null);
  const channelsThumbRef = useRef<HTMLDivElement>(null);
  const channelsDragCleanupRef = useRef<(() => void) | null>(null);
  const [channelsOverflow, setChannelsOverflow] = useState(false);

  const syncChannelsThumb = useCallback(() => {
    const el = channelsRef.current;
    const track = channelsTrackRef.current;
    const thumb = channelsThumbRef.current;

    if (!el || !track || !thumb) {
      return;
    }

    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    const trackW = track.clientWidth;

    if (maxScroll <= 0 || trackW <= 0) {
      thumb.style.width = '100%';
      thumb.style.transform = 'translateX(0px)';
      track.setAttribute('aria-valuenow', '0');

      return;
    }

    const frac = clamp(el.scrollLeft, 0, maxScroll) / maxScroll;
    const thumbW = Math.min(trackW, Math.max(28, Math.round((el.clientWidth / el.scrollWidth) * trackW)));
    const maxTravel = Math.max(0, trackW - thumbW);
    const leftPx = Math.round(frac * maxTravel);
    thumb.style.width = `${thumbW}px`;
    thumb.style.transform = `translateX(${leftPx}px)`;
    track.setAttribute('aria-valuenow', String(Math.round(frac * 100)));
  }, []);

  useEffect(() => () => channelsDragCleanupRef.current?.(), []);

  useEffect(() => {
    const el = channelsRef.current;

    if (!el) {
      return;
    }

    let pending = 0;

    const measure = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        const over = el.scrollWidth > el.clientWidth + 1;
        setChannelsOverflow(prev => (prev === over ? prev : over));
        syncChannelsThumb();
      });
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);

    return () => {
      ro.disconnect();
      cancelAnimationFrame(pending);
    };
  }, [p.tracks.length, syncChannelsThumb]);

  useEffect(() => {
    if (channelsOverflow) {
      syncChannelsThumb();
    }
  }, [channelsOverflow, p.tracks.length, syncChannelsThumb]);

  // Keep selected channel visible when tracks overflow horizontally.
  useEffect(() => {
    const el = channelsRef.current;
    const strip = el?.children[s.index] as HTMLElement | undefined;
    strip?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }, [s.index]);

  return (
    <>
      <section className="master">
        <div className="row section-head">
          <h3>Master output</h3>
          <span className="peak-readout" data-master-peak>
            -∞ dB
          </span>
        </div>
        <div className="stereo-monitor">
          <canvas width={148} height={148} aria-label="Stereo vectorscope" className="vectorscope" data-vectorscope />
          <div className="lr-panel">
            <div className="lr-meters" aria-label="Master stereo level meters">
              <div className="lr-col">
                <div className="lr-bar" data-master-meter-l aria-label="Left channel meter">
                  <i className="track-meter-fill" />
                  <i className="track-meter-peak" />
                </div>
                <small>L</small>
                <b data-master-db-l>-∞</b>
              </div>
              <div className="lr-col">
                <div className="lr-bar" data-master-meter-r aria-label="Right channel meter">
                  <i className="track-meter-fill" />
                  <i className="track-meter-peak" />
                </div>
                <small>R</small>
                <b data-master-db-r>-∞</b>
              </div>
            </div>
            <div className="corr-wrap" title="Stereo phase correlation (-1 out of phase, 0 decorrelated, +1 mono)">
              <div className="corr-head">
                <small>-1</small>
                <b data-stereo-corr>0.00</b>
                <small>+1</small>
              </div>
              <div className="corr-track" aria-hidden="true">
                <i className="corr-mid" />
                <i className="corr-dot" data-stereo-corr-dot />
              </div>
            </div>
          </div>
        </div>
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
          <b>{gainToDbLabel(p.master)}</b>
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
          <b>{p.pan === 0 ? 'C' : (p.pan < 0 ? 'L' : 'R') + Math.round(Math.abs(p.pan) * 100)}</b>
        </div>
      </section>

      <section className="channels-section">
        <div className="row section-head">
          <h3>Channels ({p.tracks.length})</h3>
        </div>
        <div className="channels" ref={channelsRef} onScroll={syncChannelsThumb}>
          {Array.from(p.tracks.entries()).map(([i, t]) => (
            <div className="channel" key={i} data-selected={i === s.index} style={{ '--tone': colors[t.color] } as CSSProperties}>
              <button type="button" title={t.name} aria-pressed={i === s.index} onClick={() => s.select(i)}>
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
              <div className="fader-meter">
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
                <div className="track-meter" aria-label={`${t.name} level`} data-track-meter={i}>
                  <i className="track-meter-fill" />
                  <i className="track-meter-peak" />
                </div>
              </div>
              <b title={`${Math.round(t.volume * 100)}%`}>{gainToDbLabel(t.volume)}</b>
            </div>
          ))}
        </div>
        {channelsOverflow && (
          <div
            className="channels-hbar"
            ref={channelsTrackRef}
            role="scrollbar"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-label="Scroll mixer channels"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={0}
            onKeyDown={e => {
              const el = channelsRef.current;

              if (!el) {
                return;
              }

              const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);

              if (maxScroll <= 0) {
                return;
              }

              const step = Math.max(40, Math.round(el.clientWidth * 0.25));
              const page = Math.max(80, Math.round(el.clientWidth * 0.85));
              let next: number | undefined;

              if (e.key === 'ArrowLeft') {
                next = el.scrollLeft - step;
              } else if (e.key === 'ArrowRight') {
                next = el.scrollLeft + step;
              } else if (e.key === 'PageUp') {
                next = el.scrollLeft - page;
              } else if (e.key === 'PageDown') {
                next = el.scrollLeft + page;
              } else if (e.key === 'Home') {
                next = 0;
              } else if (e.key === 'End') {
                next = maxScroll;
              }

              if (next !== undefined) {
                e.preventDefault();
                el.scrollLeft = clamp(next, 0, maxScroll);
                syncChannelsThumb();
              }
            }}
            onPointerDown={e => {
              if (e.button !== 0 || !channelsRef.current || !channelsThumbRef.current) {
                return;
              }

              e.preventDefault();
              channelsDragCleanupRef.current?.();
              const track = e.currentTarget;
              const el = channelsRef.current;
              const thumb = channelsThumbRef.current;
              track.setPointerCapture(e.pointerId);
              const thumbRect = thumb.getBoundingClientRect();
              const onThumb = e.clientX >= thumbRect.left && e.clientX <= thumbRect.right;
              const grabOffset = onThumb ? e.clientX - thumbRect.left : thumbRect.width / 2;

              const applyAt = (clientX: number) => {
                const curTrack = track.getBoundingClientRect();
                const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth);
                const maxTravel = Math.max(1, curTrack.width - thumb.offsetWidth);
                const leftPx = clamp(clientX - curTrack.left - grabOffset, 0, maxTravel);
                el.scrollLeft = (leftPx / maxTravel) * maxScroll;
                syncChannelsThumb();
              };

              if (!onThumb) {
                applyAt(e.clientX);
              }

              const move = (ev: globalThis.PointerEvent) => applyAt(ev.clientX);

              const done = () => {
                channelsDragCleanupRef.current = null;
                track.removeEventListener('pointermove', move);
                track.removeEventListener('pointerup', done);
                track.removeEventListener('pointercancel', done);
                track.removeEventListener('lostpointercapture', done);
              };

              channelsDragCleanupRef.current = done;
              track.addEventListener('pointermove', move);
              track.addEventListener('pointerup', done);
              track.addEventListener('pointercancel', done);
              track.addEventListener('lostpointercapture', done);
            }}
          >
            <div className="hbar-thumb" ref={channelsThumbRef} />
          </div>
        )}
      </section>
    </>
  );
};

export const Inspector = ({ s, toggle }: { s: Session; toggle: () => void }) => {
  const p = s.read();
  const fx = p.fx ?? defaultMixerFx();
  const fxActive = fx.eq.enabled || fx.compressor.enabled || fx.limiter.enabled;
  const activePanel = s.panel === 'Mixer' || s.panel === 'EQ' ? s.panel : 'Instrument';
  let panelContent = <Instrument s={s} />;

  if (activePanel === 'Mixer') {
    panelContent = <Mixer s={s} />;
  } else if (activePanel === 'EQ') {
    panelContent = <EqDynamics s={s} />;
  }

  return (
    <aside aria-label="Inspector">
      <div className="tabs">
        {(
          [
            ['Instrument', 'Instrument', 'wave'],
            ['Mixer', 'Mixer', 'mix'],
            ['EQ', 'EQ & Dynamics', 'eq'],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            type="button"
            key={id}
            aria-pressed={activePanel === id}
            onClick={() => {
              s.options({ panel: id });
            }}
          >
            <Icon name={icon} />
            <span>{label}</span>
            {id === 'EQ' && fxActive && <i className="fx-dot" aria-hidden="true" />}
          </button>
        ))}
        <Action className="dismiss" icon="close" label="Close inspector" onClick={toggle} />
      </div>
      <div className={activePanel === 'Mixer' ? 'details mixer-details' : 'details'} key={activePanel}>
        {panelContent}
      </div>
    </aside>
  );
};
