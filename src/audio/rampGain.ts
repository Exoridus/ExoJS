/** Replaces gain automation while preserving its current level. */
export const rampGain = (gain: AudioParam, target: number, now: number, duration: number): void => {
  if (typeof gain.cancelAndHoldAtTime === 'function') {
    gain.cancelAndHoldAtTime(now);

    // A following linear ramp replaces this target curve and starts from its
    // native initial value. This anchors idle/settled gains at now without
    // overwriting an active hold with the getter's previous-frame value.
    gain.setTargetAtTime(target, now, duration);
  } else {
    const held = gain.value;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(held, now);
  }

  gain.linearRampToValueAtTime(target, now + duration);
};
