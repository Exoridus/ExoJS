import { type PointerEvent, useState } from 'react';

import styles from './GuideLab.module.scss';

const phases = [
  [
    'Normal run',
    'load → init → update and draw',
    'Active',
    'Active',
    'Held',
    'Navigation ends the scene. The signal aborts before unload, then destroy runs and the loader releases its claims.',
  ],
  [
    'Ordinary pause',
    'draw and UI only',
    'Paused',
    'Active',
    'Held',
    'Resume to restart updates. Tweens continue by default. Choose SceneAvailability.Active to pause them with the scene.',
  ],
  [
    'Retain and restore',
    'Suspend → resume',
    'Suspended',
    'Suspended',
    'Held',
    'Restoring the same instance enables its components again. The signal stays live and load does not repeat.',
  ],
  [
    'Cancel during load',
    'load → destroy',
    'Inactive',
    'Inactive',
    'Released last',
    'The signal aborts immediately. Once load settles, the director skips init and unload if the scene never reached Ready.',
  ],
] as const;

const Lifetime = () => {
  const [index, setIndex] = useState(0);
  const [, hooks, inputs, tweens, claims, summary] = phases[index];

  return (
    <>
      <div className={styles.choices}>
        {phases.map(([name], i) => (
          <button type="button" key={name} onClick={() => setIndex(i)} aria-pressed={i === index}>
            {name}
          </button>
        ))}
      </div>
      <dl>
        {[
          ['Scene', hooks],
          ['scene.inputs', inputs],
          ['scene.tweens', tweens],
          ['Loader claims', claims],
        ].map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <figcaption aria-live="polite">{summary}</figcaption>
    </>
  );
};

const Angle = ({ value, change }: { value: number; change: (n: number) => void }) => (
  <label>
    Rotation {value}°
    <input type="range" min="0" max="360" value={value} onChange={event => change(event.currentTarget.valueAsNumber)} />
  </label>
);

const Cascade = () => {
  const [angle, setAngle] = useState(0);
  const radians = (angle * Math.PI) / 180;
  const dx = 20 * Math.cos(radians);
  const dy = -20 * Math.sin(radians);

  return (
    <>
      <div className={styles.choices}>
        {[0, 45, 90, 180].map(n => (
          <button type="button" key={n} aria-pressed={angle === n} onClick={() => setAngle(n)}>
            {n}°
          </button>
        ))}
      </div>
      <svg viewBox="-110 -64 220 128" aria-hidden="true">
        <path d="M-90 0H90 M0 -60V60" stroke="var(--line-soft)" />
        <circle r="50" stroke="var(--fg-muted)" fill="none" strokeDasharray="2 3" />
        <line x2={dx * 2.5} y2={dy * 2.5} stroke="var(--fg)" />
        <circle r="6" fill="var(--amber)" />
        <circle cx={dx * 2.5} cy={dy * 2.5} r="5" fill="var(--cyan)" />
      </svg>
      <Angle value={angle} change={setAngle} />
      <figcaption>
        Parent (100, 50) · Child local (20, 0) · Child world{' '}
        <output>
          ({+(100 + dx).toFixed(2)}, {+(50 + dy).toFixed(2)})
        </output>
      </figcaption>
    </>
  );
};

const Plane = ({ stick }: { stick: boolean }) => {
  const [point, setPoint] = useState([0, 0]);
  const [x, y] = point;
  const [angle, setAngle] = useState(45);

  const move = (event: PointerEvent<SVGSVGElement>) => {
    const svg = event.currentTarget;
    const bounds = svg.getBoundingClientRect();
    const axis = (offset: number) => Math.max(-1, Math.min(1, (2 * offset) / bounds.width - 1));
    setPoint([axis(event.clientX - bounds.left), axis(event.clientY - bounds.top)]);
  };

  const radius = Math.hypot(x, y);
  const scale = radius <= 0.2 ? 0 : (Math.min(1, radius) - 0.2) / (0.8 * radius);
  const sx = x * scale,
    sy = y * scale;
  const values = [sx, sy, Math.max(0, -sx), Math.max(0, sx), Math.max(0, -sy), Math.max(0, sy)];
  const px = Math.round(32 * (x + 1)),
    py = Math.round(32 * (y + 1));
  const sin = Math.sin((angle * Math.PI) / 180),
    cos = Math.cos((angle * Math.PI) / 180);
  const extent = 32 * (Math.abs(sin) + Math.abs(cos));
  const cx = (32 - px) * cos + (32 - py) * sin,
    cy = (32 - py) * cos - (32 - px) * sin;

  return (
    <>
      <div className={styles.pair}>
        <svg
          className={styles.drag}
          viewBox="-1 -1 2 2"
          aria-hidden="true"
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId);
            move(e);
          }}
          onPointerMove={e => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              move(e);
            }
          }}
        >
          {stick ? (
            <>
              <circle r=".99" fill="none" stroke="var(--fg-muted)" strokeWidth=".015" />
              <circle r=".2" fill="var(--amber)" opacity=".4" />
            </>
          ) : (
            <rect x="-1" y="-1" width="2" height="2" fill="var(--cyan)" opacity=".25" />
          )}
          <path d="M-1 0H1 M0 -1V1" stroke="var(--fg-muted)" strokeWidth=".01" />
          <circle cx={stick ? x : px / 32 - 1} cy={stick ? y : py / 32 - 1} r=".05" fill="var(--rose)" />
        </svg>
        {stick ? (
          <div>
            {['X', 'Y', 'Left', 'Right', 'Up', 'Down'].map((name, i) => (
              <label key={name}>
                LeftStick{name} <output>{values[i].toFixed(2)}</output>
                <meter min={i < 2 ? -1 : 0} max={1} value={values[i]} />
              </label>
            ))}
          </div>
        ) : (
          <svg viewBox="-100 -100 200 200" aria-label="Rotated sprite and its axis-aligned bounds" role="img">
            <rect x={-px} y={-py} width="64" height="64" fill="var(--amber)" transform={`rotate(${-angle})`} />
            <rect
              x={cx - extent}
              y={cy - extent}
              width={2 * extent}
              height={2 * extent}
              stroke="var(--cyan)"
              fill="none"
              strokeDasharray="3 2"
            />
            <circle r="3" fill="var(--rose)" />
          </svg>
        )}
      </div>
      {['X', 'Y'].map((name, i) => (
        <label key={name}>
          {stick ? 'Raw' : 'Pivot'} {name} {stick ? point[i].toFixed(2) : [px, py][i]}
          <input
            type="range"
            min="-1"
            max="1"
            step="0.01"
            value={i ? y : x}
            onChange={event => {
              const n = event.currentTarget.valueAsNumber;
              setPoint(i ? [x, n] : [n, y]);
            }}
          />
        </label>
      ))}
      {!stick && <Angle value={angle} change={setAngle} />}
      <figcaption>
        {stick ? (
          'Drag the stick or adjust the sliders. The amber circle marks the 0.20 deadzone. Negative Y points up.'
        ) : (
          <>
            Drag the pivot on the 64 by 64 sprite. The dashed box shows its bounds.{' '}
            <code>
              sprite.setPivot({px}, {py})
            </code>{' '}
            places the pivot at the same point as{' '}
            <code>
              sprite.setAnchor({px / 64}, {py / 64})
            </code>
            .
          </>
        )}
      </figcaption>
    </>
  );
};

export const GuideLab = ({ kind }: { kind: 'lifetime' | 'transform' | 'pivot' | 'stick' }) => (
  <figure className={styles.lab}>
    <strong>
      {
        {
          lifetime: 'Scene lifetime',
          transform: 'Parent and child transforms',
          pivot: 'Pivot and anchor',
          stick: 'Stick input and deadzone',
        }[kind]
      }
    </strong>
    {kind === 'lifetime' && <Lifetime />}
    {kind === 'transform' && <Cascade />}
    {(kind === 'stick' || kind === 'pivot') && <Plane stick={kind === 'stick'} />}
  </figure>
);
