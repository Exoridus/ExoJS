/** @internal Validate controller targets before creating or mutating native audio nodes. */
export const validateInstrumentExpression = ({
  pitchBend,
  expression,
  pan,
}: {
  readonly pitchBend?: number | undefined;
  readonly expression?: number | undefined;
  readonly pan?: number | undefined;
}): void => {
  for (const [value, min, max] of [
    [pitchBend, -48, 48],
    [expression, 0, 1],
    [pan, -1, 1],
  ] as const) {
    if (value !== undefined && (!Number.isFinite(value) || value < min || value > max)) {
      throw new RangeError('Instrument expression needs finite pitch bend [-48, 48], gain [0, 1] and pan [-1, 1].');
    }
  }
};
