import { type CSSProperties, useId } from 'react';

import { css } from '../components/react-utils';
import styles from './Controls.module.scss';

interface RangeProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** What the two ends mean. */
  ends: readonly [string, string];
  onChange: (value: number) => void;
}

/** One number the reader can move. */
export const Range = ({ label, value, min, max, step, ends, onChange }: RangeProps): JSX.Element => {
  const id = useId();

  return (
    <div className={css(styles, 'range')}>
      <label htmlFor={id}>{label}</label>
      <output htmlFor={id}>{value}</output>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--at': (value - min) / (max - min) } as CSSProperties}
        onChange={event => onChange(Number(event.target.value))}
      />
      <p aria-hidden="true">
        <span>{ends[0]}</span>
        <span>{ends[1]}</span>
      </p>
    </div>
  );
};
