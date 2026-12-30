import { midiToNoteName } from '@codexo/exojs/audio/music';
import { type ButtonHTMLAttributes, type ReactNode, useLayoutEffect, useRef } from 'react';

import type { Session } from './session';

const paths = {
  time: 'M4 3v18m16-18v18M4 12h16M8 9l-3 3 3 3m8-6 3 3-3 3',
  menu: 'M3 6h18M3 12h18M3 18h18',
  more: 'M5 11v2m7-2v2m7-2v2',
  down: 'm6 9 6 6 6-6',
  up: 'm6 15 6-6 6 6',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  undo: 'm9 5-6 6 6 6M3 11h11a6 6 0 0 1 6 6v2',
  redo: 'm15 5 6 6-6 6m6-6H10a6 6 0 0 0-6 6v2',
  play: 'M6 4v16l14-8z',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  stop: 'M5 5h14v14H5z',
  rec: 'M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0',
  loop: 'M3 11V8a3 3 0 0 1 3-3h14m-3-3 3 3-3 3m4 5v3a3 3 0 0 1-3 3H4m3-3-3 3 3 3',
  click: 'M4 20 9 4h5l5 16zm6-4L21 5M7 16h9',
  expand: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  shrink: 'M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6',
  panel: 'M3 4h18v16H3zM14 4v16',
  follow: 'M3 12h11m-5-5 5 5-5 5m10-13v16',
  key: 'M2 5h20v14H2zM7 5v8m5-8v8m5-8v8M9 14v5m6-5v5',
  roll: 'M3 6h7v3H3zM12 11h9v3h-9zM5 16h9v3H5z',
  mix: 'M5 3v7m0 4v7M12 3v2m0 4v12M19 3v11m0 4v3M3 10h4v4H3zM10 5h4v4h-4zM17 14h4v4h-4z',
  game: 'M8 6h8q4 0 5 6l1 5q0 5-6-1H8q-6 6-6 1l1-5q1-6 5-6zM6 11h4m-2-2v4m7-1h.1m2-2h.1',
  wave: 'M2 10v4m4-8v12m4-15v18m4-14v10m4-12v14m4-9v4',
  pencil: 'm4 16 13-13 4 4-13 13-5 1zM14 6l4 4',
  cursor: 'M4 3l16 9-7 1-3 7z',
  erase: 'm3 14 11-11 7 7-11 11H9zM8 9l7 7m-6 5h12',
  velocity: 'M4 20V9m5 11V4m5 16v-8m5 8V7',
  quantize: 'M4 4v16m6-16v16m6-16v16M7 12h14m-3-3 3 3-3 3',
  save: 'M4 3h12l4 4v14H4zM8 3v6h8V3M8 21v-8h8v8',
  open: 'M3 19V5h7l3 3h7v3M3 19l3-8h16l-3 8z',
  export: 'M12 16V3m-5 5 5-5 5 5M4 14v6h16v-6',
  close: 'M5 5l14 14M19 5 5 19',
  remove: 'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  marker: 'M5 21V4h14l-3 5 3 5H5',
  note: 'M9 17V5l11-2v12M9 9l11-2M9 17a3 3 0 1 1-6 1 3 3 0 0 1 6-1m11-2a3 3 0 1 1-6 1 3 3 0 0 1 6-1',
  sound: 'M11 5 6 9H2v6h4l5 4zm4.5 3.5a5 5 0 0 1 0 7m3-10a9 9 0 0 1 0 13',
  fit: 'M4 8V4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4m8-5v6m-3-3h6',
  split: 'M12 3v18M4 8h5v8H4zm11 0h5v8h-5z',
  theme: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9',
  audio: 'M3 12h3l2-6 4 12 3-8 2 2h4',
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  magnet: 'M6 4v7a6 6 0 0 0 12 0V4h-3v7a3 3 0 0 1-6 0V4zM6 8h3m6 0h3',
  eq: 'M3 16c2.5-8 5.5-8 8 0s5.5 5 10-7M3 20h18',
};
type Glyph = keyof typeof paths;
export const Icon = ({ name }: { name: Glyph }) => (
  <svg
    width="17"
    height="17"
    viewBox="0 0 24 24"
    fill={['play', 'stop', 'pause', 'rec'].includes(name) ? 'currentColor' : 'none'}
    stroke="currentColor"
    strokeWidth={name === 'more' ? 3 : 1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={paths[name]} />
  </svg>
);
export const shortcut = (text: string) =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
    ? text.replaceAll('Ctrl', '⌘').replaceAll('Alt', '⌥')
    : text;
export const Action = ({ icon, label, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: Glyph; label: string }) => (
  <button type="button" className="action" aria-label={label} title={label} {...props}>
    <Icon name={icon} />
  </button>
);
export const range = (n: number) => Array.from({ length: n }, (_, i) => i);
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

export const field = (
  label: string,
  value: number,
  set: (n: number) => void,
  min = 0,
  max = 1,
  step: number | 'any' = 0.01,
  slider = false,
) => (
  <label className={slider ? 'slide' : 'number'}>
    <span>{label}</span>
    <input
      aria-label={label}
      type={slider ? 'range' : 'number'}
      key={slider ? 'slider' : value}
      min={min}
      max={max}
      step={step}
      value={slider ? value : undefined}
      defaultValue={slider ? undefined : value}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.currentTarget.value = String(value);
          e.currentTarget.blur();
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={e => {
        if (!slider) {
          const n = e.target.valueAsNumber;
          e.target.value = String(value);

          if (Number.isFinite(n) && n >= min && n <= max && n !== value && (!Number.isInteger(step) || Number.isInteger(n))) {
            set(n);
          }
        }
      }}
      onChange={e => {
        if (slider) {
          set(e.target.valueAsNumber);
        }
      }}
    />
  </label>
);

export const Pitch = ({ name, value, set }: { name: string; value: number; set: (n: number) => void }) => (
  <label>
    {name}
    <select aria-label={name} value={value} onChange={e => set(Number(e.target.value))}>
      {range(128).map(i => (
        <option key={i} value={i}>
          {midiToNoteName(i)}
        </option>
      ))}
    </select>
  </label>
);

export const FileInput = ({ s, label }: { s: Session; label: string }) => (
  <input
    hidden
    type="file"
    aria-label={label}
    data-file={label}
    multiple={label !== 'Open'}
    accept={label === 'Open' ? '.json,.mid,.midi' : 'audio/*,.sfz'}
    onChange={e => {
      void s.open(Array.from(e.target.files ?? []), label).catch(s.report);
      e.target.value = '';
    }}
  />
);
export const pick = (name: string) => document.querySelector<HTMLInputElement>(`.studio [data-file="${name}"]`)?.click();

export type Anchor = { target: HTMLElement; x: number; y: number };

export const anchor = (target: HTMLElement, x?: number, y?: number): Anchor => {
  const rect = target.getBoundingClientRect();

  return { target, x: x ?? rect.left, y: y ?? rect.bottom + 5 };
};

export const Popup = ({ at, close, children, label }: { at: Anchor; close: () => void; children: ReactNode; label: string }) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current!;

    const position = () => {
      box.style.left = `${clamp(at.x, 6, innerWidth - box.offsetWidth - 6)}px`;
      box.style.top = `${clamp(at.y, 6, innerHeight - box.offsetHeight - 6)}px`;
    };

    position();
    const observer = new ResizeObserver(position);
    observer.observe(box);
    (box.querySelector<HTMLElement>('button:enabled,input,select') ?? box).focus({ preventScroll: true });

    const outside = (e: Event) => {
      if (e.target instanceof Node && !box.contains(e.target) && !at.target.contains(e.target)) {
        close();
      }
    };

    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);

    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [at, close, label]);

  return (
    <div
      ref={ref}
      className="pop"
      role="dialog"
      tabIndex={-1}
      aria-label={label}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
          at.target.focus({ preventScroll: true });
        }

        if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target instanceof HTMLButtonElement) {
          e.preventDefault();
          const items = Array.from(e.currentTarget.querySelectorAll('button:enabled'));
          const i = items.indexOf(e.target);
          (items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length] as HTMLElement).focus();
        }
      }}
    >
      {children}
    </div>
  );
};

const keys = shortcut;
export const Item = ({
  icon,
  label,
  shortcut,
  checked,
  run,
  disabled,
}: {
  icon: Glyph;
  label: string;
  shortcut?: string;
  checked?: boolean;
  run: () => void;
  disabled?: boolean;
}) => (
  <button className="item" aria-label={label} aria-pressed={checked} disabled={disabled} onClick={run}>
    <Icon name={icon} />
    <span className="item-label">{label}</span>
    {shortcut && <kbd>{keys(shortcut)}</kbd>}
    {checked !== undefined && (
      <span className="item-check" aria-hidden="true">
        {checked ? '✓' : ''}
      </span>
    )}
  </button>
);

export const MuteSolo = ({ s, index }: { s: Session; index: number }) => {
  const t = s.read().tracks[index];

  return (
    <>
      {(['muted', 'solo'] as const).map(k => {
        const label = (k === 'muted' ? 'Mute ' : 'Solo ') + t.name;

        return (
          <button
            key={k}
            className={k}
            disabled={s.bridge?.enabled}
            title={label}
            aria-label={label}
            aria-pressed={t[k]}
            onClick={() =>
              s.change(d => {
                d.tracks[index][k] = !t[k];
              }, 'mix')
            }
          >
            {k === 'muted' ? 'M' : 'S'}
          </button>
        );
      })}
    </>
  );
};
