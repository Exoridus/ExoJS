import type { CSSProperties } from 'react';

import { Glyph } from '../components/Glyph';
import { css } from '../components/react-utils';
import styles from './Controls.module.scss';
import { clock, DAWN, DUSK, MIDNIGHT, partOfDay, skyGradient } from './runtime/daylight';

const HOURS = [6, 9, 12, 15, 18, 21, 24] as const;
const SKY = skyGradient();

/**
 * The time of day as a strip of sky. The colours are the ones the scene has at that hour, the marker
 * is the sun while it is up and the moon after that.
 */
export const TimeOfDay = ({ hour, onChange }: { hour: number; onChange: (hour: number) => void }): JSX.Element => {
  const night = hour >= DUSK;

  return (
    <div className={css(styles, 'time')} style={{ '--share': (hour - DAWN) / (MIDNIGHT - DAWN) } as CSSProperties}>
      <p className={css(styles, 'time-now')} aria-hidden="true">
        <strong>{clock(hour)}</strong> {partOfDay(hour)}
      </p>
      <div className={css(styles, 'time-sky')} style={{ backgroundImage: SKY }}>
        <i data-night={night || undefined} aria-hidden="true">
          <Glyph name={night ? 'moon' : 'sun'} size={20} />
        </i>
        <input
          type="range"
          aria-label="Time of day"
          min={DAWN}
          max={MIDNIGHT}
          step={0.25}
          value={hour}
          aria-valuetext={`${clock(hour)}, ${partOfDay(hour)}`}
          onChange={event => onChange(Number(event.target.value))}
        />
      </div>
      <ol aria-hidden="true">
        {HOURS.map(at => (
          <li key={at}>{at}</li>
        ))}
      </ol>
    </div>
  );
};
