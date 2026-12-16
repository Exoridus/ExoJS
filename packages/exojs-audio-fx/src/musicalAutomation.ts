/** @internal Exact linear AudioParam segment in authored audio seconds. */
export interface GainEnvelope {
  readonly start: number;
  readonly end: number;
  readonly from: number;
  readonly to: number;
}

/** @internal Evaluate an authored automation segment independently of render frames. */
export const valueAt = (envelope: GainEnvelope, time: number): number =>
  envelope.end <= envelope.start || time >= envelope.end
    ? envelope.to
    : envelope.from + (envelope.to - envelope.from) * Math.max(0, (time - envelope.start) / (envelope.end - envelope.start));
