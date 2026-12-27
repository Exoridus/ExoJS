import { useState } from 'react';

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
  onChange: (value: number) => void;
}

/**
 * A number inside of code. Number inputs follow the visitor's locale and would write 16,5, which
 * is not what the code says, so this is a text field that knows its arrow keys.
 */
const Literal = ({ label, value, min, max, step, disabled, onChange }: LiteralProps): JSX.Element => {
  const [draft, setDraft] = useState<string | null>(null);
  const change = (next: number): void => onChange(Number(Math.min(max, Math.max(min, next)).toFixed(2)));

  return (
    <input
      type="text"
      inputMode="decimal"
      role="spinbutton"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      disabled={disabled}
      value={draft ?? value}
      onChange={event => {
        setDraft(event.target.value);
        const next = Number(event.target.value.replace(',', '.'));

        if (event.target.value.trim() && next >= min && next <= max) {
          change(next);
        }
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={event => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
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
  /** Runs one line of the code. */
  onRun: (line: (plaza: Plaza) => void) => void;
}

/** Four real properties of the running scene, written as the code that sets them. */
export const LiveCode = ({ live, hour, onRun }: LiveCodeProps): JSX.Element => {
  const [typed, setTyped] = useState<number | null>(null);
  const [pigment, setPigment] = useState<string>(PALETTE.sun);
  const [lens, setLens] = useState(1);
  const [blocks, setBlocks] = useState(12);

  return (
    <div className={css(styles, 'live-code')} aria-label="Live code" role="group">
      <div>
        <i>plaza</i>.hour ={' '}
        <b>
          <Literal
            label="Hour of the day"
            min={7}
            max={24}
            step={0.25}
            disabled={!live}
            value={typed ?? Math.round(hour * 4) / 4}
            onChange={value => {
              setTyped(value);
              onRun(plaza => {
                plaza.hour = value;
              });
            }}
          />
        </b>
        ;
      </div>
      <div>
        <i>plaza</i>.pigment ={' '}
        <b data-string>
          {"'"}
          <input
            type="color"
            aria-label="Colour of the letters"
            disabled={!live}
            value={pigment}
            onChange={event => {
              setPigment(event.target.value);
              onRun(plaza => {
                plaza.pigment = event.target.value;
              });
            }}
          />
          {pigment}
          {"'"}
        </b>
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
        <button type="button" disabled={!live} onClick={() => onRun(plaza => plaza.dropBlocks(blocks))}>
          Run
        </button>
      </div>
    </div>
  );
};
