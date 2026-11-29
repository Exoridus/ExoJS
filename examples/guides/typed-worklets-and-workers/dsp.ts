// #region guide:dsp
export const saturatorName = 'saturator';

export const saturate = (sample: number, drive: number): number => Math.tanh(sample * drive) / Math.tanh(drive);
// #endregion guide:dsp
