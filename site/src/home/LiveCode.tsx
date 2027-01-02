import { useRef, useState } from 'react';

import { css } from '../components/react-utils';
import styles from './Controls.module.scss';
import { PALETTE } from './runtime/palette';
import type { Plaza } from './runtime/plaza';

interface LiteralProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  scrub?: boolean;
  onChange: (value: number) => void;
}

/**
 * A number inside of code. Number inputs follow the visitor's locale and would write 16,5, which
 * is not what the code says, so this is a text field that knows its arrow keys.
 */
const Literal = ({ label, value, min, max, step, disabled, scrub, onChange }: LiteralProps): JSX.Element => {
  const [draft, setDraft] = useState<string | null>(null);
  const [shown, setShown] = useState(value);
  const dragRef = useRef<{ x: number; start: number } | null>(null);

  const change = (next: number): void => {
    const rounded = Number(Math.min(max, Math.max(min, next)).toFixed(2));
    setShown(rounded);
    onChange(rounded);
  };

  // The value changed somewhere else. What was typed is no longer what the scene shows.
  if (shown !== value) {
    setShown(value);
    setDraft(null);
  }

  return (
    <input
      type="text"
      inputMode={step === 1 ? 'numeric' : 'decimal'}
      data-scrub={scrub}
      role="spinbutton"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      disabled={disabled}
      value={draft ?? value}
      onFocus={event => event.currentTarget.select()}
      onPointerDown={event => {
        if (scrub && event.isPrimary && event.button === 0) {
          dragRef.current = { x: event.clientX, start: value };
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }}
      onPointerMove={event => {
        const from = dragRef.current;

        if (from && event.currentTarget.hasPointerCapture(event.pointerId)) {
          const next = from.start + Math.round((event.clientX - from.x) / 8) * step;

          if (next !== value) {
            setDraft(null);
            change(next);
          }
        }
      }}
      onLostPointerCapture={() => {
        dragRef.current = null;
      }}
      onChange={event => {
        const literal = event.target.value.replace(',', '.');

        if (!(step === 1 ? /^\d*$/ : /^\d*\.?\d{0,2}$/).test(literal)) {
          return;
        }

        setDraft(literal);
        const next = Number(literal);

        if (literal && next >= min && next <= max) {
          change(next);
        }
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === 'Escape') {
          setDraft(null);
          event.currentTarget.select();
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault();
          setDraft(null);
          change(event.key === 'Home' ? min : max);
        } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          setDraft(null);
          change(value + (event.key === 'ArrowUp' ? step : -step));
        }
      }}
    />
  );
};

interface LiveCodeProps {
  live: boolean;
  hour: number;
  onHour: (hour: number) => void;
  onDrop: (count: number) => void;
  onRun: (line: (plaza: Plaza) => void) => void;
}

/** Three live properties and a call that only runs on request. */
export const LiveCode = ({ live, hour, onHour, onRun, onDrop }: LiveCodeProps): JSX.Element => {
  const [pigment, setPigment] = useState<string>(PALETTE.sun);
  const [lens, setLens] = useState(1);
  const [blocks, setBlocks] = useState(12);

  return (
    <div className={css(styles, 'live-code')} aria-label="Live code" role="group">
      <div>
        <i>plaza</i>.hour ={' '}
        <b>
          <Literal scrub label="Hour of the day" min={7} max={24} step={0.25} disabled={!live} value={hour} onChange={onHour} />
        </b>
        ;
      </div>
      <div>
        <i>plaza</i>.pigment ={' '}
        <input
          type="color"
          aria-label="Colour of the letters"
          title={pigment}
          disabled={!live}
          value={pigment}
          onChange={event => {
            const colour = event.currentTarget.value;
            setPigment(colour);
            onRun(plaza => {
              plaza.pigment = colour;
            });
          }}
        />
        ;
      </div>
      <div>
        <i>plaza</i>.lens ={' '}
        <b>
          <Literal
            label="Lens factor"
            min={0.4}
            max={1.6}
            step={0.1}
            disabled={!live}
            value={lens}
            onChange={value => {
              setLens(value);
              onRun(plaza => {
                plaza.lens = value;
              });
            }}
          />
        </b>
        ;
      </div>
      <div>
        <i>plaza</i>.dropBlocks(
        <b>
          <Literal label="Number of blocks" min={1} max={36} step={1} disabled={!live} value={blocks} onChange={setBlocks} />
        </b>
        );
        <button type="button" disabled={!live} onClick={() => onDrop(blocks)}>
          Drop {blocks} {blocks === 1 ? 'block' : 'blocks'}
        </button>
      </div>
    </div>
  );
};
