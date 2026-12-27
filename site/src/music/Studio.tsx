import './studio.css';

import { TempoMap, TimeSignatureMap } from '@codexo/exojs/audio-fx';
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
import { canSplit, formatElapsedTime, shift } from './editing';
import { download } from './files';
import { formatGmProgram, gmPrograms } from './gm';
import { Inspector } from './Inspector';
import { category, demos, library, preset, project } from './project';
import {
  type AudioExportFormat,
  type AudioExportProgress,
  type AudioExportScope,
  renderOfflineAudio,
  supportsOggOpusExport,
} from './render';
import { colors, Session } from './session';
import { Arrangement, type Menu, Piano, type SharedTimeline, type Show } from './Timeline';
import { analyzeStereo, createVectorscopeState, dbfsToMeterRatio, drawVectorscope, formatDbfs, linearToDbfs } from './vectorscope';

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

const dimension = (key: string, fallback: number, min: number, max: number) => {
  try {
    const n = Number(localStorage.getItem(`studio-${key}`));

    return n >= min && n <= max ? n : fallback;
  } catch {
    return fallback;
  }
};

const formatMib = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} / 256 MiB`;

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

const ExportPanel = ({ s, close }: { s: Session; close: () => void }) => {
  const p = s.read();
  const [format, setFormat] = useState<AudioExportFormat>('wav');
  const [scope, setScope] = useState<AudioExportScope>('whole');
  const [includeTail, setIncludeTail] = useState(true);
  const [smfTrack, setSmfTrack] = useState(s.index);
  const [oggSupported, setOggSupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<AudioExportProgress | null>(null);
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const trackIdx = Math.min(smfTrack, p.tracks.length - 1);
  const routingTrack = p.tracks[trackIdx];

  useEffect(() => {
    let active = true;
    void supportsOggOpusExport().then(ok => {
      if (active) {
        setOggSupported(ok);
      }
    });

    return () => {
      active = false;
      abortRef.current?.abort();
    };
  }, []);

  const startAudioExport = async () => {
    abortRef.current?.abort();
    const abort = new AbortController();
    abortRef.current = abort;
    setBusy(true);
    setError('');
    setProgress({ phase: 'preparing', progress: 0, detail: 'Preparing offline audio render' });

    try {
      const result = await renderOfflineAudio(p, s.engine, {
        format,
        scope,
        includeTail,
        signal: abort.signal,
        onProgress: next => setProgress(next),
      });

      if (abort.signal.aborted) {
        return;
      }

      const safeTitle = (p.title.trim().replaceAll(/[^a-zA-Z0-9_-]+/g, '-') || 'studio').toLowerCase();
      const suffix = scope === 'loop' ? '-loop' : '';
      download(`${safeTitle}${suffix}.${result.extension}`, result.bytes);
      s.options({
        message: `Exported ${result.extension.toUpperCase()} (${result.duration.toFixed(1)}s, peak ${(20 * Math.log10(Math.max(1e-5, result.peak))).toFixed(1)} dBFS)`,
      });
      close();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        setProgress(null);
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const run = (fn: () => void) => () => {
    close();
    fn();
  };

  return (
    <div className="export-panel">
      <h3>Export audio (offline)</h3>
      <div className="segments">
        <button type="button" aria-pressed={format === 'wav'} disabled={busy} onClick={() => setFormat('wav')}>
          WAV (PCM)
        </button>
        <button
          type="button"
          aria-pressed={format === 'ogg'}
          disabled={busy || !oggSupported}
          title={oggSupported ? 'Deterministic offline Ogg/Opus via WebCodecs' : 'Ogg/Opus requires WebCodecs Opus support'}
          onClick={() => setFormat('ogg')}
        >
          Ogg/Opus
        </button>
      </div>
      <div className="segments">
        <button
          type="button"
          aria-pressed={scope === 'whole'}
          disabled={busy}
          onClick={() => {
            setScope('whole');
            setIncludeTail(true);
          }}
        >
          Whole song
        </button>
        <button
          type="button"
          aria-pressed={scope === 'loop'}
          disabled={busy}
          onClick={() => {
            setScope('loop');
            setIncludeTail(false);
          }}
        >
          Loop ({p.start}–{p.end})
        </button>
      </div>
      <label className="fx-toggle">
        <input type="checkbox" checked={includeTail} disabled={busy} onChange={e => setIncludeTail(e.target.checked)} />
        <span>Include release tail</span>
      </label>
      {progress && (
        <div className="export-progress">
          <progress value={progress.progress} max={1} />
          <small>{progress.detail}</small>
        </div>
      )}
      {error && (
        <div className="inline-error" role="alert">
          <span>{error}</span>
        </div>
      )}
      <div className="row">
        <button
          type="button"
          className="primary-btn"
          disabled={busy}
          aria-label={format === 'wav' ? 'Export WAV' : 'Export Ogg/Opus'}
          onClick={() => void startAudioExport()}
        >
          <Icon name="audio" />
          {format === 'wav' ? 'Export WAV' : 'Export Ogg/Opus'}
        </button>
        {busy && (
          <button type="button" className="mini-btn" onClick={() => abortRef.current?.abort()}>
            Cancel
          </button>
        )}
      </div>
      {!oggSupported && <p>WAV is deterministic 48 kHz 16-bit stereo. Ogg/Opus unavailable in this browser.</p>}
      <hr />
      <h3>Integration &amp; notation</h3>
      <Item icon="export" label="MIDI file" run={run(() => void s.export('MIDI').catch(s.report))} />
      {p.sourceMidi && <Item icon="export" label="Original MIDI" run={run(() => void s.export('Original MIDI').catch(s.report))} />}
      <details className="smf-routing">
        <summary>SMF track routing</summary>
        <label>
          <span>Track</span>
          <select aria-label="SMF routing track" value={trackIdx} onChange={e => setSmfTrack(Number(e.target.value))}>
            {Array.from(p.tracks.entries()).map(([idx, tr]) => (
              <option key={tr.name + idx} value={idx}>
                {tr.name} (Ch {tr.channel + 1})
              </option>
            ))}
          </select>
        </label>
        {field(
          'SMF channel',
          routingTrack.channel + 1,
          n =>
            s.change(d => {
              d.tracks[trackIdx].channel = n - 1;
            }),
          1,
          16,
          1,
        )}
        <label className="gm-export-select">
          <span>GM program</span>
          <select
            aria-label="Program"
            value={routingTrack.program}
            onChange={e =>
              s.change(d => {
                d.tracks[trackIdx].program = Number(e.target.value);
              })
            }
          >
            {gmPrograms.map((name, idx) => (
              <option key={name} value={idx}>
                {formatGmProgram(idx)}
              </option>
            ))}
          </select>
        </label>
      </details>
      <Item icon="game" label="ExoJS + TypeScript" run={run(() => void s.export('Native').catch(s.report))} />
      <p>The ExoJS ZIP packages samples, instruments, sequences and a runnable player.</p>
    </div>
  );
};

const Options = ({
  s,
  name,
  close,
  openMenu,
  requestPitchFit,
  requestCenterC4,
  zoomTo,
  fitTimeline,
  velocityOpen,
  setVelocityOpen,
  inspect,
  toggleInspect,
  focus,
  toggleFocus,
  theme,
  toggleTheme,
}: {
  s: Session;
  name: Menu;
  close: () => void;
  openMenu: (next: Menu) => void;
  requestPitchFit: () => void;
  requestCenterC4: () => void;
  zoomTo: (zoom: number) => void;
  fitTimeline: () => void;
  velocityOpen: boolean;
  setVelocityOpen: (open: boolean) => void;
  inspect: boolean;
  toggleInspect: () => void;
  focus: boolean;
  toggleFocus: () => void;
  theme: 'dark' | 'light';
  toggleTheme: () => void;
}) => {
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
  const selectedNotes = s.selectedNotes;
  const firstNoteRef = selectedNotes[0];
  const first = firstNoteRef ? p.tracks[firstNoteRef.track]?.clips[firstNoteRef.clip]?.notes[firstNoteRef.index] : undefined;
  const firstTrack = firstNoteRef ? p.tracks[firstNoteRef.track] : t;
  const splitAllowed = canSplit(p, selected, s.engine.beat);
  const common = (
    <>
      <Item icon="copy" label="Copy" shortcut="Ctrl C" disabled={selected.kind === 'none'} run={run(() => s.editSelection('copy'))} />
      <Item icon="remove" label="Cut" shortcut="Ctrl X" disabled={selected.kind === 'none'} run={run(() => s.editSelection('cut'))} />
      <Item icon="roll" label="Paste at cursor" shortcut="Ctrl V" disabled={!s.clipboard} run={run(() => s.editSelection('paste'))} />
      <Item icon="split" label="Split at cursor" shortcut="Ctrl E" disabled={!splitAllowed} run={run(() => s.editSelection('split'))} />
    </>
  );
  const editNotes = (
    <>
      <Item icon="copy" label="Copy notes" shortcut="Ctrl C" disabled={!first} run={run(() => s.editSelection('copy'))} />
      <Item icon="roll" label="Paste notes" shortcut="Ctrl V" disabled={!s.clipboard} run={run(() => s.editSelection('paste'))} />
      <Item icon="copy" label="Duplicate notes" shortcut="Ctrl D" disabled={!first} run={run(() => s.editSelection('duplicate'))} />
      <Item icon="time" label="Connect to next attack" disabled={!first} run={run(() => s.editSelection('legato'))} />
      <Item icon="time" label="Halve note length" disabled={!first} run={run(() => s.editSelection('shorten'))} />
      <Item icon="cursor" label="Select all notes" shortcut="Ctrl A" run={run(() => s.editSelection('all'))} />
      <Item icon="quantize" label="Quantize selection" shortcut="Q" disabled={!first} run={run(() => s.quantize())} />
      <Item
        icon="up"
        label="Transpose up"
        disabled={!first}
        run={run(() => {
          s.notes(n => {
            n.note = clamp(n.note + 1, 0, 127);
          });

          if (first && s.auditionNotes) {
            void s.engine.pulseNoteAudition(s.read(), firstTrack, clamp(first.note + 1, 0, 127), first.velocity).catch(s.report);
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

          if (first && s.auditionNotes) {
            void s.engine.pulseNoteAudition(s.read(), firstTrack, clamp(first.note - 1, 0, 127), first.velocity).catch(s.report);
          }
        })}
      />
      <Item icon="remove" label="Delete notes" shortcut="Del" disabled={!first} run={run(() => s.editSelection('delete'))} />
      <hr />
      <Item icon="fit" label="Fit pitch range" run={run(requestPitchFit)} />
      <Item icon="roll" label="Center at C4" run={run(requestCenterC4)} />
    </>
  );

  switch (name) {
    case 'Automation':
      return <Automation s={s} />;
    case 'File':
      return (
        <>
          <h3>Project</h3>
          <Title
            name={p.title}
            label="Project name"
            set={v =>
              s.change(d => {
                d.title = v;
              }, 'record')
            }
          />
          <Item icon="plus" disabled={s.bridge?.enabled} label="New project" run={run(() => s.replace(project()))} />
          <Item icon="open" disabled={s.bridge?.enabled} label="Open project or MIDI" shortcut="Ctrl O" run={run(() => pick('Open'))} />
          <Item icon="save" label="Save" shortcut="Ctrl S" run={run(() => void s.local(true).catch(s.report))} />
          <Item icon="open" disabled={s.bridge?.enabled} label="Reopen" run={run(() => void s.local(false).catch(s.report))} />
          <Item
            icon="undo"
            disabled={s.bridge?.enabled}
            label="Recover autosave"
            run={run(() => void s.local(false, true).catch(s.report))}
          />
          <Item icon="export" label="Project JSON" run={run(() => void s.export('JSON').catch(s.report))} />
          <Item icon="audio" label="Export…" shortcut="Ctrl Shift E" run={() => openMenu('Export')} />
          <hr />
          <h3>Reference score</h3>
          {demos.map(({ title, genre }, k) => (
            <Item
              key={title}
              disabled={s.bridge?.enabled}
              icon="note"
              label={title}
              shortcut={genre}
              run={run(() => s.replace(project(k)))}
            />
          ))}
        </>
      );
    case 'Edit':
      if (s.bridge?.enabled) {
        return (
          <>
            <h3>Agent owns the score</h3>
            <Item icon="cursor" label="Select all" run={run(() => s.editSelection('all'))} />
            <Item icon="copy" label="Copy" disabled={selected.kind === 'none'} run={run(() => s.editSelection('copy'))} />
            <Item icon="close" label="Take over to edit" run={run(() => s.bridge?.end())} />
          </>
        );
      }

      return (
        <>
          <h3>Edit</h3>
          <Item
            icon="undo"
            label="Undo"
            shortcut="Ctrl Z"
            disabled={s.bridge?.enabled === true || !s.history.past.length}
            run={run(() => s.undo())}
          />
          <Item
            icon="redo"
            label="Redo"
            shortcut="Ctrl Shift Z"
            disabled={s.bridge?.enabled === true || !s.history.future.length}
            run={run(() => s.undo(true))}
          />
          <hr />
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
          <hr />
          <Item icon="cursor" label="Select all" shortcut="Ctrl A" run={run(() => s.editSelection('all'))} />
          <Item
            icon="close"
            label="Clear selection"
            shortcut="Esc"
            disabled={selected.kind === 'none'}
            run={run(() => s.editSelection('clear'))}
          />
          {s.range && (
            <Item icon="play" label="Audition time range" run={run(() => s.run({ name: 'playback_control', action: 'audition' }))} />
          )}
          <hr />
          <Item icon="quantize" label="Quantize selection" shortcut="Q" disabled={!first} run={run(() => s.quantize())} />
          <Item icon="time" label="Connect to next attack" disabled={!first} run={run(() => s.editSelection('legato'))} />
          <Item icon="time" label="Halve note length" disabled={!first} run={run(() => s.editSelection('shorten'))} />
          <Item
            icon="up"
            label="Transpose up"
            disabled={!first}
            run={run(() => {
              s.notes(n => {
                n.note = clamp(n.note + 1, 0, 127);
              });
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
            })}
          />
        </>
      );
    case 'View':
      return (
        <>
          <h3>View</h3>
          <Item icon="plus" label="Zoom in" shortcut="+" run={run(() => zoomTo(s.zoom * 1.25))} />
          <Item icon="minus" label="Zoom out" shortcut="-" run={run(() => zoomTo(s.zoom * 0.8))} />
          <Item icon="fit" label="Fit timeline" run={run(fitTimeline)} />
          <Item icon="fit" label="Fit pitch range" run={run(requestPitchFit)} />
          <Item icon="roll" label="Center at C4" run={run(requestCenterC4)} />
          <hr />
          <Item icon="follow" label="Follow playhead" checked={s.follow} run={run(() => s.options({ follow: !s.follow }))} />
          <Item icon="magnet" label="Snap to grid" checked={s.snap} run={run(() => s.options({ snap: !s.snap }))} />
          <Item
            icon="sound"
            label="Audition notes"
            checked={s.auditionNotes}
            run={run(() => s.options({ auditionNotes: !s.auditionNotes }))}
          />
          <Item icon="velocity" label="Velocity lane" checked={velocityOpen} run={run(() => setVelocityOpen(!velocityOpen))} />
          <Item icon="panel" label="Inspector" checked={inspect} run={run(toggleInspect)} />
          <Item icon={focus ? 'shrink' : 'expand'} label="Focus mode" checked={focus} run={run(toggleFocus)} />
          <Item icon="theme" label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} run={run(toggleTheme)} />
          <hr />
          <Item icon="key" label="Keyboard shortcuts" run={() => openMenu('Shortcuts')} />
        </>
      );
    case 'Export':
      return <ExportPanel s={s} close={close} />;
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
          <p>Drag the Arrangement ruler to loop. Click either ruler to seek. Stop jumps to loop start.</p>
        </>
      );
    case 'MIDI':
      return (
        <>
          <h3>Live MIDI input</h3>
          <div className="midi-status-row">
            <small>
              Device: <b>{s.engine.input ? (s.engine.input.name ?? 'Connected') : 'Not connected'}</b>
            </small>
            <button
              type="button"
              className="mini-btn"
              onClick={() => {
                if (s.engine.input) {
                  s.disconnect();
                  s.options({ message: 'MIDI off' });
                } else {
                  void s.connect().catch(s.report);
                }
              }}
            >
              {s.engine.input ? 'Disconnect' : 'Connect'}
            </button>
          </div>
          {field(
            'MIDI channel',
            t.channel + 1,
            n =>
              s.change(d => {
                d.tracks[i].channel = n - 1;
              }),
            1,
            16,
            1,
          )}
          <label className="fx-toggle">
            <input
              type="checkbox"
              aria-label="Arm MIDI recording"
              disabled={s.bridge?.enabled === true || !s.engine.input}
              checked={s.recording}
              onChange={e => {
                s.clearKeys();
                s.options({ recording: e.target.checked });
              }}
            />
            <span>Arm recording into {t.name}</span>
          </label>
          <p>Filters live MIDI recording for {t.name}. Configure SMF export programs under Export.</p>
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
                type="button"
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
                const delta = n - d.tracks[i].clips[j].start;

                if (Math.abs(delta) > 1e-6) {
                  shift(d, { kind: 'clips', items: [{ track: i, clip: j }] }, delta, 0, false);
                }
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
                const delta = n - d.tracks[i].clips[j].length;

                if (Math.abs(delta) > 1e-6) {
                  shift(d, { kind: 'clips', items: [{ track: i, clip: j }] }, delta, 0, true);
                }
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
          <h3>{selectedNotes.length} notes selected</h3>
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
          {editNotes}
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
            ['Marquee select', 'Drag empty lane / Select tool'],
            ['Toggle loop', 'Shift L'],
            ['Loop selection', 'Ctrl L'],
            ['Reset project loop', 'Ctrl Shift L'],
            ['Duplicate / split', 'Ctrl D / E'],
            ['Export audio / MIDI / ExoJS', 'Ctrl Shift E'],
            ['Cut / clear', 'Ctrl X / Esc'],
            ['Move note / clip', 'Arrows / drag'],
            ['Resize note', 'Drag left or right edge'],
            ['Free drag (no snap)', 'Hold Alt'],
            ['Quantize', 'Q'],
            ['Copy / paste', 'Ctrl C / V'],
            ['Duplicate clip', 'Alt + drag'],
            ['Zoom timeline', 'Ctrl + scroll / + -'],
            ['Horizontal scroll', 'Shift + scroll'],
            ['Set / move loop', 'Drag Arrangement ruler'],
            ['Seek / scrub', 'Click ruler / drag Piano ruler'],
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
    z = s.zoom,
    navExtent = s.navExtent;
  const rootRef = useRef<HTMLDivElement>(null),
    arrangeRef = useRef<HTMLDivElement>(null),
    rollRef = useRef<HTMLDivElement>(null),
    stripRef = useRef<HTMLDivElement>(null),
    hbarRef = useRef<HTMLDivElement>(null),
    hbarTrackRef = useRef<HTMLDivElement>(null),
    hbarThumbRef = useRef<HTMLDivElement>(null),
    draggingScrollbarRef = useRef(false),
    scrollbarCleanupRef = useRef<(() => void) | null>(null),
    pendingScrollRef = useRef<number | null>(null),
    scrollXRef = useRef(0),
    expectedScrollRef = useRef(new WeakMap<HTMLElement, number>());
  const [dragLoop, setDragLoop] = useState<number[]>();
  const [pop, setPop] = useState<{ name: Menu; at: Anchor }>();
  const [inspect, setInspect] = useState(() => innerWidth > 850);
  const [focus, setFocus] = useState(false);
  const [velocityOpen, setVelocityOpen] = useState(() => readStoredBool('studio-vel-open', true));
  const [pitchFitNonce, setPitchFitNonce] = useState(0);
  const [centerC4Nonce, setCenterC4Nonce] = useState(0);
  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
  );
  const [split, setSplit] = useState(() => dimension('rows', 40, 18, 82)),
    [width, setWidth] = useState(() => dimension('side', 368, 300, 640));
  const [availWidth, setAvailWidth] = useState(0);
  const hasHScroll = availWidth > 0 && navExtent * z > availWidth + 1.5;

  useEffect(() => () => scrollbarCleanupRef.current?.(), []);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        localStorage.setItem('studio-rows', String(split));
        localStorage.setItem('studio-side', String(width));
        localStorage.setItem('studio-vel-open', String(velocityOpen));
      } catch {
        return;
      }
    }, 180);

    return () => clearTimeout(timer);
  }, [split, width, velocityOpen]);
  const close = useCallback(() => setPop(undefined), []);
  const requestPitchFit = useCallback(() => setPitchFitNonce(n => n + 1), []);
  const requestCenterC4 = useCallback(() => setCenterC4Nonce(n => n + 1), []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);

    try {
      localStorage.setItem('exo-theme', next);
    } catch {
      return;
    }
  };

  const getMaxScroll = useCallback(() => {
    const scroller = arrangeRef.current?.clientWidth ? arrangeRef.current : rollRef.current;

    if (scroller) {
      return Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    }

    return Math.max(0, Math.round(navExtent * s.zoom - availWidth));
  }, [navExtent, s, availWidth]);

  const updateHbarThumb = useCallback(
    (scrollPos: number) => {
      const thumb = hbarThumbRef.current;
      const track = hbarTrackRef.current;

      if (!thumb || !track) {
        return;
      }

      const maxScroll = getMaxScroll();
      const total = Math.max(1, availWidth + maxScroll);
      const visible = Math.max(1, availWidth);
      const trackW = track.clientWidth;

      if (maxScroll <= 0 || trackW <= 0) {
        thumb.style.width = '100%';
        thumb.style.transform = 'translateX(0px)';
        track.setAttribute('aria-valuenow', '0');

        return;
      }

      const thumbW = Math.min(trackW, Math.max(36, Math.round((visible / total) * trackW)));
      const maxTravel = Math.max(0, trackW - thumbW);
      const frac = clamp(scrollPos, 0, maxScroll) / maxScroll;
      const leftPx = Math.round(frac * maxTravel);
      thumb.style.width = `${thumbW}px`;
      thumb.style.transform = `translateX(${leftPx}px)`;
      track.setAttribute('aria-valuenow', String(Math.round(frac * 100)));
    },
    [getMaxScroll, availWidth],
  );

  const syncScroll = useCallback(
    (left: number, source?: HTMLElement | null, manual = false) => {
      const maxScroll = getMaxScroll();
      const target = clamp(left, 0, maxScroll);
      const moved = Math.abs(target - scrollXRef.current) > 0.5;
      scrollXRef.current = target;

      if (manual && moved && s.follow) {
        s.options({ follow: false });
      }

      const expected = expectedScrollRef.current;

      for (const el of [arrangeRef.current, rollRef.current, stripRef.current, hbarRef.current]) {
        if (!el || el === source) {
          continue;
        }

        const clamped = Math.min(target, Math.max(0, el.scrollWidth - el.clientWidth));

        if (Math.abs(el.scrollLeft - clamped) > 0.5) {
          expected.set(el, clamped);
          el.scrollLeft = clamped;
        }
      }

      updateHbarThumb(target);
    },
    [getMaxScroll, s, updateHbarThumb],
  );

  const onPaneScroll = useCallback(
    (el: HTMLElement) => {
      const expected = expectedScrollRef.current.get(el);

      if (expected !== undefined && Math.abs(el.scrollLeft - expected) <= 2) {
        expectedScrollRef.current.delete(el);

        return;
      }

      expectedScrollRef.current.delete(el);
      syncScroll(el.scrollLeft, el, true);
    },
    [syncScroll],
  );

  const timelineMetrics = useCallback(() => {
    const scroller = arrangeRef.current?.clientWidth ? arrangeRef.current : rollRef.current;

    if (!scroller) {
      return { scroller: null, headWidth: 168, avail: 800 };
    }

    const headWidth = scroller.querySelector<HTMLElement>('.ruler strong')?.offsetWidth ?? 168;

    return { scroller, headWidth, avail: Math.max(120, scroller.clientWidth - headWidth) };
  }, []);

  const zoomTo = useCallback(
    (nextZoom: number, anchorPoint?: { beat: number; viewportX: number }) => {
      const maxZoom = Math.max(240, Math.ceil(s.minZoom * 2));
      const clamped = Number(clamp(nextZoom, s.minZoom, maxZoom).toFixed(4));
      const oldZoom = s.zoom;

      if (Math.abs(clamped - oldZoom) < 1e-4) {
        return;
      }

      const { scroller, avail } = timelineMetrics();

      if (scroller) {
        const currentScroll = pendingScrollRef.current ?? scrollXRef.current;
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
    const fit = Math.max(0.05, Number((avail / Math.max(1, s.navExtent)).toFixed(4)));
    pendingScrollRef.current = 0;

    if (s.manualZoom === undefined && Math.abs(s.fitZoom - fit) < 1e-3) {
      pendingScrollRef.current = null;
      syncScroll(0);

      return;
    }

    s.options({ minZoom: fit, fitZoom: fit, manualZoom: undefined });
  }, [s, timelineMetrics, syncScroll]);

  useLayoutEffect(() => {
    if (pendingScrollRef.current !== null) {
      const target = pendingScrollRef.current;
      pendingScrollRef.current = null;
      syncScroll(target);
    } else {
      updateHbarThumb(scrollXRef.current);
    }
  }, [z, s.version, hasHScroll, availWidth, syncScroll, updateHbarThumb]);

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
    const editors = rootRef.current?.querySelector<HTMLElement>('.editors');

    if (!editors) {
      return;
    }

    const onWheel = (e: WheelEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const scroller = target?.closest<HTMLDivElement>('.arrange, .roll, .velocity');

      if (!scroller) {
        return;
      }

      let scale = 1;

      if (e.deltaMode === 1) {
        scale = 16;
      } else if (e.deltaMode === 2) {
        scale = 400;
      }

      const dx = e.deltaX * scale;
      const dy = e.deltaY * scale;

      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const rect = scroller.getBoundingClientRect();
        const headEl = scroller.querySelector<HTMLElement>('.ruler strong, .vrow strong');
        const headWidth = headEl?.offsetWidth ?? 168;
        const avail = Math.max(1, scroller.clientWidth - headWidth);
        const viewportX = clamp(e.clientX - rect.left - headWidth, 0, avail);
        const currentScroll = pendingScrollRef.current ?? scrollXRef.current;
        const beat = Math.max(0, (currentScroll + viewportX) / s.zoom);
        const maxZoom = Math.max(240, Math.ceil(s.minZoom * 2));
        const factor = Math.exp(-dy * 0.0025);
        let next = Number(clamp(s.zoom * factor, s.minZoom, maxZoom).toFixed(4));

        if (Math.abs(next - s.zoom) < 1e-3 && dy !== 0) {
          next = clamp(s.zoom * (dy < 0 ? 1.05 : 0.95), s.minZoom, maxZoom);
        }

        zoomTo(next, { beat, viewportX });
      } else if (e.shiftKey && Math.abs(dy) >= Math.abs(dx)) {
        e.preventDefault();
        syncScroll(scrollXRef.current + dy, null, true);
      } else if (Math.abs(dx) > 0 && Math.abs(dx) >= Math.abs(dy)) {
        e.preventDefault();
        syncScroll(scrollXRef.current + dx, null, true);
      }
    };

    editors.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      editors.removeEventListener('wheel', onWheel);
    };
  }, [s, zoomTo, syncScroll]);

  const shared: SharedTimeline = {
    dragLoop,
    setDragLoop,
    syncScroll,
    onPaneScroll,
    zoomTo,
    fitTimeline,
    requestPitchFit,
    pitchFitNonce,
    requestCenterC4,
    centerC4Nonce,
    velocityOpen,
    setVelocityOpen,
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
    const adapt = () => setInspect(!screen.matches);
    screen.addEventListener('change', adapt);

    return () => screen.removeEventListener('change', adapt);
  }, []);
  useEffect(() => {
    const root = rootRef.current!;
    const viewport = root.querySelector<HTMLElement>('.editors')!;
    let pending = 0;

    const recalcViewport = () => {
      const a = arrangeRef.current?.clientWidth ? arrangeRef.current : rollRef.current;

      if (!a?.clientWidth) {
        return;
      }

      const track = a.querySelector<HTMLElement>('.ruler strong');
      const rawAvail = Math.max(1, a.clientWidth - (track?.offsetWidth ?? 168));
      const gutter = Math.max(0, a.offsetWidth - a.clientWidth);
      viewport.style.setProperty('--vscroll-gutter', `${gutter}px`);
      const dynamicMin = Math.max(0.05, Number((rawAvail / Math.max(1, s.navExtent)).toFixed(4)));

      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        const clampedManual =
          s.manualZoom !== undefined ? clamp(s.manualZoom, dynamicMin, Math.max(240, Math.ceil(dynamicMin * 2))) : undefined;
        s.options({ minZoom: dynamicMin, fitZoom: dynamicMin, manualZoom: clampedManual });
        setAvailWidth(prev => (prev === rawAvail ? prev : rawAvail));
      });
    };

    recalcViewport();
    const resize = new ResizeObserver(recalcViewport);
    resize.observe(viewport);

    return () => {
      resize.disconnect();
      cancelAnimationFrame(pending);
    };
  }, [s.history, s, navExtent, inspect, width]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        !event.altKey &&
        !event.repeat &&
        event.key.toLowerCase() === 'e' &&
        !event.defaultPrevented &&
        !pop
      ) {
        const target = event.target;
        const textField =
          (target instanceof HTMLElement && target.isContentEditable) ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          (target instanceof HTMLInputElement && target.type !== 'range');

        if (textField) {
          return;
        }

        event.preventDefault();
        const fileBtn = rootRef.current?.querySelector<HTMLElement>('button[aria-label="File"]');

        if (fileBtn) {
          setPop({ name: 'Export', at: anchor(fileBtn) });
        }

        return;
      }

      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }

      if (pop) {
        close();
        pop.at.target.focus({ preventScroll: true });
      } else if (innerWidth <= 850 && inspect) {
        setInspect(false);
      } else {
        setFocus(false);
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [inspect, pop, close]);

  useEffect(() => {
    const map = new TimeSignatureMap(p.meter);
    const tempoMap = new TempoMap(p.tempo);
    const totalTimeLabel = formatElapsedTime(tempoMap.beatToTime(s.extent));
    const el = rootRef.current!;
    const meter = el.querySelector('meter')!;
    const readout = el.querySelector('output')!;
    const elapsedEl = el.querySelector<HTMLElement>('[data-elapsed-time]');
    const view = el.querySelector<HTMLElement>('.arrange')!;
    const vectorCanvas = el.querySelector<HTMLCanvasElement>('[data-vectorscope]');
    const vectorCtx = vectorCanvas?.getContext('2d') ?? null;
    const vectorState = createVectorscopeState();
    const masterPeakEl = el.querySelector<HTMLElement>('[data-master-peak]');
    const meterLEl = el.querySelector<HTMLElement>('[data-master-meter-l]');
    const meterREl = el.querySelector<HTMLElement>('[data-master-meter-r]');
    const dbLEl = el.querySelector<HTMLElement>('[data-master-db-l]');
    const dbREl = el.querySelector<HTMLElement>('[data-master-db-r]');
    const corrEl = el.querySelector<HTMLElement>('[data-stereo-corr]');
    const corrDotEl = el.querySelector<HTMLElement>('[data-stereo-corr-dot]');
    const compGrEl = el.querySelector<HTMLElement>('[data-comp-gr]');
    const memEl = el.querySelector<HTMLElement>('[data-memory-status]');
    const wave = new Float32Array(1024);
    const leftBuf = new Float32Array(1024);
    const rightBuf = new Float32Array(1024);
    const trackPeakHold = new Float32Array(32);
    const rootStyle = getComputedStyle(el);
    const scopeColors = {
      trace: rootStyle.getPropertyValue('--accent').trim() || '#58a6ff',
      grid: rootStyle.getPropertyValue('--line').trim() || '#444c56',
      label: rootStyle.getPropertyValue('--muted').trim() || '#8b949e',
      warn: rootStyle.getPropertyValue('--danger').trim() || '#f85149',
    };
    let peakHoldL = 0;
    let peakHoldR = 0;
    let id = 0;

    const frame = () => {
      const e = s.engine,
        b = e.beat;
      const cssW = vectorCanvas ? Math.max(80, Math.round(vectorCanvas.clientWidth || 148)) : 148;
      const cssH = vectorCanvas ? Math.max(80, Math.round(vectorCanvas.clientHeight || 148)) : 148;
      el.style.setProperty('--pos', `${b * z}px`);
      const position = map.beatToPosition(b);
      readout.value = `${String(position.bar + 1).padStart(3, '0')} · ${String((position.beat + 1).toFixed(2))}`;

      if (elapsedEl) {
        elapsedEl.textContent = `${formatElapsedTime(tempoMap.beatToTime(b))} / ${totalTimeLabel}`;
      }

      if (e.playback?.ended) {
        e.stop(false);
        s.clearAuditionScope();
        s.options({ message: 'Ended' });
      }

      const scroller = view.clientWidth ? view : rollRef.current;

      if (!draggingScrollbarRef.current && scroller && s.follow && e.playback?.state === 'playing') {
        const headWidth = scroller.querySelector<HTMLElement>('.ruler strong')?.offsetWidth ?? 168;
        const avail = Math.max(120, scroller.clientWidth - headWidth);
        const x = b * z;

        if (x >= scrollXRef.current + avail - 16 || x < scrollXRef.current) {
          syncScroll(Math.max(0, x - 24), null, false);
        }
      }

      if (memEl) {
        const stats = e.stats();
        memEl.textContent = formatMib(stats.bytes);
        memEl.dataset.memoryBytes = String(stats.bytes);
        memEl.dataset.memoryCached = String(stats.cachedEntries);
        memEl.dataset.memoryPinned = String(stats.pinnedEntries);
        memEl.dataset.memoryPending = String(stats.pendingCount);
        memEl.dataset.memoryEvicted = String(stats.evictedCount);
      }

      if (vectorCanvas && vectorCtx) {
        e.readStereoSamples(leftBuf, rightBuf);
        const metrics = analyzeStereo(leftBuf, rightBuf);
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const targetW = Math.round(cssW * dpr);
        const targetH = Math.round(cssH * dpr);

        if (vectorCanvas.width !== targetW || vectorCanvas.height !== targetH) {
          vectorCanvas.width = targetW;
          vectorCanvas.height = targetH;
        }

        vectorCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawVectorscope(vectorCtx, cssW, cssH, leftBuf, rightBuf, metrics, scopeColors, vectorState);

        peakHoldL = Math.max(metrics.peakL, peakHoldL * 0.96);
        peakHoldR = Math.max(metrics.peakR, peakHoldR * 0.96);

        const updateLr = (bar: HTMLElement | null, dbNode: HTMLElement | null, hold: number, db: number, clip: boolean) => {
          if (bar) {
            bar.dataset.clip = String(clip);
            const fill = bar.querySelector<HTMLElement>('.track-meter-fill');
            const peakEl = bar.querySelector<HTMLElement>('.track-meter-peak');

            if (fill) {
              fill.style.height = `${dbfsToMeterRatio(db) * 100}%`;
            }

            if (peakEl) {
              peakEl.style.bottom = `${Math.min(98, dbfsToMeterRatio(linearToDbfs(hold)) * 100)}%`;
            }
          }

          if (dbNode) {
            dbNode.textContent = clip ? 'CLIP' : formatDbfs(db);
            dbNode.dataset.clip = String(clip);
          }
        };

        updateLr(meterLEl, dbLEl, peakHoldL, metrics.dbL, metrics.clipL);
        updateLr(meterREl, dbREl, peakHoldR, metrics.dbR, metrics.clipR);

        if (corrEl) {
          const sign = metrics.correlation > 0.005 ? '+' : '';
          corrEl.textContent = metrics.silent ? '0.00' : `${sign}${metrics.correlation.toFixed(2)}`;
          corrEl.dataset.phase = metrics.correlation < -0.25 ? 'warn' : 'ok';
        }

        if (corrDotEl) {
          const pct = metrics.silent ? 50 : ((metrics.correlation + 1) / 2) * 100;
          corrDotEl.style.left = `${clamp(pct, 2, 98)}%`;
          corrDotEl.dataset.phase = metrics.correlation < -0.25 ? 'warn' : 'ok';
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
        const dbfs = peak <= 0.00001 ? '-∞ dBFS' : `${(20 * Math.log10(peak)).toFixed(1)} dBFS`;
        meter.title = peak >= 1 ? 'Clipping' : dbfs;

        if (masterPeakEl) {
          masterPeakEl.textContent = peak >= 1 ? 'CLIP' : dbfs;
          masterPeakEl.dataset.clip = String(peak >= 1);
        }

        if (compGrEl) {
          const gr = e.compressorReduction;
          compGrEl.textContent = `GR ${gr.toFixed(1)} dB`;
        }

        const trackMeters = el.querySelectorAll<HTMLElement>('[data-track-meter]');

        if (trackMeters.length) {
          const peaks = e.readTrackPeaks(trackMeters.length);

          trackMeters.forEach((node, idx) => {
            const level = clamp(peaks[idx] ?? 0, 0, 1.5);
            trackPeakHold[idx] = Math.max(level, trackPeakHold[idx] * 0.96);
            const fill = node.querySelector<HTMLElement>('.track-meter-fill');
            const hold = node.querySelector<HTMLElement>('.track-meter-peak');
            node.dataset.clip = String(level >= 1);

            if (fill) {
              fill.style.height = `${Math.min(100, level * 100)}%`;
            }

            if (hold) {
              hold.style.bottom = `${Math.min(98, trackPeakHold[idx] * 100)}%`;
            }
          });
        }
      }

      id = requestAnimationFrame(frame);
    };

    frame();

    return () => cancelAnimationFrame(id);
  }, [s, z, p.meter, p.tempo, s.extent, p.tracks.length, s.panel, inspect, theme, syncScroll]);

  const toggle = () => setInspect(!inspect);
  const agent = s.bridge;
  const activity = agent?.range ?? agent?.changes;
  const following = agent?.follow;
  useEffect(() => {
    if (!following || !activity) {
      return;
    }

    syncScroll(Math.max(0, activity.start * s.zoom - 60));
    const lane = arrangeRef.current?.querySelectorAll<HTMLElement>('.lane')[activity.tracks[0]];
    const viewport = arrangeRef.current;

    if (lane && viewport) {
      const offset = lane.getBoundingClientRect().top - viewport.getBoundingClientRect().top;

      if (offset < 30 || offset + lane.offsetHeight > viewport.clientHeight) {
        viewport.scrollTop += offset - 30;
      }
    }

    const note = rollRef.current?.querySelector<HTMLElement>('.note[data-changed=true]');

    if (note && rollRef.current) {
      const offset = note.getBoundingClientRect().top - rollRef.current.getBoundingClientRect().top;

      if (offset < 24 || offset + note.offsetHeight > rollRef.current.clientHeight) {
        rollRef.current.scrollTop += offset - rollRef.current.clientHeight / 2;
      }
    }
  }, [activity, following, s, syncScroll]);
  const playing = s.engine.playback?.state === 'playing';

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
      data-owned={agent?.enabled}
      data-focus={focus}
      data-inspect={inspect}
      style={{ '--tone': s.color, '--split': `${split}%`, '--inspector': `${width}px` } as CSSProperties}
    >
      {['Open', 'Layer', 'Sample / SFZ'].map(label => (
        <FileInput s={s} key={label} label={label} />
      ))}
      {agent?.disconnected && (
        <div className="agent-audition" role="status">
          <strong>Agent disconnected</strong>
          <span className="agent-detail">You have control. Your project stays open. Reconnect and allow a new session to resume.</span>
        </div>
      )}
      {agent?.connected && (
        <div className="agent-audition" role="group" aria-label="Agent control" data-state={agent.label}>
          <strong>Local agent · This session</strong>
          {agent.enabled ? (
            <>
              <span role="status">
                {agent.label}
                {agent.comparison && ` · Score ${agent.comparison}`}
              </span>
              <span className="agent-detail" aria-live="polite">
                {agent.detail}
              </span>
              <label>
                <input
                  type="checkbox"
                  checked={agent.follow}
                  onChange={e => {
                    agent.setFollow(e.target.checked);
                  }}
                />{' '}
                Follow agent
              </label>
              {agent.comparison && (
                <button
                  type="button"
                  disabled={agent.editing}
                  onClick={() => agent.compare()}
                  title="Compare the last gesture with the previous score"
                >
                  {agent.comparison === 'B' ? 'Undo to A' : 'Redo to B'}
                </button>
              )}
              {agent.comparison === 'A' && (
                <button type="button" disabled={!!agent.active} onClick={() => agent.selectRevision(s.revision, 'A')}>
                  Keep A
                </button>
              )}
              {agent.active && (
                <button type="button" onClick={() => agent.invalidate()}>
                  Cancel capture
                </button>
              )}
              <button type="button" className="agent-primary" onClick={() => agent.end()}>
                Take over
              </button>
            </>
          ) : (
            <>
              <span className="agent-detail">
                {s.agentBlocked ? 'Finish recording or loading first' : `${p.title} · Edit score and audition isolated audio`}
              </span>
              {s.revision === 0 && <span>Previous draft? File &gt; Recover autosave before editing.</span>}
              <button type="button" className="agent-primary" disabled={s.agentBlocked} onClick={() => void agent.enable().catch(s.report)}>
                Allow this session
              </button>
              <button type="button" onClick={() => agent.end()}>
                Disconnect
              </button>
            </>
          )}
        </div>
      )}
      <div className="transport">
        <div className="project row menu-bar">
          <a className="brand-home" href={import.meta.env.BASE_URL} aria-label="ExoJS home" title="Back to ExoJS">
            <Icon name="home" />
          </a>
          <button type="button" className="menu-btn" aria-label="File" aria-expanded={pop?.name === 'File'} onClick={e => show('File', e)}>
            File
          </button>
          <button type="button" className="menu-btn" aria-label="Edit" aria-expanded={pop?.name === 'Edit'} onClick={e => show('Edit', e)}>
            Edit
          </button>
          <button type="button" className="menu-btn" aria-label="View" aria-expanded={pop?.name === 'View'} onClick={e => show('View', e)}>
            View
          </button>
          <span className="bar-sep" aria-hidden="true" />
          <Action
            icon="undo"
            label="Undo"
            title={shortcut('Undo (Ctrl Z)')}
            disabled={s.bridge?.enabled === true || !s.history.past.length}
            onClick={() => s.undo()}
          />
          <Action
            icon="redo"
            label="Redo"
            title={shortcut('Redo (Ctrl Shift Z)')}
            disabled={s.bridge?.enabled === true || !s.history.future.length}
            onClick={() => s.undo(true)}
          />
          <button
            type="button"
            className="project-badge"
            data-project-title={p.title}
            title={`${p.title} · Open File menu to rename`}
            onClick={e => show('File', e)}
          >
            <span>{p.title}</span>
            {s.saved !== p && !!s.history.past.length && <span className="dirty-dot" title="Unsaved edits" aria-label="Unsaved edits" />}
          </button>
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
            title={s.engine.input ? 'Arm MIDI recording' : 'Open MIDI input to connect and record'}
            disabled={s.bridge?.enabled === true || !s.engine.input}
            onClick={() => {
              s.clearKeys();
              s.options({ recording: !s.recording });
            }}
          />
          <button
            type="button"
            className="midi-btn"
            aria-label="MIDI"
            aria-expanded={pop?.name === 'MIDI'}
            data-connected={!!s.engine.input}
            title={
              s.engine.input
                ? `MIDI connected: ${s.engine.input.name ?? 'Device'} · Channel ${s.track.channel + 1}`
                : 'MIDI input & recording'
            }
            onClick={e => show('MIDI', e)}
          >
            <i className="midi-dot" aria-hidden="true" />
            <span>MIDI</span>
          </button>
          <div className="clock" title="Musical bar · beat and elapsed / total time">
            <output aria-label="Bar and beat" aria-live="off" />
            <span className="clock-time" data-elapsed-time aria-label="Elapsed time" />
          </div>
          <div className="loop-controls">
            <Action
              icon="loop"
              label="Loop"
              disabled={agent?.enabled}
              title="Project loop (Shift L)"
              aria-pressed={p.loop}
              onClick={() => s.toggleLoop()}
            />
            <Action label="Loop range" disabled={agent?.enabled} icon="down" onClick={e => show('Loop', e)} />
          </div>
          <Action icon="click" aria-pressed={s.engine.click} label="Metronome" onClick={() => s.metronome()} />
        </div>
        <div className="global row">
          <meter min={0} max={1} low={0.8} high={0.98} optimum={0.5} aria-label="Master peak" />
          <Action icon="panel" label="Inspector" aria-pressed={inspect} onClick={toggle} />
        </div>
      </div>
      <span className="sr-only" role="status" aria-live="polite" data-error={s.message === s.lastError}>
        {s.message}
      </span>
      {s.errorBanner && (
        <div className="toast-error" role="alert">
          <span>{s.errorBanner}</span>
          <Action icon="close" label="Dismiss error" onClick={() => s.dismissError()} />
        </div>
      )}
      <div className="work">
        <div className="editors" data-hscroll={hasHScroll}>
          <Arrangement s={s} show={show} shared={shared} arrangeRef={arrangeRef} />
          <Split name="Resize arrangement" min={18} max={82} value={split} set={setSplit} />
          <Piano s={s} show={show} shared={shared} rollRef={rollRef} stripRef={stripRef} />
          {hasHScroll && (
            <div className="timeline-scrollbar" ref={hbarRef} onScroll={e => onPaneScroll(e.currentTarget)}>
              <div className="hbar-spacer" style={{ width: `calc(var(--head) + ${navExtent * z}px)`, height: 1 }} />
              <div className="hbar-overlay">
                <div className="hbar-gutter" aria-hidden="true" />
                <div
                  className="hbar-track"
                  ref={hbarTrackRef}
                  role="scrollbar"
                  tabIndex={0}
                  aria-orientation="horizontal"
                  aria-label="Timeline horizontal scroll"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={0}
                  onKeyDown={e => {
                    const maxScroll = getMaxScroll();

                    if (maxScroll <= 0) {
                      return;
                    }

                    const pageStep = Math.max(40, Math.round(availWidth * 0.85));
                    const lineStep = Math.max(24, Math.round(availWidth * 0.1));
                    let next: number | undefined;

                    if (e.key === 'ArrowLeft') {
                      next = scrollXRef.current - lineStep;
                    } else if (e.key === 'ArrowRight') {
                      next = scrollXRef.current + lineStep;
                    } else if (e.key === 'PageUp') {
                      next = scrollXRef.current - pageStep;
                    } else if (e.key === 'PageDown') {
                      next = scrollXRef.current + pageStep;
                    } else if (e.key === 'Home') {
                      next = 0;
                    } else if (e.key === 'End') {
                      next = maxScroll;
                    }

                    if (next !== undefined) {
                      e.preventDefault();
                      syncScroll(next, null, true);
                    }
                  }}
                  onPointerDown={e => {
                    if (e.button !== 0) {
                      return;
                    }

                    e.preventDefault();
                    const track = e.currentTarget;
                    const thumb = hbarThumbRef.current;

                    if (!thumb) {
                      return;
                    }

                    // Immediately claim manual ownership: suspend Follow before any drag movement or playback tick!
                    scrollbarCleanupRef.current?.();
                    draggingScrollbarRef.current = true;

                    if (s.follow) {
                      s.options({ follow: false });
                    }

                    track.setPointerCapture(e.pointerId);
                    const thumbRect = thumb.getBoundingClientRect();
                    const onThumbHorizontally = e.clientX >= thumbRect.left && e.clientX <= thumbRect.right;
                    const grabOffset = onThumbHorizontally ? e.clientX - thumbRect.left : thumbRect.width / 2;

                    const applyAt = (clientX: number) => {
                      const curTrack = track.getBoundingClientRect();
                      const curThumbW = thumb.offsetWidth;
                      const maxTravel = Math.max(1, curTrack.width - curThumbW);
                      const leftPx = clamp(clientX - curTrack.left - grabOffset, 0, maxTravel);
                      syncScroll((leftPx / maxTravel) * getMaxScroll(), null, true);
                    };

                    if (!onThumbHorizontally) {
                      applyAt(e.clientX);
                    }

                    const move = (ev: globalThis.PointerEvent) => {
                      applyAt(ev.clientX);
                    };

                    const done = () => {
                      draggingScrollbarRef.current = false;
                      scrollbarCleanupRef.current = null;
                      track.removeEventListener('pointermove', move);
                      track.removeEventListener('pointerup', done);
                      track.removeEventListener('pointercancel', done);
                      track.removeEventListener('lostpointercapture', done);
                    };

                    scrollbarCleanupRef.current = done;
                    track.addEventListener('pointermove', move);
                    track.addEventListener('pointerup', done);
                    track.addEventListener('pointercancel', done);
                    track.addEventListener('lostpointercapture', done);
                  }}
                >
                  <div className="hbar-thumb" ref={hbarThumbRef} />
                </div>
              </div>
            </div>
          )}
        </div>
        {inspect && (
          <>
            <Split side name="Resize inspector" min={300} max={640} value={width} set={setWidth} />
            <Inspector s={s} toggle={toggle} />
          </>
        )}
      </div>
      {pop && (
        <Popup at={pop.at} label={pop.name} close={close}>
          <Options
            s={s}
            name={pop.name}
            openMenu={next => setPop(prev => (prev ? { name: next, at: prev.at } : undefined))}
            requestPitchFit={requestPitchFit}
            requestCenterC4={requestCenterC4}
            zoomTo={zoomTo}
            fitTimeline={fitTimeline}
            velocityOpen={velocityOpen}
            setVelocityOpen={setVelocityOpen}
            inspect={inspect}
            toggleInspect={toggle}
            focus={focus}
            toggleFocus={() => setFocus(prev => !prev)}
            theme={theme}
            toggleTheme={toggleTheme}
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
