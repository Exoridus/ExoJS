import { type PointerEvent, type ReactNode, useEffect, useRef, useState } from 'react';

import { Glyph } from '../components/Glyph';
import { css } from '../components/react-utils';
import styles from './PlayLayer.module.scss';
import type { Gait } from './runtime/figure';

/** What a scene has to offer to be played with keyboard, pointer or touch. */
export interface Playable {
  /** Direction on the screen: x to the right, y towards the viewer. */
  move(x: number, y: number, gait?: Gait): void;
  turn(dx: number, dy: number): void;
  jump(): void;
  act(): void;
}

const STEER: Readonly<Record<string, readonly [number, number]>> = {
  KeyW: [0, -1],
  ArrowUp: [0, -1],
  KeyS: [0, 1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

interface PlayLayerProps {
  stage: () => Playable | null;
  leaveLabel: string;
  goal?: ReactNode;
  keys: ReadonlyArray<readonly [key: string, does: string]>;
  /** Hides everything but the way out, for example while the camera travels. */
  quiet?: boolean;
  /** The visitor does not get any further. The way back to the start is offered in words. */
  stuck?: boolean;
  /** Puts everything back to the start. Also on the R key. */
  onReset: () => void;
  onLeave: () => void;
}

/** Everything on top of a scene while the visitor plays: goal, controls and the way out. */
export const PlayLayer = ({
  stage,
  leaveLabel,
  goal,
  keys,
  quiet = false,
  stuck = false,
  onReset,
  onLeave,
}: PlayLayerProps): JSX.Element => {
  const layerRef = useRef<HTMLDivElement>(null);
  const callsRef = useRef({ stage, onLeave, onReset });
  const [touch, setTouch] = useState(() => matchMedia('(pointer: coarse)').matches);

  useEffect(() => {
    callsRef.current = { stage, onLeave, onReset };
  });

  useEffect(() => {
    layerRef.current?.focus({ preventScroll: true });
    const held = new Set<string>();

    const steer = (): void => {
      let [x, y] = [0, 0];

      for (const key of held) {
        const [dx, dy] = STEER[key] ?? [0, 0];
        x += dx;
        y += dy;
      }

      const length = Math.hypot(x, y) || 1;
      const gait: Gait = held.has('ShiftLeft') || held.has('ShiftRight') ? 'sprint' : 'run';
      callsRef.current.stage()?.move(x / length, y / length, gait);
    };

    const down = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }

      if (event.code === 'Escape') {
        event.preventDefault();
        callsRef.current.onLeave();
      } else if (event.code === 'Space' && !(event.target instanceof HTMLButtonElement)) {
        event.preventDefault();

        if (!event.repeat) {
          callsRef.current.stage()?.jump();
        }
      } else if (event.code === 'KeyE' && !event.repeat) {
        callsRef.current.stage()?.act();
      } else if (event.code === 'KeyR' && !event.repeat) {
        callsRef.current.onReset();
      } else if (STEER[event.code] || event.code.startsWith('Shift')) {
        if (STEER[event.code]) {
          event.preventDefault();
        }

        setTouch(false);
        held.add(event.code);
        steer();
      }
    };

    const up = (event: KeyboardEvent): void => {
      if (held.delete(event.code)) {
        steer();
      }
    };

    // The key is released elsewhere when the window loses the focus or the screen is locked.
    const drop = (): void => {
      held.clear();
      steer();
    };

    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', drop);
    document.addEventListener('visibilitychange', drop);
    const { style } = document.documentElement;
    const { overflow } = style;
    style.overflow = 'hidden';

    return () => {
      drop();
      style.overflow = overflow;
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', drop);
      document.removeEventListener('visibilitychange', drop);
    };
  }, []);

  const reset = (): void => {
    onReset();
    layerRef.current?.focus({ preventScroll: true });
  };

  return (
    <div
      ref={layerRef}
      className={css(styles, 'play')}
      tabIndex={-1}
      role="application"
      aria-label="Playing. Arrow keys or WASD move, Space jumps, R goes back to the start, Escape leaves."
      onPointerDown={event => {
        if (event.target === event.currentTarget) {
          event.currentTarget.setPointerCapture(event.pointerId);

          if (event.pointerType !== 'mouse') {
            setTouch(true);
          }
        }
      }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          stage()?.turn(event.movementX, event.movementY);
        }
      }}
    >
      <div className={css(styles, 'top')}>
        <button type="button" onClick={onLeave}>
          <Glyph name="back" />
          {leaveLabel} <kbd>Esc</kbd>
        </button>
        {!quiet && (
          <button type="button" onClick={reset}>
            <Glyph name="reset" />
            Reset <kbd>R</kbd>
          </button>
        )}
      </div>
      {!quiet && stuck && (
        <p className={css(styles, 'stuck')} role="status">
          No way through here. {touch ? 'Reset' : 'R'} puts you back to the start.
        </p>
      )}
      {!quiet && goal !== undefined && (
        <div className={css(styles, 'goal')} aria-live="polite">
          {goal}
        </div>
      )}
      {!quiet && !touch && (
        <p className={css(styles, 'keys')}>
          {keys.map(([key, does]) => (
            <span key={key}>
              <kbd>{key}</kbd> {does}
            </span>
          ))}
        </p>
      )}
      {!quiet && touch && <TouchControls stage={stage} />}
    </div>
  );
};

const KNOB_REACH = 34;

const TouchControls = ({ stage }: { stage: () => Playable | null }): JSX.Element => {
  const knobRef = useRef<HTMLElement>(null);

  const push = (x: number, y: number): void => {
    if (knobRef.current) {
      knobRef.current.style.transform = `translate(${x * KNOB_REACH}px, ${y * KNOB_REACH}px)`;
    }

    stage()?.move(x, y, Math.hypot(x, y) > 0.95 ? 'sprint' : 'run');
  };

  const steer = (event: PointerEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    const radius = box.width / 2;
    const x = (event.clientX - box.left - radius) / radius;
    const y = (event.clientY - box.top - radius) / radius;
    const length = Math.max(1, Math.hypot(x, y));
    push(x / length, y / length);
  };

  return (
    <>
      <div
        className={css(styles, 'stick')}
        aria-hidden="true"
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId);
          steer(event);
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            steer(event);
          }
        }}
        onPointerUp={() => push(0, 0)}
        onPointerCancel={() => push(0, 0)}
      >
        <i ref={knobRef} />
      </div>
      <button
        type="button"
        className={css(styles, 'jump')}
        onPointerDown={event => {
          event.preventDefault();
          stage()?.jump();
        }}
        onClick={event => {
          // Keyboards and assistive technology click without a pointer.
          if (event.detail === 0) {
            stage()?.jump();
          }
        }}
      >
        Jump
      </button>
    </>
  );
};
